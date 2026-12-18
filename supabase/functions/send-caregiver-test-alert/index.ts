// Supabase Edge Function: send-caregiver-test-alert
// Allows a verified device owner to send a clearly labelled TEST notification
// strictly to active device_caregivers for that device without triggering real escalation.

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.8';

export interface CaregiverTestAlertDeps {
  supabase?: any;
  fetchFn?: typeof fetch;
  nowFn?: () => number;
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

function getRuntimeEnv(name: string): string {
  const denoEnv = (globalThis as any).Deno?.env;
  if (denoEnv && typeof denoEnv.get === 'function') {
    return denoEnv.get(name) || '';
  }
  return '';
}

export async function handleSendCaregiverTestAlert(
  req: Request,
  deps: CaregiverTestAlertDeps = {}
): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'METHOD_NOT_ALLOWED' }, 405);
  }

  const fetchFn = deps.fetchFn || fetch;
  const nowIso = new Date(deps.nowFn ? deps.nowFn() : Date.now()).toISOString();

  try {
    const supabaseUrl = getRuntimeEnv('SUPABASE_URL');
    const supabaseServiceRole = getRuntimeEnv('SUPABASE_SERVICE_ROLE_KEY');
    let supabase = deps.supabase;
    if (!supabase) {
      if (!supabaseUrl || !supabaseServiceRole) {
        return jsonResponse({ error: 'SERVER_MISCONFIGURED' }, 500);
      }
      supabase = createClient(supabaseUrl, supabaseServiceRole);
    }

    const authHeader = req.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return jsonResponse({ error: 'UNAUTHORIZED' }, 401);
    }

    const jwt = authHeader.replace('Bearer ', '').trim();
    const { data: authData, error: authErr } = await supabase.auth.getUser(jwt);
    const caller = authData?.user;
    if (authErr || !caller?.id) {
      return jsonResponse({ error: 'UNAUTHORIZED' }, 401);
    }

    let body: { deviceId?: string; caregiverUserId?: string; note?: string };
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: 'INVALID_JSON' }, 400);
    }

    const deviceId = String(body?.deviceId || '').trim();
    const targetCaregiverId = String(body?.caregiverUserId || '').trim();
    if (!deviceId) {
      return jsonResponse({ error: 'MISSING_DEVICE_ID' }, 400);
    }

    // Derive verified device ownership from authoritative table
    const { data: dev, error: devErr } = await supabase
      .from('devices')
      .select('id, owner_user_id, name, device_name, room')
      .eq('id', deviceId)
      .maybeSingle();

    if (devErr || !dev) {
      return jsonResponse({ error: 'DEVICE_NOT_FOUND' }, 404);
    }

    if (!dev.owner_user_id || dev.owner_user_id !== caller.id) {
      return jsonResponse(
        { error: 'FORBIDDEN: Only the verified device owner can send a caregiver test alert' },
        403
      );
    }

    // Fetch active unified caregivers strictly scoped to this device and owner
    let caregiverQuery = supabase
      .from('device_caregivers')
      .select('caregiver_user_id, display_name, role, status')
      .eq('device_id', deviceId)
      .eq('owner_user_id', caller.id)
      .eq('status', 'active');

    if (targetCaregiverId) {
      caregiverQuery = caregiverQuery.eq('caregiver_user_id', targetCaregiverId);
    }

    const { data: activeCaregivers, error: cgErr } = await caregiverQuery;
    if (cgErr) {
      return jsonResponse({ error: 'CAREGIVER_QUERY_FAILED' }, 500);
    }

    const caregiverUserIds = (activeCaregivers || [])
      .map((c: any) => c?.caregiver_user_id)
      .filter((id: unknown): id is string => typeof id === 'string' && id !== caller.id);

    if (caregiverUserIds.length === 0) {
      return jsonResponse(
        {
          error: 'NO_ACTIVE_CAREGIVERS',
          message: 'No active family caregivers are linked to this device yet.',
          dispatchedCount: 0,
        },
        400
      );
    }

    // Fetch active Expo push tokens across notification_devices and scoped device_push_tokens
    const tokenSet = new Set<string>();
    const tokenUserMap = new Map<string, string>();

    const { data: ndRows } = await supabase
      .from('notification_devices')
      .select('push_token, user_id')
      .in('user_id', caregiverUserIds)
      .eq('is_active', true);

    for (const row of ndRows || []) {
      if (
        row?.push_token &&
        (row.push_token.startsWith('ExponentPushToken[') || row.push_token.startsWith('ExpoPushToken['))
      ) {
        tokenSet.add(row.push_token);
        tokenUserMap.set(row.push_token, row.user_id);
      }
    }

    const { data: dptRows } = await supabase
      .from('device_push_tokens')
      .select('push_token, user_id')
      .eq('device_id', deviceId)
      .eq('active', true)
      .in('user_id', caregiverUserIds);

    for (const row of dptRows || []) {
      if (
        row?.push_token &&
        (row.push_token.startsWith('ExponentPushToken[') || row.push_token.startsWith('ExpoPushToken['))
      ) {
        tokenSet.add(row.push_token);
        tokenUserMap.set(row.push_token, row.user_id);
      }
    }

    const validTokens = Array.from(tokenSet);
    if (validTokens.length === 0) {
      return jsonResponse(
        {
          error: 'NO_PUSH_TOKENS_REGISTERED',
          message: 'Active caregivers have not registered notification tokens on their phones yet.',
          dispatchedCount: 0,
          caregiverCount: caregiverUserIds.length,
        },
        409
      );
    }

    const deviceName = dev.device_name || dev.name || `WSG-01 (${deviceId.slice(-4)})`;
    const externalEventId = `cg-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    // Record clearly isolated test event (is_test = true prevents caregiver history leakage / escalation)
    let eventId: string = externalEventId;
    try {
      const { data: insertedEv } = await supabase
        .from('emergency_events')
        .insert({
          device_id: deviceId,
          owner_user_id: caller.id,
          external_event_id: externalEventId,
          trigger: 'CAREGIVER_TEST',
          status: 'active',
          is_test: true,
          detected_at: nowIso,
          metadata: {
            caregiver_test_mode: true,
            is_test: true,
            escalation_disabled: true,
            triggered_by: caller.id,
            note: body?.note || null,
          },
        })
        .select('id')
        .maybeSingle();
      if (insertedEv?.id) {
        eventId = String(insertedEv.id);
      }
    } catch {}

    const messages = validTokens.map((token) => ({
      to: token,
      title: 'TEST ALERT — WSG-01 Family Safety',
      body: `Test emergency notification from ${deviceName} (${dev.room || 'Primary Washroom'}). Real escalation is disabled.`,
      sound: 'default',
      priority: 'high',
      channelId: 'emergency_alerts_v2',
      data: {
        type: 'WSG01_EMERGENCY',
        eventId,
        externalEventId,
        deviceId,
        deviceName,
        trigger: 'CAREGIVER_TEST',
        timestamp: nowIso,
        status: 'active',
        isTest: true,
        isTestAlert: true,
        isCaregiverTest: true,
        escalationDisabled: true,
      },
    }));

    const pushResp = await fetchFn('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Accept-Encoding': 'gzip, deflate',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(messages),
    });

    const pushResult = await pushResp.json().catch(() => ({}));
    if (!pushResp.ok) {
      return jsonResponse(
        {
          error: 'PUSH_DISPATCH_FAILED',
          message: 'Notification gateway returned an error.',
          status: pushResp.status,
        },
        502
      );
    }

    return jsonResponse(
      {
        success: true,
        eventId,
        externalEventId,
        dispatchedCount: messages.length,
        recipientCount: new Set(Array.from(tokenUserMap.values())).size,
        isTestAlert: true,
        escalationSuppressed: true,
        result: pushResult,
      },
      200
    );
  } catch (err: any) {
    console.error('[SendCaregiverTestAlert] Unexpected error:', err?.message || 'internal_error');
    return jsonResponse({ error: 'INTERNAL_ERROR' }, 500);
  }
}

if (typeof (globalThis as any).Deno !== 'undefined') {
  serve((req: Request) => handleSendCaregiverTestAlert(req));
}
