// Supabase Edge Function: revoke-caregiver-access
// Allows verified device owners to immediately revoke pending invitations or active
// caregivers, clean up stale push token registrations, and clear outbox payloads.

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.8';

export interface RevokeDeps {
  supabase?: any;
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

function getEnv(name: string): string {
  const denoEnv = (globalThis as any).Deno?.env;
  return denoEnv && typeof denoEnv.get === 'function' ? denoEnv.get(name) || '' : '';
}

export async function handleRevokeCaregiverAccess(
  req: Request,
  deps: RevokeDeps = {}
): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return jsonResponse({ error: 'METHOD_NOT_ALLOWED' }, 405);

  const nowMs = deps.nowFn ? deps.nowFn() : Date.now();
  const nowIso = new Date(nowMs).toISOString();

  try {
    const supabaseUrl = getEnv('SUPABASE_URL');
    const supabaseServiceRole = getEnv('SUPABASE_SERVICE_ROLE_KEY');
    let supabase = deps.supabase;
    if (!supabase) {
      if (!supabaseUrl || !supabaseServiceRole) return jsonResponse({ error: 'SERVER_MISCONFIGURED' }, 500);
      supabase = createClient(supabaseUrl, supabaseServiceRole);
    }

    const authHeader = req.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) return jsonResponse({ error: 'UNAUTHORIZED' }, 401);

    const jwt = authHeader.replace('Bearer ', '').trim();
    const { data: authData, error: authErr } = await supabase.auth.getUser(jwt);
    const caller = authData?.user;
    if (authErr || !caller?.id) return jsonResponse({ error: 'UNAUTHORIZED' }, 401);

    let body: { invitationId?: string; deviceId?: string; caregiverUserId?: string };
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: 'INVALID_JSON' }, 400);
    }

    const invitationId = String(body?.invitationId || '').trim();
    let deviceId = String(body?.deviceId || '').trim();
    let caregiverUserId = String(body?.caregiverUserId || '').trim();

    if (!invitationId && (!deviceId || !caregiverUserId)) {
      return jsonResponse({ error: 'MISSING_TARGET', message: 'Provide invitationId or deviceId+caregiverUserId' }, 400);
    }

    let usedAtomicRpc = false;
    if (typeof supabase.rpc === 'function') {
      const { data: atomicRes, error: atomicErr } = await supabase.rpc('revoke_caregiver_access_atomic', {
        p_owner_user_id: caller.id,
        p_invitation_id: invitationId || null,
        p_device_id: deviceId || null,
        p_caregiver_user_id: caregiverUserId || null,
        p_now: nowIso,
      });

      if (!atomicErr && atomicRes) {
        usedAtomicRpc = true;
        if (atomicRes.error) {
          return jsonResponse({ error: String(atomicRes.error) }, Number(atomicRes.status_code || 400));
        }
        deviceId = String(atomicRes.device_id || deviceId || '');
        caregiverUserId = String(atomicRes.caregiver_user_id || caregiverUserId || '');
      } else if (atomicErr && (!deps.supabase || !/Unknown RPC|does not exist/i.test(String(atomicErr.message || '')))) {
        return jsonResponse({ error: 'REVOKE_FAILED' }, 500);
      }
    }

    if (!usedAtomicRpc) {
      if (!deps.supabase) {
        return jsonResponse({ error: 'ATOMIC_RPC_REQUIRED' }, 500);
      }
      if (invitationId) {
        const { data: inv } = await supabase
          .from('device_caregiver_invitations')
          .select('*')
          .eq('id', invitationId)
          .maybeSingle();

        if (!inv) return jsonResponse({ error: 'NOT_FOUND' }, 404);
        if (inv.owner_user_id !== caller.id) return jsonResponse({ error: 'FORBIDDEN' }, 403);

        deviceId = deviceId || inv.device_id;
        caregiverUserId = caregiverUserId || inv.accepted_user_id || inv.consumed_by || '';

        await supabase
          .from('device_caregiver_invitations')
          .update({ status: 'revoked', revoked_at: nowIso, revoked_by: caller.id })
          .eq('id', inv.id);

        await supabase
          .from('email_outbox')
          .update({ status: 'cancelled', protected_token_payload: null, cancelled_at: nowIso, updated_at: nowIso })
          .eq('related_invitation_id', inv.id)
          .in('status', ['queued', 'delayed']);
      }

      if (deviceId) {
        const { data: dev } = await supabase
          .from('devices')
          .select('id, owner_user_id')
          .eq('id', deviceId)
          .maybeSingle();

        if (!dev || dev.owner_user_id !== caller.id) {
          return jsonResponse({ error: 'FORBIDDEN' }, 403);
        }

        if (caregiverUserId) {
          await supabase
            .from('device_caregivers')
            .update({ status: 'revoked', revoked_at: nowIso, revoked_by: caller.id, updated_at: nowIso })
            .eq('device_id', deviceId)
            .eq('caregiver_user_id', caregiverUserId)
            .eq('owner_user_id', caller.id);

          await supabase
            .from('device_push_tokens')
            .update({ active: false, updated_at: nowIso })
            .eq('device_id', deviceId)
            .eq('user_id', caregiverUserId);
        }
      }
    }

    await supabase.from('audit_logs').insert({
      actor_user_id: caller.id,
      action: 'CAREGIVER_ACCESS_REVOKED',
      target_type: invitationId ? 'device_caregiver_invitation' : 'device_caregiver',
      target_id: invitationId || `${deviceId}:${caregiverUserId}`,
      metadata: { device_id: deviceId || null },
    });

    return jsonResponse({ success: true, revoked: true }, 200);
  } catch (err: any) {
    console.error('[RevokeCaregiver] Unexpected error:', err?.message || 'internal_error');
    return jsonResponse({ error: 'SERVER_ERROR' }, 500);
  }
}

if (typeof (globalThis as any).Deno !== 'undefined') {
  serve((req: Request) => handleRevokeCaregiverAccess(req));
}
