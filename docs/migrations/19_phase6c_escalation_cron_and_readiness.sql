-- ============================================================================
-- Migration 19: Phase 6C Live Escalation Scheduler (pg_cron) & Staging Readiness
-- ============================================================================
-- Registers an isolated, unattended server-side cron job for
-- `wsg-process-emergency-escalation` when `pg_cron` + `pg_net` and staging
-- scheduler settings are present, and exposes a service_role-only
-- `get_staging_scheduler_status()` operational view without exposing secrets.
-- ============================================================================

-- 1. Service-role-only staging scheduler & outbox readiness check
CREATE OR REPLACE FUNCTION public.get_staging_scheduler_status()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_pg_cron_installed BOOLEAN := false;
    v_pg_net_installed BOOLEAN := false;
    v_escalation_cron_registered BOOLEAN := false;
    v_outbox_cron_registered BOOLEAN := false;
    v_pending_escalations INTEGER := 0;
    v_halted_acknowledged INTEGER := 0;
    v_queued_jobs INTEGER := 0;
BEGIN
    SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') INTO v_pg_cron_installed;
    SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') INTO v_pg_net_installed;

    IF v_pg_cron_installed THEN
        BEGIN
            EXECUTE 'SELECT EXISTS (SELECT 1 FROM cron.job WHERE jobname = ''wsg-process-emergency-escalation'' AND active = true)'
                INTO v_escalation_cron_registered;
            EXECUTE 'SELECT EXISTS (SELECT 1 FROM cron.job WHERE jobname = ''wsg-process-email-outbox'' AND active = true)'
                INTO v_outbox_cron_registered;
        EXCEPTION WHEN OTHERS THEN
            v_escalation_cron_registered := false;
            v_outbox_cron_registered := false;
        END;
    END IF;

    SELECT count(*)::INTEGER INTO v_pending_escalations
    FROM public.emergency_escalations
    WHERE status IN ('scheduled', 'escalating');

    SELECT count(*)::INTEGER INTO v_halted_acknowledged
    FROM public.emergency_escalations
    WHERE status = 'halted_acknowledged';

    SELECT count(*)::INTEGER INTO v_queued_jobs
    FROM public.emergency_notification_outbox
    WHERE status IN ('queued', 'pending', 'retrying');

    RETURN jsonb_build_object(
        'pg_cron_installed', v_pg_cron_installed,
        'pg_net_installed', v_pg_net_installed,
        'escalation_cron_registered', v_escalation_cron_registered,
        'email_outbox_cron_registered', v_outbox_cron_registered,
        'pending_escalations', v_pending_escalations,
        'halted_acknowledged_escalations', v_halted_acknowledged,
        'queued_notification_jobs', v_queued_jobs,
        'checked_at', now()
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_staging_scheduler_status() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_staging_scheduler_status() TO service_role;

-- 2. Register unattended escalation worker schedule via pg_cron + pg_net (when installed & configured)
DO $$
DECLARE
    v_esc_url TEXT;
    v_worker_secret TEXT;
BEGIN
    v_esc_url := COALESCE(
        NULLIF(current_setting('app.settings.escalation_worker_url', true), ''),
        CASE
            WHEN NULLIF(current_setting('app.settings.supabase_functions_url', true), '') IS NOT NULL
                THEN rtrim(current_setting('app.settings.supabase_functions_url', true), '/') || '/process-emergency-escalation'
            ELSE NULL
        END
    );
    v_worker_secret := NULLIF(current_setting('app.settings.outbox_worker_secret', true), '');

    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
       AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
       AND v_esc_url IS NOT NULL
       AND v_worker_secret IS NOT NULL THEN
        PERFORM cron.schedule(
            'wsg-process-emergency-escalation',
            '* * * * *',
            format(
                'SELECT net.http_post(url := %L, headers := %L::jsonb, body := %L::jsonb);',
                v_esc_url,
                jsonb_build_object(
                    'Content-Type', 'application/json',
                    'x-outbox-secret', v_worker_secret
                )::text,
                '{"workerId":"pg-cron-escalation-scheduler","limit":25}'
            )
        );
    END IF;
EXCEPTION WHEN OTHERS THEN
    -- Local/CI minimal Postgres stacks may omit pg_cron/pg_net; CI & Edge schedulers invoke process-emergency-escalation directly
    NULL;
END $$;
