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

    // Look up invitation by SHA-256 hash of single-use token (preferred) or verified invitationId
    let inv: any = null;
    if (rawToken) {
      const tokenHash = await sha256Hex(rawToken);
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

    const callerEmail = caller.email.toLowerCase().trim();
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

    // Verify current device ownership has not transferred away since invitation creation
    const { data: dev } = await supabase
      .from('devices')
      .select('id, owner_user_id, device_name, name')
      .eq('id', inv.device_id)
      .maybeSingle();

    if (!dev || dev.owner_user_id !== inv.owner_user_id) {
      return jsonResponse({ error: 'DEVICE_OWNERSHIP_CHANGED', message: 'Device owner has changed; request a new invitation' }, 409);
    }

    // Atomic single-use claim: conditional UPDATE WHERE status = 'pending' prevents concurrent double-accept!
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

    // Wipe any residual token payload on related email outbox jobs immediately upon acceptance
    await supabase
      .from('email_outbox')
      .update({ protected_token_payload: null, updated_at: nowIso })
      .eq('related_invitation_id', inv.id);

    // Grant device-scoped caregiver access cleanly (no Bluetooth pairing or device_secrets shared)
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
      // Revert invitation consumption cleanly if caregiver grant failed
      await supabase
        .from('device_caregiver_invitations')
        .update({ status: 'pending', consumed_at: null, consumed_by: null, accepted_user_id: null })
        .eq('id', inv.id);
      return jsonResponse({ error: 'CAREGIVER_GRANT_FAILED', message: 'Could not activate caregiver membership' }, 500);
    }

    await supabase.from('audit_logs').insert({
      actor_user_id: caller.id,
      action: 'CAREGIVER_INVITATION_ACCEPTED',
      target_type: 'device_caregiver_invitation',
      target_id: inv.id,
      metadata: {
        device_id: inv.device_id,
        recipient_masked: maskEmail(callerEmail),
        role: inv.role,
      },
    });

    return jsonResponse(
      {
        success: true,
        invitationId: inv.id,
        deviceId: inv.device_id,
        deviceName: dev.device_name || dev.name || inv.device_id,
        role: inv.role === 'viewer' ? 'viewer' : 'responder',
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
