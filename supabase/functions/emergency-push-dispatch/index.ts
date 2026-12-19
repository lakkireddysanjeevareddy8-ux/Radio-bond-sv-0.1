// Supabase Edge Function: emergency-push-dispatch
// Dispatches high-priority push notifications to verified device owners and
// currently active/enabled trusted caregivers when an emergency row is active.
//
// Security Model (Phase 2A):
// - Service-role, valid WEBHOOK_SECRET, or verified device OWNER JWT only.
//   Arbitrary authenticated users CANNOT spoof emergency pushes for other tenants.
// - Owner and caregiver identities are derived strictly from authoritative database
//   records (never blindly trusting webhook record.owner_user_id).
// - Scopes device_push_tokens strictly to currently authorized users (excluding revoked caregivers).
// - Isolates test emergencies from real caregiver escalation/broadcasts.
// - Uses channelId: 'emergency_alerts_v2' consistently with native Android alarm audio.

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.8';

export interface WebhookPayload {
  type?: 'INSERT' | 'UPDATE';
  table?: string;
  record: {
    id: number | string;
    external_event_id?: string;
    device_id?: string;
    owner_user_id?: string;
    trigger?: string;
    source?: string;
    status: string;
    created_at?: string;
    detected_at?: string;
    event_time?: string;
    keyword?: string;
    is_test?: boolean;
    location_lat?: number;
    location_lng?: number;
    location_shared?: boolean;
    metadata?: Record<string, any>;
  };
}

export interface PushDispatchDeps {
  supabase?: any;
  fetchFn?: typeof fetch;
  webhookSecret?: string;
  serviceRoleKey?: string;
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-webhook-secret',
};

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function isValidUuid(val: string | undefined | null): val is string {
  return Boolean(
    val && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val)
  );
}

function getRuntimeEnv(name: string): string {
  const denoEnv = (globalThis as any).Deno?.env;
  if (denoEnv && typeof denoEnv.get === 'function') {
    return denoEnv.get(name) || '';
  }
  return '';
}

export async function handleEmergencyPushDispatch(
  req: Request,
  deps: PushDispatchDeps = {}
): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const fetchFn = deps.fetchFn || fetch;

  try {
    const supabaseUrl = getRuntimeEnv('SUPABASE_URL');
    const supabaseServiceRole = deps.serviceRoleKey ?? getRuntimeEnv('SUPABASE_SERVICE_ROLE_KEY');
    const expectedSecret = deps.webhookSecret ?? getRuntimeEnv('WEBHOOK_SECRET');

    let supabase = deps.supabase;
    if (!supabase) {
      if (!supabaseUrl || !supabaseServiceRole) {
        return jsonResponse({ error: 'Server misconfigured: missing service credentials' }, 500);
      }
      supabase = createClient(supabaseUrl, supabaseServiceRole);
    }

    const authHeader = req.headers.get('Authorization') || '';
    const webhookSecretHeader = req.headers.get('x-webhook-secret') || '';

    let isTrustedBackend = false;
    let callerUserId: string | null = null;

    if (expectedSecret && webhookSecretHeader && timingSafeEqual(webhookSecretHeader, expectedSecret)) {
      isTrustedBackend = true;
    } else if (authHeader.startsWith('Bearer ')) {
      const token = authHeader.replace('Bearer ', '').trim();
      if (supabaseServiceRole && timingSafeEqual(token, supabaseServiceRole)) {
        isTrustedBackend = true;
      } else if (token) {
        const { data: { user }, error: authErr } = await supabase.auth.getUser(token);
        if (user && !authErr) {
          callerUserId = user.id;
        }
      }
    }

    if (!isTrustedBackend && !callerUserId) {
      return jsonResponse(
        { error: 'Unauthorized: valid authorization bearer token or webhook secret required' },
        401
      );
    }

    let body: WebhookPayload;
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: 'Invalid JSON payload' }, 400);
    }

    const record = body?.record;
    if (!record || typeof record !== 'object' || !record.device_id) {
      return jsonResponse({ error: 'Missing record payload or device_id' }, 400);
    }

    const deviceId = String(record.device_id).trim();
    const rawEventId = String(record.id || '').trim();

    // Derive authoritative device & owner from database (never trust caller-asserted owner_user_id)
    const { data: dev, error: devErr } = await supabase
      .from('devices')
      .select('id, owner_user_id, name, device_name')
      .eq('id', deviceId)
      .maybeSingle();

    if (devErr || !dev) {
      return jsonResponse({ error: 'Device not found' }, 404);
    }

    if (!dev.owner_user_id) {
      return jsonResponse(
        { error: 'Forbidden: Unclaimed device cannot dispatch emergency notifications' },
        403
      );
    }

    const verifiedOwnerId: string = dev.owner_user_id;

    // Non-service callers MUST be the verified owner of the target device
    if (!isTrustedBackend && callerUserId !== verifiedOwnerId) {
      return jsonResponse(
        { error: 'Forbidden: Caller is not authorized to dispatch notifications for this device' },
        403
      );
    }

    const normStatus = String(record.status || '').toLowerCase();
    if (normStatus !== 'active' && normStatus !== 'detected' && normStatus !== 'escalating') {
      return jsonResponse(
        { message: `Skipped non-active emergency (status: ${record.status})` },
        200
      );
    }

    // Resolve internal UUID if webhook came from legacy table or with external_event_id
    let resolvedEventUuid: string | undefined = isValidUuid(rawEventId) ? rawEventId : undefined;
    if (!resolvedEventUuid && record.external_event_id) {
      const { data: matchedEv } = await supabase
        .from('emergency_events')
        .select('id')
        .eq('device_id', deviceId)
        .eq('external_event_id', record.external_event_id)
        .maybeSingle();
      if (isValidUuid(matchedEv?.id)) {
        resolvedEventUuid = matchedEv.id;
      }
    }

    const trigger = String(record.trigger || record.source || 'EMERGENCY');
    const timestamp = record.detected_at || record.created_at || record.event_time || new Date().toISOString();
    const parsedTsMs = Date.parse(timestamp);
    const MIN_WALL_CLOCK_MS = 1577836800000; // 2020-01-01T00:00:00Z
    if (Number.isFinite(parsedTsMs) && parsedTsMs >= MIN_WALL_CLOCK_MS && Date.now() - parsedTsMs > 3600_000) {
      return jsonResponse(
        { message: 'Skipped expired emergency push (>60 minutes old)', deviceId, eventId: rawEventId },
        200
      );
    }
    const isCaregiverTest = Boolean(
      trigger === 'CAREGIVER_TEST' ||
        record.metadata?.caregiver_test_mode === true
    );
    const isTest = Boolean(
      isCaregiverTest ||
        record.is_test === true ||
        trigger === 'TEST' ||
        trigger === 'APP_TEST' ||
        record.source === 'test' ||
        record.metadata?.is_test === true ||
        record.metadata?.isTestAlert === true
    );

    // 1. Fetch verified owner's emergency settings
    const { data: emergencySettings } = await supabase
      .from('emergency_settings')
      .select('notify_owner')
      .eq('user_id', verifiedOwnerId)
      .maybeSingle();

    const authorizedUserIds = new Set<string>();
    const ownerTokens: any[] = [];
    if (emergencySettings?.notify_owner ?? true) {
      authorizedUserIds.add(verifiedOwnerId);
      const { data: oDevs } = await supabase
        .from('notification_devices')
        .select('push_token, platform, user_id')
        .eq('user_id', verifiedOwnerId)
        .eq('is_active', true);
      if (oDevs) ownerTokens.push(...oDevs);
    }

    // 2. Fetch active, enabled caregivers for live emergencies OR explicit owner-authorized caregiver test alerts
    const trustedUserIds: string[] = [];
    if (!isTest || isCaregiverTest) {
      const revokedCaregiverIds = new Set<string>();
      try {
        const { data: unifiedCaregivers } = await supabase
          .from('device_caregivers')
          .select('caregiver_user_id, status')
          .eq('device_id', deviceId)
          .eq('owner_user_id', verifiedOwnerId);

        for (const uc of unifiedCaregivers || []) {
          if (!uc?.caregiver_user_id) continue;
          if (uc.status === 'active') {
            if (!trustedUserIds.includes(uc.caregiver_user_id)) {
              trustedUserIds.push(uc.caregiver_user_id);
              authorizedUserIds.add(uc.caregiver_user_id);
            }
          } else {
            revokedCaregiverIds.add(uc.caregiver_user_id);
          }
        }
      } catch {}

      if (!isCaregiverTest) {
        const { data: contacts } = await supabase
          .from('emergency_contacts')
          .select('id, priority, is_enabled')
          .eq('owner_user_id', verifiedOwnerId)
          .eq('is_enabled', true)
          .order('priority', { ascending: true });

        if (contacts && contacts.length > 0) {
          const contactIds = contacts.map((c: any) => c.id);
          const { data: linked } = await supabase
            .from('trusted_contact_users')
            .select('contact_user_id, contact_id')
            .in('contact_id', contactIds)
            .eq('status', 'active');

          for (const l of linked || []) {
            if (
              l?.contact_user_id &&
              !revokedCaregiverIds.has(l.contact_user_id) &&
              !trustedUserIds.includes(l.contact_user_id)
            ) {
              trustedUserIds.push(l.contact_user_id);
              authorizedUserIds.add(l.contact_user_id);
            }
          }
        }

        // Require explicit bound contact_user_id on legacy trusted_contacts, never overriding revoked unified caregivers
        const { data: legacyContacts } = await supabase
          .from('trusted_contacts')
          .select('contact_user_id')
          .eq('device_id', deviceId)
          .eq('owner_user_id', verifiedOwnerId)
          .eq('status', 'accepted');

        for (const c of legacyContacts || []) {
          if (
            c?.contact_user_id &&
            !revokedCaregiverIds.has(c.contact_user_id) &&
            !trustedUserIds.includes(c.contact_user_id)
          ) {
            trustedUserIds.push(c.contact_user_id);
            authorizedUserIds.add(c.contact_user_id);
          }
        }
      }
    }

    let contactTokens: any[] = [];
    if (trustedUserIds.length > 0) {
      const { data: cTokens } = await supabase
        .from('notification_devices')
        .select('push_token, platform, user_id')
        .in('user_id', trustedUserIds)
        .eq('is_active', true);
      contactTokens = cTokens || [];
    }

    // Also include legacy device_push_tokens ONLY for currently authorized owner/caregiver users
    let scopedLegacyTokens: any[] = [];
    const allowedList = Array.from(authorizedUserIds);
    if (allowedList.length > 0) {
      const { data: legacyDeviceTokens } = await supabase
        .from('device_push_tokens')
        .select('push_token, platform, user_id')
        .eq('device_id', deviceId)
        .eq('active', true)
        .in('user_id', allowedList);
      scopedLegacyTokens = legacyDeviceTokens || [];
    }

    // Deduplicate tokens cleanly
    const tokenMap = new Map<string, any>();
    for (const t of ownerTokens) {
      if (t?.push_token) tokenMap.set(t.push_token, { ...t, isOwner: true });
    }
    for (const t of contactTokens) {
      if (t?.push_token && !tokenMap.has(t.push_token)) {
        tokenMap.set(t.push_token, { ...t, isOwner: false });
      }
    }
    for (const t of scopedLegacyTokens) {
      if (t?.push_token && !tokenMap.has(t.push_token)) {
        tokenMap.set(t.push_token, { ...t, isOwner: t.user_id === verifiedOwnerId });
      }
    }

    const allTokens = Array.from(tokenMap.values());
    if (allTokens.length === 0) {
      return jsonResponse({ message: 'No registered push tokens', deviceId, eventId: rawEventId }, 200);
    }

    const deviceName = dev.device_name || dev.name || `WSG-01 (${deviceId.slice(-4)})`;
    const locationLink =
      !isTest && record.location_shared && record.location_lat && record.location_lng
        ? `https://maps.google.com/?q=${record.location_lat},${record.location_lng}`
        : null;

    const expoPushMessages = [];
    for (const t of allTokens) {
      if (
        t.push_token &&
        (t.push_token.startsWith('ExponentPushToken[') || t.push_token.startsWith('ExpoPushToken['))
      ) {
        const title = isCaregiverTest
          ? 'TEST — WSG-01 Caregiver Alert Test'
          : isTest
          ? 'TEST — WSG-01 Emergency Alert'
          : 'EMERGENCY: WASHROOM SAFETY ALERT';
        const msgBody = isCaregiverTest
          ? `Owner-initiated caregiver notification test on ${deviceName}. No emergency escalation triggered.`
          : isTest
          ? `System test on ${deviceName}. Isolated to owner devices only.`
          : `Emergency detected on ${deviceName} (${trigger}).${locationLink ? ' Location attached.' : ''} Tap to respond.`;

        expoPushMessages.push({
          to: t.push_token,
          title,
          body: msgBody,
          sound: isTest ? 'default' : 'emergency_siren.wav',
          priority: 'high',
          ttl: 900,
          channelId: 'emergency_alerts_v2',
          categoryIdentifier: 'emergency',
          data: {
            type: 'WSG01_EMERGENCY',
            eventId: resolvedEventUuid || rawEventId,
            externalEventId: record.external_event_id,
            deviceId,
            deviceName,
            trigger,
            timestamp,
            status: record.status,
            isTest,
            isTestAlert: isTest,
            isCaregiverTest,
            locationLat: isTest ? null : record.location_lat,
            locationLng: isTest ? null : record.location_lng,
            locationShared: isTest ? false : Boolean(record.location_shared),
          },
        });
      }
    }

    if (expoPushMessages.length === 0) {
      return jsonResponse({ message: 'No valid Expo push tokens found' }, 200);
    }

    const pushResp = await fetchFn('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Accept-Encoding': 'gzip, deflate',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(expoPushMessages),
    });

    const pushResult = await pushResp.json();

    if (resolvedEventUuid) {
      const seenUsers = new Set<string>();
      for (const t of allTokens) {
        if (t.user_id && !seenUsers.has(t.user_id)) {
          seenUsers.add(t.user_id);
          try {
            await supabase.from('emergency_notifications').insert({
              emergency_event_id: resolvedEventUuid,
              recipient_user_id: t.user_id,
              notification_type: 'push',
              status: pushResp.ok ? 'delivered' : 'failed',
              provider_message_id: pushResult?.data?.[0]?.id,
              sent_at: new Date().toISOString(),
              delivered_at: pushResp.ok ? new Date().toISOString() : undefined,
              failed_at: !pushResp.ok ? new Date().toISOString() : undefined,
            });
          } catch {}
        }
      }
    }

    return jsonResponse(
      {
        success: true,
        dispatchedCount: expoPushMessages.length,
        caregiverEscalationSuppressed: isTest,
        isCaregiverTest,
        result: pushResult,
      },
      200
    );
  } catch (err: any) {
    console.error('[PushDispatch] Unexpected error:', err?.message || 'internal_error');
    return jsonResponse({ error: 'Server error dispatching push notifications' }, 500);
  }
}

if (typeof (globalThis as any).Deno !== 'undefined') {
  serve((req: Request) => handleEmergencyPushDispatch(req));
}
