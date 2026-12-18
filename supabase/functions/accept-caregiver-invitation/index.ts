// Supabase Edge Function: accept-caregiver-invitation
// Authenticates verified recipient user, validates single-use SHA-256 token or pending
// invitation matching caller's verified email, prevents concurrent double acceptance,
// grants device-scoped caregiver access without Bluetooth pairing, and wipes queued tokens.

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.8';
import { maskEmail, sha256Hex } from '../_shared/email/cryptoTokens.ts';

export interface AcceptInviteDeps {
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

export async function handleAcceptCaregiverInvitation(
  req: Request,
  deps: AcceptInviteDeps = {}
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
    if (authErr || !caller?.id || !caller.email) {
      return jsonResponse({ error: 'UNAUTHORIZED', message: 'Signed-in user with email required' }, 401);
    }

    // Enforce verified email identity before granting device caregiver access
    const isEmailVerified = Boolean(
      caller.email_confirmed_at ||
        caller.confirmed_at ||
        caller.user_metadata?.email_verified === true
    );
    if (!isEmailVerified) {
      return jsonResponse(
        { error: 'EMAIL_NOT_VERIFIED', message: 'Please verify your email address before accepting caregiver access' },
        403
      );
    }

    let body: { token?: string; invitationId?: string };
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: 'INVALID_JSON' }, 400);
    }

    const rawToken = String(body?.token || '').trim();
    const invitationId = String(body?.invitationId || '').trim();
    if (!rawToken && !invitationId) {
      return jsonResponse({ error: 'MISSING_INVITATION_PROOF', message: 'Invitation token or ID is required' }, 400);
    }

    const callerEmail = caller.email.toLowerCase().trim();
    const tokenHash = rawToken ? await sha256Hex(rawToken) : null;
    let inv: any = null;
    let acceptedDeviceId = '';
    let acceptedDeviceName = '';
    let acceptedRole: 'viewer' | 'responder' = 'responder';
    let acceptedInvId = '';
    let usedAtomicRpc = false;

    if (typeof supabase.rpc === 'function') {
      const { data: atomicRes, error: atomicErr } = await supabase.rpc('accept_caregiver_invitation_v2_atomic', {
        p_caller_user_id: caller.id,
        p_caller_email: callerEmail,
        p_caller_display_name: caller.user_metadata?.full_name || null,
        p_token_sha256: tokenHash,
        p_invitation_id: invitationId || null,
        p_now: nowIso,
      });

      if (!atomicErr && atomicRes) {
        usedAtomicRpc = true;
        if (atomicRes.error) {
          return jsonResponse(
            { error: String(atomicRes.error) },
            Number(atomicRes.status_code || 400)
          );
        }
        acceptedInvId = String(atomicRes.invitation_id);
        acceptedDeviceId = String(atomicRes.device_id);
        acceptedDeviceName = String(atomicRes.device_name || atomicRes.device_id);
        acceptedRole = atomicRes.role === 'viewer' ? 'viewer' : 'responder';
      } else if (atomicErr && (!deps.supabase || !/Unknown RPC|does not exist/i.test(String(atomicErr.message || '')))) {
        return jsonResponse({ error: 'CAREGIVER_GRANT_FAILED', message: 'Could not activate caregiver membership' }, 500);
      }
    }

    if (!usedAtomicRpc) {
      if (!deps.supabase) {
        return jsonResponse({ error: 'ATOMIC_RPC_REQUIRED', message: 'Transactional RPC required in production' }, 500);
      }
      if (tokenHash) {
        const { data } = await supabase
          .from('device_caregiver_invitations')
          .select('*')
          .eq('token_sha256', tokenHash)
          .maybeSingle();
        inv = data;
      } else if (invitationId) {
        const { data } = await supabase
          .from('device_caregiver_invitations')
          .select('*')
          .eq('id', invitationId)
          .maybeSingle();
        inv = data;
      }

      if (!inv) {
        return jsonResponse({ error: 'INVITATION_INVALID', message: 'Invitation link is invalid or has already been replaced' }, 404);
      }

      if (String(inv.invitee_email || '').toLowerCase().trim() !== callerEmail) {
        return jsonResponse(
          { error: 'EMAIL_MISMATCH', message: 'This invitation was issued for a different verified email address' },
          403
        );
      }

      if (inv.status === 'revoked') {
        return jsonResponse({ error: 'INVITATION_REVOKED', message: 'This invitation was revoked by the device owner' }, 403);
      }

      if (inv.status === 'accepted') {
        return jsonResponse({ error: 'INVITATION_ALREADY_CONSUMED', message: 'This single-use invitation has already been accepted' }, 409);
      }

      if (inv.status === 'expired' || Date.parse(inv.expires_at) <= nowMs) {
        if (inv.status === 'pending') {
          await supabase
            .from('device_caregiver_invitations')
            .update({ status: 'expired' })
            .eq('id', inv.id)
            .eq('status', 'pending');
        }
        return jsonResponse({ error: 'INVITATION_EXPIRED', message: 'This invitation has expired after 24 hours. Ask the owner to resend.' }, 410);
      }

      const { data: dev } = await supabase
        .from('devices')
        .select('id, owner_user_id, device_name, name')
        .eq('id', inv.device_id)
        .maybeSingle();

      if (!dev || dev.owner_user_id !== inv.owner_user_id) {
        return jsonResponse({ error: 'DEVICE_OWNERSHIP_CHANGED', message: 'Device owner has changed; request a new invitation' }, 409);
      }

      const { data: consumedInv, error: consumeErr } = await supabase
        .from('device_caregiver_invitations')
        .update({
          status: 'accepted',
          consumed_at: nowIso,
          consumed_by: caller.id,
          accepted_user_id: caller.id,
        })
        .eq('id', inv.id)
        .eq('status', 'pending')
        .select()
        .maybeSingle();

      if (consumeErr || !consumedInv) {
        return jsonResponse(
          { error: 'INVITATION_ALREADY_CONSUMED', message: 'Invitation was already accepted concurrently' },
          409
        );
      }

      const { error: cgErr } = await supabase
        .from('device_caregivers')
        .upsert(
          {
            device_id: inv.device_id,
            owner_user_id: inv.owner_user_id,
            caregiver_user_id: caller.id,
            caregiver_email: callerEmail,
            display_name: inv.display_name || caller.user_metadata?.full_name || null,
            relationship: inv.relationship || 'Family / Caregiver',
            role: inv.role === 'viewer' ? 'viewer' : 'responder',
            can_view_telemetry: true,
            can_acknowledge: inv.role !== 'viewer',
            status: 'active',
            revoked_at: null,
            revoked_by: null,
            updated_at: nowIso,
          },
          { onConflict: 'device_id,caregiver_user_id' }
        );

      if (cgErr) {
        await supabase
          .from('device_caregiver_invitations')
          .update({ status: 'pending', consumed_at: null, consumed_by: null, accepted_user_id: null })
          .eq('id', inv.id);
        return jsonResponse({ error: 'CAREGIVER_GRANT_FAILED', message: 'Could not activate caregiver membership' }, 500);
      }

      await supabase
        .from('email_outbox')
        .update({ protected_token_payload: null, updated_at: nowIso })
        .eq('related_invitation_id', inv.id);

      acceptedInvId = inv.id;
      acceptedDeviceId = inv.device_id;
      acceptedDeviceName = dev.device_name || dev.name || inv.device_id;
      acceptedRole = inv.role === 'viewer' ? 'viewer' : 'responder';
    }

    await supabase.from('audit_logs').insert({
      actor_user_id: caller.id,
      action: 'CAREGIVER_INVITATION_ACCEPTED',
      target_type: 'device_caregiver_invitation',
      target_id: acceptedInvId,
      metadata: {
        device_id: acceptedDeviceId,
        recipient_masked: maskEmail(callerEmail),
        role: acceptedRole,
      },
    });

    return jsonResponse(
      {
        success: true,
        invitationId: acceptedInvId,
        deviceId: acceptedDeviceId,
        deviceName: acceptedDeviceName,
        role: acceptedRole,
      },
      200
    );
  } catch (err: any) {
    console.error('[AcceptInvite] Unexpected error:', err?.message || 'internal_error');
    return jsonResponse({ error: 'SERVER_ERROR' }, 500);
  }
}

if (typeof (globalThis as any).Deno !== 'undefined') {
  serve((req: Request) => handleAcceptCaregiverInvitation(req));
}
