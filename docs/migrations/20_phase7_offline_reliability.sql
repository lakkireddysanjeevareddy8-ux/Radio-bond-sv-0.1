-- ============================================================================
-- Migration 20: Phase 7 Offline Store-and-Forward Emergency Synchronization
-- ============================================================================
-- Adds authenticated, owner-scoped, idempotent RPC `sync_offline_emergency_event`
-- supporting BLE/mobile outage recovery while strictly preserving:
--   1. Cross-account & non-owner isolation (caregivers/unrelated/anon rejected 42501).
--   2. Idempotent (device_id, external_event_id) deduplication across retries/timeouts.
--   3. Distinction between ACTIVE emergencies (<= 15m old, live dispatch/escalation)
--      and HISTORICAL_OUTAGE_RECOVERY events (> 15m old, preserved in audit/history
--      without firing delayed emergency escalation cascades).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.sync_offline_emergency_event(
    p_device_id TEXT,
    p_external_event_id TEXT,
    p_trigger TEXT,
    p_source TEXT DEFAULT 'manual_device_trigger',
    p_severity TEXT DEFAULT 'critical',
    p_is_test BOOLEAN DEFAULT false,
    p_detected_at TIMESTAMPTZ DEFAULT now(),
    p_hardware_uptime_sec BIGINT DEFAULT NULL,
    p_location_lat DOUBLE PRECISION DEFAULT NULL,
    p_location_lng DOUBLE PRECISION DEFAULT NULL,
    p_location_shared BOOLEAN DEFAULT false,
    p_metadata JSONB DEFAULT '{}'::jsonb,
    p_push_title TEXT DEFAULT 'CRITICAL EMERGENCY: Washroom Guardian',
    p_push_body TEXT DEFAULT 'Emergency alert recovered from offline storage.'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, wsg_internal
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_owner_id UUID;
    v_clean_device TEXT := trim(COALESCE(p_device_id, ''));
    v_clean_ext TEXT := trim(COALESCE(p_external_event_id, ''));
    v_clean_trigger TEXT := left(COALESCE(NULLIF(trim(p_trigger), ''), 'BLE_EMERGENCY'), 120);
    v_clean_severity TEXT := lower(trim(COALESCE(p_severity, 'critical')));
    v_clean_source TEXT := lower(trim(COALESCE(p_source, 'manual_device_trigger')));
    v_server_now TIMESTAMPTZ := now();
    v_detected TIMESTAMPTZ := COALESCE(p_detected_at, v_server_now);
    v_is_historical BOOLEAN := false;
    v_classification TEXT;
    v_existing public.emergency_events%ROWTYPE;
    v_event_uuid UUID := gen_random_uuid();
    v_ingest_res JSONB;
    v_lag_sec BIGINT;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'FORBIDDEN: Authentication required for offline emergency sync'
            USING ERRCODE = '42501';
    END IF;

    IF v_clean_device = '' OR v_clean_ext = '' THEN
        RAISE EXCEPTION 'INVALID_INPUT: device_id and external_event_id are required';
    END IF;

    SELECT owner_user_id INTO v_owner_id
    FROM public.devices
    WHERE id = v_clean_device
    FOR SHARE;

    IF NOT FOUND OR v_owner_id IS DISTINCT FROM v_uid THEN
        RAISE EXCEPTION 'FORBIDDEN: Only the verified device owner may synchronize offline device emergencies'
            USING ERRCODE = '42501';
    END IF;

    IF v_clean_severity NOT IN ('critical', 'warning', 'info') THEN
        v_clean_severity := 'critical';
    END IF;

    IF v_clean_source NOT IN (
        'voice_keyword', 'manual_device_trigger', 'fall_or_immobility',
        'future_sensor_trigger', 'test', 'sensor', 'app'
    ) THEN
        v_clean_source := CASE WHEN COALESCE(p_is_test, false) THEN 'test' ELSE 'manual_device_trigger' END;
    END IF;

    -- Clamp unreasonable future mobile clock skew softly to server clock
    IF v_detected > v_server_now + interval '5 minutes' THEN
        v_detected := v_server_now;
    END IF;

    -- Idempotency check scoped strictly to (device_id, external_event_id)
    SELECT * INTO v_existing
    FROM public.emergency_events
    WHERE device_id = v_clean_device
      AND external_event_id = v_clean_ext
    FOR UPDATE;

    IF FOUND THEN
        RETURN jsonb_build_object(
            'success', true,
            'duplicate', true,
            'event_uuid', v_existing.id,
            'external_event_id', v_existing.external_event_id,
            'classification', CASE
                WHEN COALESCE((v_existing.metadata ->> 'historical_outage_recovery')::boolean, false)
                    THEN 'HISTORICAL_OUTAGE_RECOVERY'
                ELSE 'ACTIVE_EMERGENCY'
            END,
            'status', v_existing.status,
            'lifecycle_state', v_existing.lifecycle_state,
            'server_received_at', COALESCE(v_existing.server_received_at, v_existing.created_at)
        );
    END IF;

    v_lag_sec := GREATEST(0, floor(extract(epoch FROM (v_server_now - v_detected)))::bigint);
    v_is_historical := (v_server_now - v_detected) > interval '15 minutes';
    v_classification := CASE
        WHEN v_is_historical THEN 'HISTORICAL_OUTAGE_RECOVERY'
        ELSE 'ACTIVE_EMERGENCY'
    END;

    IF NOT v_is_historical THEN
        v_ingest_res := public.ingest_emergency_atomic(
            v_event_uuid,
            v_clean_device,
            v_uid,
            v_clean_ext,
            CASE WHEN COALESCE(p_is_test, false) THEN 'test_emergency' ELSE 'emergency' END,
            v_clean_severity,
            CASE WHEN COALESCE(p_is_test, false) THEN 'test' ELSE v_clean_source END,
            v_clean_trigger,
            COALESCE(p_is_test, false),
            v_detected,
            v_server_now,
            to_char(v_detected AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
            p_hardware_uptime_sec,
            p_location_lat,
            p_location_lng,
            COALESCE(p_location_shared, false),
            COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object(
                'offline_store_and_forward', true,
                'historical_outage_recovery', false,
                'outage_recovery_lag_sec', v_lag_sec
            ),
            p_push_title,
            p_push_body
        );

        RETURN jsonb_build_object(
            'success', true,
            'duplicate', COALESCE((v_ingest_res ->> 'duplicate')::boolean, false),
            'event_uuid', (v_ingest_res ->> 'event_uuid')::uuid,
            'external_event_id', COALESCE(v_ingest_res ->> 'external_event_id', v_clean_ext),
            'classification', v_classification,
            'status', 'active',
            'lifecycle_state', COALESCE(v_ingest_res ->> 'lifecycle_state', 'PERSISTED'),
            'server_received_at', v_server_now
        );
    END IF;

    -- Historical recovery (> 15m outage): preserve complete incident & audit history
    -- without re-triggering live emergency alarms or server escalation cascades.
    INSERT INTO public.emergency_events (
        id, owner_user_id, device_id, external_event_id, event_type, severity,
        status, lifecycle_state, detected_at, server_received_at, hardware_timestamp_raw,
        hardware_uptime_sec, source, trigger, is_test, location_lat, location_lng,
        location_shared, metadata, created_at, updated_at
    ) VALUES (
        v_event_uuid,
        v_uid,
        v_clean_device,
        v_clean_ext,
        CASE WHEN COALESCE(p_is_test, false) THEN 'test_emergency' ELSE 'emergency' END,
        v_clean_severity,
        'resolved',
        'RESOLVED',
        v_detected,
        v_server_now,
        to_char(v_detected AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        p_hardware_uptime_sec,
        CASE WHEN COALESCE(p_is_test, false) THEN 'test' ELSE v_clean_source END,
        v_clean_trigger,
        COALESCE(p_is_test, false),
        p_location_lat,
        p_location_lng,
        COALESCE(p_location_shared, false),
        COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object(
            'offline_store_and_forward', true,
            'historical_outage_recovery', true,
            'outage_recovery_lag_sec', v_lag_sec,
            'recovered_at', v_server_now
        ),
        v_server_now,
        v_server_now
    );

    INSERT INTO public.emergencies (
        device_id, owner_user_id, external_event_id, emergency_event_uuid,
        trigger, status, is_test, resolved, event_time, hardware_uptime_sec, created_at
    ) VALUES (
        v_clean_device,
        v_uid,
        v_clean_ext,
        v_event_uuid,
        v_clean_trigger,
        'RESOLVED',
        COALESCE(p_is_test, false),
        true,
        v_detected,
        p_hardware_uptime_sec,
        v_server_now
    )
    ON CONFLICT (device_id, external_event_id) WHERE (device_id IS NOT NULL AND external_event_id IS NOT NULL)
    DO NOTHING;

    INSERT INTO public.emergency_lifecycle_audit (
        emergency_event_id, device_id, from_state, to_state, actor_user_id, actor_role, reason, metadata, created_at
    ) VALUES (
        v_event_uuid,
        v_clean_device,
        'DETECTED',
        'RESOLVED',
        v_uid,
        'owner',
        'Historical emergency synchronized after prolonged network outage (>15m); stored without delayed escalation siren',
        jsonb_build_object(
            'offline_store_and_forward', true,
            'historical_outage_recovery', true,
            'outage_recovery_lag_sec', v_lag_sec,
            'original_detected_at', v_detected
        ),
        v_server_now
    );

    RETURN jsonb_build_object(
        'success', true,
        'duplicate', false,
        'event_uuid', v_event_uuid,
        'external_event_id', v_clean_ext,
        'classification', 'HISTORICAL_OUTAGE_RECOVERY',
        'status', 'resolved',
        'lifecycle_state', 'RESOLVED',
        'server_received_at', v_server_now
    );
END;
$$;

REVOKE ALL ON FUNCTION public.sync_offline_emergency_event(
    TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ, BIGINT, DOUBLE PRECISION, DOUBLE PRECISION, BOOLEAN, JSONB, TEXT, TEXT
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_offline_emergency_event(
    TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ, BIGINT, DOUBLE PRECISION, DOUBLE PRECISION, BOOLEAN, JSONB, TEXT, TEXT
) TO authenticated, service_role;
