// Supabase Edge Function: device-emergency-ingress
// Authenticated IoT ingress endpoint for WSG-01 hardware devices reporting
// emergency events over Wi-Fi directly to the cloud backend.
//
// Security Model (Phase 2A):
// - Mandatory constant-time pairing token verification against isolated device_secrets
//   (no NULL/empty token bypass, no hardcoded/unclaimed device fallback).
// - Strict payload size, JSON shape, schema column, and timestamp validation.
// - Per-IP + per-device rate limiting and replay protection without suppressing
//   distinct legitimate simultaneous emergencies.
// - Database-level idempotency scoped to (device_id, external_event_id).
// - Internal database UUID separated from hardware external_event_id.
// - Hardware monotonic uptime preserved cleanly without epoch misinterpretation.
// - Test emergencies isolated from caregiver escalation/broadcasting.

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.8';

export interface DeviceEmergencyPayload {
  type?: string;
  event?: string;
  id?: string;
  eventId?: string;
  nonce?: string;
  deviceId?: string;
  deviceName?: string;
  trigger?: string;
  source?: string;
  timestamp?: number | string;
  is_test?: boolean;
  isTest?: boolean;
  severity?: string;
  stillness_seconds?: number;
  token?: string;
  location_lat?: number;
  location_lng?: number;
  location_shared?: boolean;
  metadata?: Record<string, unknown>;
}

export interface IngressDependencies {
  supabase?: any;
  fetchFn?: typeof fetch;
  nowFn?: () => number;
  uuidFn?: () => string;
  rateLimitMap?: Map<string, { windowStartMs: number; count: number }>;
  maxPayloadBytes?: number;
  deviceMaxPerMinute?: number;
  ipMaxPerMinute?: number;
}

const DEFAULT_MAX_PAYLOAD_BYTES = 16 * 1024; // 16 KB
const DEFAULT_DEVICE_MAX_PER_MINUTE = 20;
const DEFAULT_IP_MAX_PER_MINUTE = 60;
const MIN_UNIX_EPOCH_2020_SEC = 1_577_836_800; // 2020-01-01T00:00:00Z
const MAX_UPTIME_SENTINEL_SEC = 1_000_000_000; // < 1e9 cannot be a post-2001 Unix timestamp; ESP32 millis()/1000
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const MAX_REPLAY_AGE_MS = 15 * 60 * 1000;

const ALLOWED_SOURCES = new Set([
  'voice_keyword',
  'manual_device_trigger',
  'fall_or_immobility',
  'future_sensor_trigger',
  'test',
  'sensor',
  'app',
]);

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-device-id, x-device-token, x-idempotency-key',
};

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function isValidUuid(val: string | undefined | null): val is string {
  return Boolean(
    val && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val)
  );
}

function normalizeSource(rawSource: unknown, trigger: string, isTest: boolean): string {
  if (isTest) return 'test';
  const candidate = typeof rawSource === 'string' ? rawSource.trim().toLowerCase() : '';
  if (ALLOWED_SOURCES.has(candidate)) return candidate;
  const upperTrigger = trigger.toUpperCase();
  if (upperTrigger.includes('VOICE')) return 'voice_keyword';
  if (upperTrigger.includes('FALL') || upperTrigger.includes('IMMOBIL') || upperTrigger.includes('RADAR')) {
    return 'fall_or_immobility';
  }
  if (upperTrigger.includes('BUTTON') || upperTrigger.includes('MANUAL')) return 'manual_device_trigger';
  return 'sensor';
}

function normalizeSeverity(rawSeverity: unknown): 'critical' | 'warning' | 'info' {
  const s = typeof rawSeverity === 'string' ? rawSeverity.trim().toLowerCase() : '';
  if (s === 'warning') return 'warning';
  if (s === 'info') return 'info';
  return 'critical';
}

interface ParsedTimestamp {
  ok: true;
  detectedAtIso: string;
  serverReceivedAtIso: string;
  hardwareTimestampRaw: string | null;
  hardwareUptimeSec: number | null;
}

interface ParsedTimestampError {
  ok: false;
  status: number;
  error: 'INVALID_TIMESTAMP' | 'REPLAY_REJECTED';
  message: string;
}

function parseHardwareTimestamp(
  rawTs: unknown,
  nowMs: number
): ParsedTimestamp | ParsedTimestampError {
  const serverReceivedAtIso = new Date(nowMs).toISOString();

  if (rawTs === undefined || rawTs === null || rawTs === '') {
    return {
      ok: true,
      detectedAtIso: serverReceivedAtIso,
      serverReceivedAtIso,
      hardwareTimestampRaw: null,
      hardwareUptimeSec: null,
    };
  }

  if (typeof rawTs === 'number') {
    if (!Number.isFinite(rawTs) || rawTs < 0) {
      return {
        ok: false,
        status: 400,
        error: 'INVALID_TIMESTAMP',
        message: 'Numeric timestamp must be a finite non-negative value',
      };
    }

    // ESP32 firmware currently transmits millis() / 1000 uptime seconds (values < 1e9)
    if (rawTs < MAX_UPTIME_SENTINEL_SEC) {
      return {
        ok: true,
        detectedAtIso: serverReceivedAtIso,
        serverReceivedAtIso,
        hardwareTimestampRaw: String(rawTs),
        hardwareUptimeSec: Math.floor(rawTs),
      };
    }

    // Distinguish Unix epoch seconds vs milliseconds
    const epochMs = rawTs < 10_000_000_000 ? rawTs * 1000 : rawTs;
    if (epochMs < MIN_UNIX_EPOCH_2020_SEC * 1000) {
      return {
        ok: false,
        status: 400,
        error: 'INVALID_TIMESTAMP',
        message: 'Numeric timestamp is outside valid range',
      };
    }

    if (epochMs > nowMs + MAX_FUTURE_SKEW_MS) {
      return {
        ok: false,
        status: 400,
        error: 'INVALID_TIMESTAMP',
        message: 'Timestamp cannot be far in the future',
      };
    }

    if (epochMs < nowMs - MAX_REPLAY_AGE_MS) {
      return {
        ok: false,
        status: 409,
        error: 'REPLAY_REJECTED',
        message: 'Stale emergency timestamp rejected outside allowed replay window',
      };
    }

    return {
      ok: true,
      detectedAtIso: new Date(epochMs).toISOString(),
      serverReceivedAtIso,
      hardwareTimestampRaw: String(rawTs),
      hardwareUptimeSec: null,
    };
  }

  if (typeof rawTs === 'string') {
    const trimmed = rawTs.trim();
    if (/^\d+$/.test(trimmed)) {
      return parseHardwareTimestamp(Number(trimmed), nowMs);
    }
    const parsedMs = Date.parse(trimmed);
    if (!Number.isFinite(parsedMs) || parsedMs < MIN_UNIX_EPOCH_2020_SEC * 1000) {
      return {
        ok: false,
        status: 400,
        error: 'INVALID_TIMESTAMP',
        message: 'Invalid ISO timestamp string',
      };
    }
    if (parsedMs > nowMs + MAX_FUTURE_SKEW_MS) {
      return {
        ok: false,
        status: 400,
        error: 'INVALID_TIMESTAMP',
        message: 'Timestamp cannot be far in the future',
      };
    }
    if (parsedMs < nowMs - MAX_REPLAY_AGE_MS) {
      return {
        ok: false,
        status: 409,
        error: 'REPLAY_REJECTED',
        message: 'Stale emergency timestamp rejected outside allowed replay window',
      };
    }
    return {
      ok: true,
      detectedAtIso: new Date(parsedMs).toISOString(),
      serverReceivedAtIso,
      hardwareTimestampRaw: trimmed,
      hardwareUptimeSec: null,
    };
  }

  return {
    ok: false,
    status: 400,
    error: 'INVALID_TIMESTAMP',
    message: 'Unsupported timestamp field type',
  };
}

const sharedRateLimitMap = new Map<string, { windowStartMs: number; count: number }>();

function checkMemoryRateLimit(
  map: Map<string, { windowStartMs: number; count: number }>,
  key: string,
  maxRequests: number,
  nowMs: number
): boolean {
  const windowMs = 60_000;
  const entry = map.get(key);
  if (!entry || nowMs - entry.windowStartMs >= windowMs) {
    map.set(key, { windowStartMs: nowMs, count: 1 });
    return true;
  }
  if (entry.count >= maxRequests) {
    return false;
  }
  entry.count += 1;
  return true;
}

async function checkPersistentRateLimit(
  supabase: any,
  memoryMap: Map<string, { windowStartMs: number; count: number }>,
  scopeKey: string,
  maxRequests: number,
  nowMs: number
): Promise<boolean> {
  if (!checkMemoryRateLimit(memoryMap, scopeKey, maxRequests, nowMs)) {
    return false;
  }
  try {
    const windowCutoffIso = new Date(nowMs - 60_000).toISOString();
    const { data: existing } = await supabase
      .from('ingress_rate_limits')
      .select('scope_key, window_started_at, request_count')
      .eq('scope_key', scopeKey)
      .maybeSingle();

    const nowIso = new Date(nowMs).toISOString();
    if (!existing || existing.window_started_at < windowCutoffIso) {
      await supabase.from('ingress_rate_limits').upsert(
        {
          scope_key: scopeKey,
          window_started_at: nowIso,
          request_count: 1,
          last_event_at: nowIso,
        },
        { onConflict: 'scope_key' }
      );
      return true;
    }

    if ((existing.request_count ?? 0) >= maxRequests) {
      return false;
    }

    await supabase
      .from('ingress_rate_limits')
      .update({
        request_count: (existing.request_count ?? 0) + 1,
        last_event_at: nowIso,
      })
      .eq('scope_key', scopeKey);
  } catch {
    // Non-fatal if DB rate table unavailable; memory limit still enforced.
  }
  return true;
}

function getRuntimeEnv(name: string): string {
  const denoEnv = (globalThis as any).Deno?.env;
  if (denoEnv && typeof denoEnv.get === 'function') {
    return denoEnv.get(name) || '';
  }
  return '';
}

export async function handleDeviceEmergencyIngress(
  req: Request,
  deps: IngressDependencies = {}
): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ status: 'ERROR', error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' }, 405);
  }

  const nowMs = deps.nowFn ? deps.nowFn() : Date.now();
  const fetchFn = deps.fetchFn || fetch;
  const uuidFn = deps.uuidFn || (() => globalThis.crypto.randomUUID());
  const rateMap = deps.rateLimitMap || sharedRateLimitMap;
  const maxPayloadBytes = deps.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  const deviceMaxPerMin = deps.deviceMaxPerMinute ?? DEFAULT_DEVICE_MAX_PER_MINUTE;
  const ipMaxPerMin = deps.ipMaxPerMinute ?? DEFAULT_IP_MAX_PER_MINUTE;

  try {
    // 0. Check payload size before parsing
    const contentLengthHeader = req.headers.get('content-length');
    if (contentLengthHeader && Number(contentLengthHeader) > maxPayloadBytes) {
      return jsonResponse(
        { status: 'ERROR', error: 'PAYLOAD_TOO_LARGE', message: 'Request payload exceeds maximum allowed size' },
        413
      );
    }

    const rawText = await req.text();
    if (new TextEncoder().encode(rawText).length > maxPayloadBytes) {
      return jsonResponse(
        { status: 'ERROR', error: 'PAYLOAD_TOO_LARGE', message: 'Request payload exceeds maximum allowed size' },
        413
      );
    }

    let body: DeviceEmergencyPayload;
    try {
      const parsed = JSON.parse(rawText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return jsonResponse(
          { status: 'ERROR', error: 'MALFORMED_PAYLOAD', message: 'Payload must be a JSON object' },
          400
        );
      }
      body = parsed as DeviceEmergencyPayload;
    } catch {
      return jsonResponse({ status: 'ERROR', error: 'INVALID_JSON', message: 'Invalid JSON payload' }, 400);
    }

    // Validate Supabase client setup
    let supabase = deps.supabase;
    if (!supabase) {
      const supabaseUrl = getRuntimeEnv('SUPABASE_URL');
      const supabaseServiceRole = getRuntimeEnv('SUPABASE_SERVICE_ROLE_KEY');
      if (!supabaseUrl || !supabaseServiceRole) {
        return jsonResponse(
          { status: 'ERROR', error: 'SERVER_MISCONFIGURED', message: 'Backend credentials not configured' },
          500
        );
      }
      supabase = createClient(supabaseUrl, supabaseServiceRole);
    }

    // Pre-auth IP rate check to slow credential brute force
    const clientIp = (req.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim();
    if (!checkMemoryRateLimit(rateMap, `ip:${clientIp}`, ipMaxPerMin, nowMs)) {
      return jsonResponse(
        { status: 'ERROR', error: 'RATE_LIMITED', message: 'Too many requests from client address' },
        429
      );
    }

    // 1. Validate Device ID and Device Pairing Token
    const deviceId = String(req.headers.get('x-device-id') || body.deviceId || '').trim();
    if (!deviceId || !/^[A-Za-z0-9_.:-]{4,64}$/.test(deviceId)) {
      return jsonResponse(
        { status: 'ERROR', error: 'INVALID_DEVICE_ID', message: 'Valid deviceId is required' },
        400
      );
    }

    const deviceToken = String(req.headers.get('x-device-token') || body.token || '').trim();
    if (!deviceToken || deviceToken.length < 16 || deviceToken.length > 256) {
      return jsonResponse(
        { status: 'ERROR', error: 'AUTH_FAILED', message: 'Valid device pairing token is required' },
        401
      );
    }

    if (
      body.stillness_seconds !== undefined &&
      (typeof body.stillness_seconds !== 'number' ||
        !Number.isFinite(body.stillness_seconds) ||
        body.stillness_seconds < 0 ||
        body.stillness_seconds > 86_400)
    ) {
      return jsonResponse(
        { status: 'ERROR', error: 'MALFORMED_PAYLOAD', message: 'Invalid stillness_seconds value' },
        400
      );
    }

    if (
      (body.location_lat !== undefined &&
        (typeof body.location_lat !== 'number' || body.location_lat < -90 || body.location_lat > 90)) ||
      (body.location_lng !== undefined &&
        (typeof body.location_lng !== 'number' || body.location_lng < -180 || body.location_lng > 180))
    ) {
      return jsonResponse(
        { status: 'ERROR', error: 'MALFORMED_PAYLOAD', message: 'Invalid location coordinates' },
        400
      );
    }

    // 2. Authenticate Device Against public.devices + public.device_secrets (never accept NULL secrets)
    const { data: devRecord, error: devErr } = await supabase
      .from('devices')
      .select('id, owner_user_id, device_name, name, room')
      .eq('id', deviceId)
      .maybeSingle();

    if (devErr || !devRecord) {
      return jsonResponse(
        { status: 'ERROR', error: 'AUTH_FAILED', message: 'Device authentication failed' },
        401
      );
    }

    if (!devRecord.owner_user_id) {
      return jsonResponse(
        {
          status: 'ERROR',
          error: 'DEVICE_UNCLAIMED',
          message: 'Device is unclaimed and cannot submit emergencies until paired to an owner account',
        },
        403
      );
    }

    const { data: secretRecord, error: secretErr } = await supabase
      .from('device_secrets')
      .select('device_id, owner_user_id, token_sha256, device_token')
      .eq('device_id', deviceId)
      .maybeSingle();

    if (secretErr || !secretRecord) {
      return jsonResponse(
        { status: 'ERROR', error: 'AUTH_FAILED', message: 'Device credentials not provisioned' },
        401
      );
    }

    if (secretRecord.owner_user_id !== devRecord.owner_user_id) {
      return jsonResponse(
        { status: 'ERROR', error: 'AUTH_FAILED', message: 'Device ownership state mismatch' },
        403
      );
    }

    const presentedHash = await sha256Hex(deviceToken);
    const storedHash = String(secretRecord.token_sha256 || '').trim().toLowerCase();
    const storedRaw = String(secretRecord.device_token || '').trim();

    const hashMatches = Boolean(storedHash && timingSafeEqual(presentedHash, storedHash));
    const rawMatches = Boolean(!storedHash && storedRaw && timingSafeEqual(deviceToken, storedRaw));

    if (!hashMatches && !rawMatches) {
      return jsonResponse(
        { status: 'ERROR', error: 'AUTH_FAILED', message: 'Device authentication failed' },
        401
      );
    }

    // Authenticated device rate limiting (allows distinct concurrent emergencies within reasonable threshold)
    const withinDeviceRate = await checkPersistentRateLimit(
      supabase,
      rateMap,
      `dev:${deviceId}`,
      deviceMaxPerMin,
      nowMs
    );
    if (!withinDeviceRate) {
      return jsonResponse(
        { status: 'ERROR', error: 'RATE_LIMITED', message: 'Device emergency ingress rate limit exceeded' },
        429
      );
    }

    const effectiveOwnerId: string = devRecord.owner_user_id;
    const effectiveDeviceName = String(
      devRecord.device_name || devRecord.name || body.deviceName || `WSG-01 (${deviceId})`
    ).slice(0, 100);
    const effectiveRoom = String(devRecord.room || 'Washroom').slice(0, 80);

    // 3. Determine Hardware Event Identity vs Internal UUID
    const rawExternalId = String(
      body.eventId || body.id || req.headers.get('x-idempotency-key') || ''
    ).trim();

    if (rawExternalId.length > 128) {
      return jsonResponse(
        { status: 'ERROR', error: 'MALFORMED_PAYLOAD', message: 'eventId exceeds maximum length of 128 characters' },
        400
      );
    }

    // Parse & validate timestamp / replay window
    const tsResult = parseHardwareTimestamp(body.timestamp, nowMs);
    const rawExtId = rawExternalId || `${deviceId}-${nowMs}-${uuidFn().slice(0, 8)}`;
    let externalEventId = rawExtId;

    // Check database-level idempotency / duplicate before timestamp rejection on retries of known events
    const { data: existingEvent } = await supabase
      .from('emergency_events')
      .select('id, external_event_id, status, detected_at, server_received_at, hardware_uptime_sec, is_test')
      .eq('device_id', deviceId)
      .eq('external_event_id', externalEventId)
      .maybeSingle();

    if (existingEvent) {
      const priorReceivedMs = Date.parse(existingEvent.server_received_at || existingEvent.detected_at || '');
      const isClosedPriorEvent = ['resolved', 'cancelled'].includes(String(existingEvent.status || '').toLowerCase());
      // Strict monotonic reset requirement: incoming uptime MUST have rolled backwards (< prior uptime)
      // AND >= 60s must have elapsed since prior event. Retrying an already-resolved event with matching
      // uptime (e.g., 120s == 120s) is ALWAYS treated as an idempotent duplicate (never creates a new alarm!).
      const isHardwareRebootCollision =
        Boolean(rawExternalId) &&
        isClosedPriorEvent &&
        tsResult.ok &&
        tsResult.hardwareUptimeSec !== null &&
        existingEvent.hardware_uptime_sec !== null &&
        tsResult.hardwareUptimeSec < existingEvent.hardware_uptime_sec &&
        Number.isFinite(priorReceivedMs) &&
        nowMs - priorReceivedMs > 60_000;

      if (!isHardwareRebootCollision) {
        return jsonResponse(
          {
            status: 'OK',
            success: true,
            duplicate: true,
            alreadyClosed: isClosedPriorEvent,
            eventId: existingEvent.id,
            externalEventId: existingEvent.external_event_id || externalEventId,
            deviceId,
            delivered: true,
            pushDispatched: false,
            recipientsCount: 0,
            timestamp: existingEvent.detected_at || new Date(nowMs).toISOString(),
          },
          200
        );
      }

      // Firmware restarted and monotonic millis()/counter collided with an old closed event:
      // disambiguate so the genuine post-reboot emergency is never suppressed!
      externalEventId = `${rawExtId.slice(0, 96)}#reboot-${nowMs}`;
    }

    if (!tsResult.ok) {
      return jsonResponse(
        { status: 'ERROR', error: tsResult.error, message: tsResult.message },
        tsResult.status
      );
    }

    // Replay nonce check when explicit nonce header/field is provided without matching event row
    if (body.nonce) {
      const cleanNonce = String(body.nonce).trim();
      if (!cleanNonce || cleanNonce.length > 128) {
        return jsonResponse(
          { status: 'ERROR', error: 'MALFORMED_PAYLOAD', message: 'Invalid replay nonce' },
          400
        );
      }
      const { data: seenNonce } = await supabase
        .from('ingress_replay_cache')
        .select('event_key')
        .eq('device_id', deviceId)
        .eq('event_key', `nonce:${cleanNonce}`)
        .maybeSingle();

      if (seenNonce) {
        return jsonResponse(
          { status: 'ERROR', error: 'REPLAY_REJECTED', message: 'Duplicate request nonce rejected' },
          409
        );
      }
      await supabase.from('ingress_replay_cache').insert({
        device_id: deviceId,
        event_key: `nonce:${cleanNonce}`,
        received_at: tsResult.serverReceivedAtIso,
        expires_at: new Date(nowMs + 24 * 3600 * 1000).toISOString(),
      });
    }

    const isTest = Boolean(
      body.is_test === true ||
        body.isTest === true ||
        body.event === 'TEST_EMERGENCY' ||
        body.trigger === 'APP_TEST' ||
        body.trigger === 'TEST' ||
        body.source === 'test'
    );

    const trigger = String(
      body.trigger || (isTest ? 'APP_TEST' : body.event || body.source || 'HARDWARE_RADAR')
    ).slice(0, 64);
    const severity = normalizeSeverity(body.severity);
    const source = normalizeSource(body.source, trigger, isTest);
    let internalEventUuid = uuidFn();
    const notifTitle = isTest
      ? 'TEST EMERGENCY ALERT'
      : 'EMERGENCY: WASHROOM SAFETY ALERT';
    const notifBody = isTest
      ? `[TEST MODE] Safety verification from ${effectiveDeviceName} (${effectiveRoom}). Tap to open alarm.`
      : `Critical safety event on ${effectiveDeviceName} (${effectiveRoom}). Trigger: ${trigger}. Tap to respond.`;

    let uniqueRecipients: { push_token: string; user_id: string; isOwner: boolean }[] = [];
    let atomicOutboxIds: string[] = [];
    let persistedViaAtomicRpc = false;

    // 4. Atomic Persistence + Durable Outbox Enqueue (eliminates crash window on PostgreSQL)
    if (typeof supabase.rpc === 'function') {
      const { data: atomicRes, error: atomicErr } = await supabase.rpc('ingest_emergency_atomic', {
        p_event_uuid: internalEventUuid,
        p_device_id: deviceId,
        p_owner_user_id: effectiveOwnerId,
        p_external_event_id: externalEventId,
        p_event_type: isTest ? 'test_emergency' : 'emergency',
        p_severity: severity,
        p_source: source,
        p_trigger: trigger,
        p_is_test: isTest,
        p_detected_at: tsResult.detectedAtIso,
        p_server_received_at: tsResult.serverReceivedAtIso,
        p_hardware_timestamp_raw: tsResult.hardwareTimestampRaw,
        p_hardware_uptime_sec: tsResult.hardwareUptimeSec,
        p_location_lat: body.location_lat ?? null,
        p_location_lng: body.location_lng ?? null,
        p_location_shared: Boolean(body.location_shared),
        p_metadata: {
          deviceName: effectiveDeviceName,
          room: effectiveRoom,
          stillness_seconds: body.stillness_seconds ?? null,
          external_event_id: externalEventId,
          hardware_uptime_sec: tsResult.hardwareUptimeSec,
          server_received_at: tsResult.serverReceivedAtIso,
          is_test: isTest,
          via_ingress: true,
        },
        p_push_title: notifTitle,
        p_push_body: notifBody,
      });

      if (!atomicErr && atomicRes) {
        if (atomicRes.duplicate) {
          return jsonResponse(
            {
              status: 'OK',
              success: true,
              duplicate: true,
              eventId: atomicRes.event_uuid || internalEventUuid,
              externalEventId: atomicRes.external_event_id || externalEventId,
              deviceId,
              delivered: true,
              pushDispatched: false,
              recipientsCount: 0,
              timestamp: atomicRes.detected_at || tsResult.detectedAtIso,
            },
            200
          );
        }

        persistedViaAtomicRpc = true;
        internalEventUuid = atomicRes.event_uuid || internalEventUuid;
        externalEventId = atomicRes.external_event_id || externalEventId;
        const outboxJobs = Array.isArray(atomicRes.outbox_jobs) ? atomicRes.outbox_jobs : [];
        for (const oj of outboxJobs) {
          if (oj?.push_token && oj?.user_id) {
            uniqueRecipients.push({
              push_token: oj.push_token,
              user_id: oj.user_id,
              isOwner: oj.user_id === effectiveOwnerId,
            });
          }
          if (oj?.outbox_id) atomicOutboxIds.push(String(oj.outbox_id));
        }
      } else if (atomicErr && (!deps.supabase || !/Unknown RPC|function.*ingest_emergency_atomic.*does not exist/i.test(String(atomicErr.message || '')))) {
        console.error('[Ingress] Atomic persistence failed:', atomicErr.code || atomicErr.message);
        return jsonResponse(
          { status: 'ERROR', error: 'PERSISTENCE_FAILED', message: 'Could not store emergency event' },
          500
        );
      }
    }

    if (!persistedViaAtomicRpc) {
      if (!deps.supabase) {
        return jsonResponse(
          { status: 'ERROR', error: 'ATOMIC_RPC_REQUIRED', message: 'Transactional ingress RPC required' },
          500
        );
      }
      // Injected unit-test mock fallback only when running against in-memory mocks lacking SQL RPC definitions
      const eventRow = {
        id: internalEventUuid,
        owner_user_id: effectiveOwnerId,
        device_id: deviceId,
        external_event_id: externalEventId,
        event_type: isTest ? 'test_emergency' : 'emergency',
        severity,
        status: 'active',
        detected_at: tsResult.detectedAtIso,
        server_received_at: tsResult.serverReceivedAtIso,
        hardware_timestamp_raw: tsResult.hardwareTimestampRaw,
        hardware_uptime_sec: tsResult.hardwareUptimeSec,
        source,
        trigger,
        is_test: isTest,
        location_lat: body.location_lat ?? null,
        location_lng: body.location_lng ?? null,
        location_shared: Boolean(body.location_shared),
        metadata: {
          deviceName: effectiveDeviceName,
          room: effectiveRoom,
          stillness_seconds: body.stillness_seconds ?? null,
          external_event_id: externalEventId,
          hardware_uptime_sec: tsResult.hardwareUptimeSec,
          server_received_at: tsResult.serverReceivedAtIso,
          is_test: isTest,
          via_ingress: true,
        },
        created_at: tsResult.serverReceivedAtIso,
        updated_at: tsResult.serverReceivedAtIso,
      };

      const { error: insertErr } = await supabase.from('emergency_events').insert(eventRow);

      if (insertErr) {
        const isUniqueViolation =
          insertErr.code === '23505' ||
          String(insertErr.message || '').toLowerCase().includes('duplicate') ||
          String(insertErr.message || '').toLowerCase().includes('unique');

        if (isUniqueViolation) {
          const { data: winner } = await supabase
            .from('emergency_events')
            .select('id, external_event_id, detected_at')
            .eq('device_id', deviceId)
            .eq('external_event_id', externalEventId)
            .maybeSingle();

          return jsonResponse(
            {
              status: 'OK',
              success: true,
              duplicate: true,
              eventId: winner?.id || internalEventUuid,
              externalEventId: winner?.external_event_id || externalEventId,
              deviceId,
              delivered: true,
              pushDispatched: false,
              recipientsCount: 0,
              timestamp: winner?.detected_at || tsResult.detectedAtIso,
            },
            200
          );
        }

        console.error('[Ingress] Failed to persist emergency_events:', insertErr.code || insertErr.message);
        return jsonResponse(
          { status: 'ERROR', error: 'PERSISTENCE_FAILED', message: 'Could not store emergency event' },
          500
        );
      }

      try {
        await supabase.from('emergencies').upsert(
          {
            device_id: deviceId,
            owner_user_id: effectiveOwnerId,
            external_event_id: externalEventId,
            emergency_event_uuid: internalEventUuid,
            trigger,
            status: 'ACTIVE',
            is_test: isTest,
            resolved: false,
            event_time: tsResult.detectedAtIso,
            hardware_uptime_sec: tsResult.hardwareUptimeSec,
            created_at: tsResult.serverReceivedAtIso,
          },
          { onConflict: 'device_id,external_event_id' }
        );
      } catch {}

      const { data: ownerSettings } = await supabase
        .from('emergency_settings')
        .select('notify_owner')
        .eq('user_id', effectiveOwnerId)
        .maybeSingle();

      const notifyOwner = ownerSettings?.notify_owner ?? true;
      const allowedUserRoles = new Map<string, boolean>();
      if (notifyOwner) {
        allowedUserRoles.set(effectiveOwnerId, true);
      }

      if (!isTest) {
        const { data: contacts } = await supabase
          .from('emergency_contacts')
          .select('id')
          .eq('owner_user_id', effectiveOwnerId)
          .eq('is_enabled', true);

        if (contacts && contacts.length > 0) {
          const contactIds = contacts.map((c: any) => c.id);
          const { data: linkedUsers } = await supabase
            .from('trusted_contact_users')
            .select('contact_user_id')
            .in('contact_id', contactIds)
            .eq('status', 'active');

          for (const l of linkedUsers || []) {
            if (l?.contact_user_id && !allowedUserRoles.has(l.contact_user_id)) {
              allowedUserRoles.set(l.contact_user_id, false);
            }
          }
        }

        const revokedCgIds = new Set<string>();
        try {
          const { data: unifiedCaregivers } = await supabase
            .from('device_caregivers')
            .select('caregiver_user_id, status')
            .eq('device_id', deviceId)
            .eq('owner_user_id', effectiveOwnerId);

          for (const uc of unifiedCaregivers || []) {
            if (!uc?.caregiver_user_id) continue;
            if (uc.status === 'active') {
              if (!allowedUserRoles.has(uc.caregiver_user_id)) {
                allowedUserRoles.set(uc.caregiver_user_id, false);
              }
            } else {
              revokedCgIds.add(uc.caregiver_user_id);
              allowedUserRoles.delete(uc.caregiver_user_id);
            }
          }
        } catch {}

        // Legacy caregivers strictly require bound contact_user_id and must not override revoked unified caregivers
        const { data: legacyContacts } = await supabase
          .from('trusted_contacts')
          .select('contact_user_id')
          .eq('device_id', deviceId)
          .eq('owner_user_id', effectiveOwnerId)
          .eq('status', 'accepted');

        for (const c of legacyContacts || []) {
          if (c?.contact_user_id && !revokedCgIds.has(c.contact_user_id) && !allowedUserRoles.has(c.contact_user_id)) {
            allowedUserRoles.set(c.contact_user_id, false);
          }
        }
      }

      const authorizedUserIds = Array.from(allowedUserRoles.keys());
      const uniqueTokensMap = new Map<string, { push_token: string; user_id: string; isOwner: boolean }>();

      if (authorizedUserIds.length > 0) {
        const { data: notifDevs } = await supabase
          .from('notification_devices')
          .select('push_token, user_id')
          .in('user_id', authorizedUserIds)
          .eq('is_active', true);

        for (const t of notifDevs || []) {
          if (t?.push_token && t?.user_id && !uniqueTokensMap.has(t.push_token)) {
            uniqueTokensMap.set(t.push_token, {
              push_token: t.push_token,
              user_id: t.user_id,
              isOwner: allowedUserRoles.get(t.user_id) ?? false,
            });
          }
        }

        const { data: legacyDevTokens } = await supabase
          .from('device_push_tokens')
          .select('push_token, user_id')
          .eq('device_id', deviceId)
          .eq('active', true)
          .in('user_id', authorizedUserIds);

        for (const t of legacyDevTokens || []) {
          if (t?.push_token && t?.user_id && !uniqueTokensMap.has(t.push_token)) {
            uniqueTokensMap.set(t.push_token, {
              push_token: t.push_token,
              user_id: t.user_id,
              isOwner: allowedUserRoles.get(t.user_id) ?? false,
            });
          }
        }
      }

      uniqueRecipients = Array.from(uniqueTokensMap.values());
    }

    // 6. Build and Dispatch High-Priority Expo Push Notifications (consistent channelId: emergency_alerts_v2)

    const pushMessages = [];
    for (const recipient of uniqueRecipients) {
      if (
        recipient.push_token.startsWith('ExponentPushToken[') ||
        recipient.push_token.startsWith('ExpoPushToken[')
      ) {
        pushMessages.push({
          to: recipient.push_token,
          title: notifTitle,
          body: notifBody,
          sound: isTest ? 'default' : 'emergency_siren.wav',
          priority: 'high',
          channelId: 'emergency_alerts_v2',
          categoryIdentifier: 'emergency',
          _displayInForeground: true,
          interruptionLevel: 'time-sensitive',
          data: {
            type: 'WSG01_EMERGENCY',
            eventId: internalEventUuid,
            externalEventId,
            deviceId,
            deviceName: effectiveDeviceName,
            trigger,
            severity,
            timestamp: tsResult.detectedAtIso,
            status: 'ACTIVE',
            isTestAlert: isTest,
            isTest,
            room: effectiveRoom,
            locationLabel: effectiveRoom,
            _aps: {
              'interruption-level': 'time-sensitive',
              sound: isTest
                ? 'default'
                : {
                    critical: 1,
                    name: 'emergency_siren.wav',
                    volume: 1.0,
                  },
            },
          },
        });
      }
    }

    let pushSuccess = false;
    let providerMessageId: string | undefined;
    let pushTicketRejectedReason: string | undefined;
    const pushStartMs = Date.now();
    if (pushMessages.length > 0) {
      try {
        const pushRes = await fetchFn('https://exp.host/--/api/v2/push/send', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Accept-Encoding': 'gzip, deflate',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(pushMessages),
        });
        const pushResult = await pushRes.json().catch(() => ({}));
        const firstTicket = Array.isArray(pushResult?.data) ? pushResult.data[0] : pushResult?.data;
        if (pushRes.ok && firstTicket?.status !== 'error') {
          pushSuccess = true;
          providerMessageId = firstTicket?.id ? String(firstTicket.id) : undefined;
        } else {
          pushSuccess = false;
          pushTicketRejectedReason = String(
            firstTicket?.details?.error || firstTicket?.message || `Expo Push HTTP ${pushRes.status}`
          );
        }
        console.log(`[Ingress] Event ${internalEventUuid} dispatched ${pushMessages.length} notification(s)`);
      } catch (pushErr: any) {
        pushTicketRejectedReason = String(pushErr?.message || 'network_error').slice(0, 200);
        console.error('[Ingress] Push dispatch network error:', pushErr?.message || 'network_error');
      }
    }
    const pushLatencyMs = Date.now() - pushStartMs;

    // 7. Update atomic outbox rows & audit notifications cleanly (never claim user receipt on provider HTTP 200 alone)
    if (persistedViaAtomicRpc && atomicOutboxIds.length > 0) {
      try {
        await supabase
          .from('emergency_notification_outbox')
          .update({
            status: pushSuccess ? 'sent' : 'failed',
            attempts: 1,
            provider_ticket_id: providerMessageId || null,
            provider_receipt_status: pushSuccess ? 'pending_receipt' : 'failed_retry',
            failure_classification: pushSuccess
              ? null
              : pushTicketRejectedReason === 'DeviceNotRegistered'
              ? 'invalid_token'
              : 'transient',
            next_attempt_at: pushSuccess ? new Date(nowMs + 20_000).toISOString() : new Date(nowMs + 30_000).toISOString(),
            last_error: pushSuccess ? null : (pushTicketRejectedReason || 'Initial Expo Push dispatch failed'),
            updated_at: tsResult.serverReceivedAtIso,
          })
          .in('id', atomicOutboxIds);
      } catch {}
    }

    if (isValidUuid(internalEventUuid) && typeof supabase.rpc === 'function') {
      try {
        await supabase.rpc('transition_emergency_lifecycle', {
          p_event_id: internalEventUuid,
          p_to_state: 'AWAITING_ACKNOWLEDGEMENT',
          p_actor_user_id: null,
          p_actor_role: 'system',
          p_reason: pushSuccess
            ? 'Initial push accepted by provider; awaiting receipt & responder acknowledgement'
            : 'Initial push failed/queued for server-side retry and escalation',
        });
      } catch {}
    }

    if (isValidUuid(internalEventUuid)) {
      const seenNotifUsers = new Set<string>();
      for (const r of uniqueRecipients) {
        if (r.user_id && !seenNotifUsers.has(r.user_id)) {
          seenNotifUsers.add(r.user_id);
          try {
            await supabase.from('emergency_notifications').insert({
              emergency_event_id: internalEventUuid,
              recipient_user_id: r.user_id,
              notification_type: 'push',
              status: pushSuccess ? 'provider_accepted' : 'failed',
              provider_message_id: providerMessageId,
              sent_at: tsResult.serverReceivedAtIso,
              failed_at: !pushSuccess ? tsResult.serverReceivedAtIso : undefined,
              failure_reason: !pushSuccess ? (pushTicketRejectedReason || 'Initial dispatch failed; queued for retry') : undefined,
            });
          } catch {}
          try {
            await supabase.from('emergency_delivery_attempts').insert({
              emergency_event_id: internalEventUuid,
              device_id: deviceId,
              recipient_user_id: r.user_id,
              channel: 'expo_push',
              attempt_no: 1,
              delivery_status: pushSuccess ? 'provider_accepted' : 'retrying',
              failure_classification: pushSuccess ? null : 'transient',
              provider_ticket_id: providerMessageId || null,
              error_message: pushSuccess ? null : (pushTicketRejectedReason || 'Initial dispatch error'),
              latency_ms: pushLatencyMs,
              attempted_at: tsResult.serverReceivedAtIso,
            });
          } catch {}
        }

        if (!persistedViaAtomicRpc && !pushSuccess && r.user_id && r.push_token) {
          try {
            await supabase.from('emergency_notification_outbox').upsert(
              {
                emergency_event_id: internalEventUuid,
                device_id: deviceId,
                recipient_user_id: r.user_id,
                push_token: r.push_token,
                payload: {
                  title: notifTitle,
                  body: notifBody,
                  eventId: internalEventUuid,
                  externalEventId,
                  deviceId,
                  trigger,
                  isTest,
                },
                status: 'failed',
                attempts: 1,
                next_attempt_at: new Date(nowMs + 30_000).toISOString(),
                last_error: 'Initial Expo Push dispatch failed',
              },
              { onConflict: 'emergency_event_id,recipient_user_id,push_token' }
            );
          } catch {}
        }
      }
    }

    // 8. Return Authenticated Confirmation Without Sensitive Credentials
    return jsonResponse(
      {
        status: 'OK',
        success: true,
        duplicate: false,
        eventId: internalEventUuid,
        externalEventId,
        deviceId,
        isTest,
        caregiverEscalationSuppressed: isTest,
        delivered: true,
        pushDispatched: pushSuccess,
        pushDeliveryState: pushMessages.length === 0 ? 'no_active_tokens' : pushSuccess ? 'provider_accepted' : 'retrying',
        lifecycleState: 'AWAITING_ACKNOWLEDGEMENT',
        recipientsCount: uniqueRecipients.length,
        timestamp: tsResult.detectedAtIso,
        serverReceivedAt: tsResult.serverReceivedAtIso,
      },
      200
    );
  } catch (err: any) {
    console.error('[Ingress] Unexpected internal error:', err?.message || 'internal_error');
    return jsonResponse(
      { status: 'ERROR', error: 'SERVER_ERROR', message: 'Internal server error processing emergency ingress' },
      500
    );
  }
}

if (typeof (globalThis as any).Deno !== 'undefined') {
  serve((req: Request) => handleDeviceEmergencyIngress(req));
}
