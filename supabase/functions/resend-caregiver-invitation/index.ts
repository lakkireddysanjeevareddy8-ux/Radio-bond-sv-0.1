// Supabase Edge Function: resend-caregiver-invitation
// Owner-only invitation resend with strict cooldown enforcement, fresh 32-byte
// single-use token rotation (old unredeemed token immediately superseded), and outbox delivery.

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.8';
import { EmailProvider } from '../_shared/email/types.ts';
import { ResendEmailProvider } from '../_shared/email/resendProvider.ts';
import { generateSingleUseToken, maskEmail, sealTokenPayload, sha256Hex } from '../_shared/email/cryptoTokens.ts';
import { processClaimedOutboxJobs } from '../_shared/email/outboxProcessor.ts';

export interface ResendInviteDeps {
  supabase?: any;
  emailProvider?: EmailProvider;
  nowFn?: () => number;
  fromAddress?: string;
  replyToAddress?: string;
  deepLinkBase?: string;
  tokenEncryptionKey?: string;
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const RESEND_COOLDOWN_SEC = 60;
const MAX_RESENDS_PER_INVITE = 5;
const INVITE_TTL_MS = 24 * 60 * 60 * 1000;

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

export async function handleResendCaregiverInvitation(
  req: Request,
  deps: ResendInviteDeps = {}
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

    let body: { invitationId?: string };
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: 'INVALID_JSON' }, 400);
    }

    const invitationId = String(body?.invitationId || '').trim();
    if (!invitationId) return jsonResponse({ error: 'MISSING_INVITATION_ID' }, 400);

    const { data: inv, error: invErr } = await supabase
      .from('device_caregiver_invitations')
      .select('*')
      .eq('id', invitationId)
      .maybeSingle();

    if (invErr || !inv) return jsonResponse({ error: 'NOT_FOUND' }, 404);
    if (inv.owner_user_id !== caller.id) return jsonResponse({ error: 'FORBIDDEN' }, 403);

    const { data: dev } = await supabase
      .from('devices')
      .select('id, owner_user_id, device_name, name, room')
      .eq('id', inv.device_id)
      .maybeSingle();

    if (!dev || dev.owner_user_id !== caller.id) {
      return jsonResponse({ error: 'FORBIDDEN', message: 'Device ownership changed' }, 403);
    }

    if (inv.status === 'accepted') {
      return jsonResponse({ error: 'ALREADY_ACCEPTED', message: 'Invitation has already been accepted' }, 409);
    }
    if (inv.status === 'revoked') {
      return jsonResponse({ error: 'INVITATION_REVOKED', message: 'Revoked invitations must be re-created' }, 403);
    }
    if ((inv.resend_count ?? 0) >= MAX_RESENDS_PER_INVITE) {
      return jsonResponse({ error: 'MAX_RESENDS_EXCEEDED', message: 'Maximum resend limit reached for this invitation' }, 429);
    }

    if (inv.cooldown_until && Date.parse(inv.cooldown_until) > nowMs) {
      const retryAfterSeconds = Math.ceil((Date.parse(inv.cooldown_until) - nowMs) / 1000);
      return jsonResponse(
        {
          error: 'RESEND_COOLDOWN_ACTIVE',
          message: `Please wait ${retryAfterSeconds}s before resending this invitation`,
          retryAfterSeconds,
        },
        429
      );
    }

    // Fail closed if server token encryption key is missing
    const tokenEncKey = deps.tokenEncryptionKey ?? getEnv('EMAIL_TOKEN_ENCRYPTION_KEY');
    if (!tokenEncKey || tokenEncKey.trim().length < 16) {
      return jsonResponse({ error: 'TOKEN_ENCRYPTION_NOT_CONFIGURED' }, 500);
    }

    // Rotate token hash atomically & reset 24h TTL
    const rawToken = generateSingleUseToken(32);
    const tokenHash = await sha256Hex(rawToken);
    const sealedToken = await sealTokenPayload(rawToken, tokenEncKey);
    const nextExpiresIso = new Date(nowMs + INVITE_TTL_MS).toISOString();
    const nextCooldownIso = new Date(nowMs + RESEND_COOLDOWN_SEC * 1000).toISOString();
    const ownerLabel = String(caller.user_metadata?.full_name || caller.email?.split('@')[0] || 'A WSG-01 Owner');
    const deviceName = String(dev.device_name || dev.name || `WSG-01 (${dev.id})`);
    const roomLabel = String(dev.room || 'Washroom');
    const roleLabel = inv.role === 'viewer' ? 'Monitor (View Alerts)' : 'Emergency Responder';
    const resendSubject = `Reminder: WSG-01 Caregiver Invitation for ${deviceName}`;

    let nextResendCount = (inv.resend_count ?? 0) + 1;
    let outboxJob: any = null;
    let usedAtomicRpc = false;

    if (typeof supabase.rpc === 'function') {
      const { data: atomicRes, error: atomicErr } = await supabase.rpc('resend_caregiver_invitation_atomic', {
        p_owner_user_id: caller.id,
        p_invitation_id: inv.id,
        p_new_token_sha256: tokenHash,
        p_sealed_token_payload: sealedToken,
        p_subject: resendSubject,
        p_template_vars: { ownerLabel, deviceName, roomLabel, roleLabel },
        p_expires_at: nextExpiresIso,
        p_cooldown_until: nextCooldownIso,
        p_now: nowIso,
      });

      if (!atomicErr && atomicRes) {
        usedAtomicRpc = true;
        if (atomicRes.error) {
          const code = String(atomicRes.error);
          const status = Number(atomicRes.status_code || 400);
          if (code === 'RESEND_COOLDOWN_ACTIVE' && atomicRes.cooldown_until) {
            const retryAfterSeconds = Math.max(1, Math.ceil((Date.parse(atomicRes.cooldown_until) - nowMs) / 1000));
            return jsonResponse({ error: code, message: `Please wait ${retryAfterSeconds}s before resending`, retryAfterSeconds }, 429);
          }
          return jsonResponse({ error: code }, status);
        }
        nextResendCount = Number(atomicRes.resend_count ?? nextResendCount);
        outboxJob = atomicRes.outbox_job;
      } else if (atomicErr && (!deps.supabase || !/Unknown RPC|does not exist/i.test(String(atomicErr.message || '')))) {
        return jsonResponse({ error: 'RESEND_PERSIST_FAILED' }, 500);
      }
    }

    if (!usedAtomicRpc) {
      if (!deps.supabase) {
        return jsonResponse({ error: 'ATOMIC_RPC_REQUIRED' }, 500);
      }
      await supabase
        .from('device_caregiver_invitations')
        .update({
          token_sha256: tokenHash,
          status: 'pending',
          expires_at: nextExpiresIso,
          last_sent_at: nowIso,
          cooldown_until: nextCooldownIso,
          resend_count: nextResendCount,
        })
        .eq('id', inv.id);

      await supabase
        .from('email_outbox')
        .update({ status: 'cancelled', protected_token_payload: null, cancelled_at: nowIso, updated_at: nowIso })
        .eq('related_invitation_id', inv.id)
        .in('status', ['queued', 'delayed']);

      const { data: obxRow, error: outboxErr } = await supabase
        .from('email_outbox')
        .insert({
          email_type: 'caregiver_invitation',
          related_invitation_id: inv.id,
          owner_user_id: caller.id,
          device_id: dev.id,
          recipient_email: inv.invitee_email,
          subject: resendSubject,
          template_name: 'caregiver_invitation_v1',
          template_vars: { ownerLabel, deviceName, roomLabel, roleLabel },
          protected_token_payload: sealedToken,
          idempotency_key: `invite:${inv.id}:resend:${nextResendCount}:${nowMs}`,
          provider: 'resend',
          status: 'processing',
          attempt_count: 1,
          max_attempts: 5,
          next_attempt_at: nowIso,
          expires_at: nextExpiresIso,
          locked_by: `resend-invite-${nowMs}`,
          locked_at: nowIso,
        })
        .select()
        .single();

      if (outboxErr || !obxRow) {
        // Restore previous token hash cleanly in mock fallback so token isn't silently invalidated without queued email
        await supabase
          .from('device_caregiver_invitations')
          .update({
            token_sha256: inv.token_sha256,
            status: inv.status,
            expires_at: inv.expires_at,
            last_sent_at: inv.last_sent_at,
            cooldown_until: inv.cooldown_until,
            resend_count: inv.resend_count ?? 0,
          })
          .eq('id', inv.id);
        return jsonResponse({ error: 'OUTBOX_ENQUEUE_FAILED' }, 500);
      }
      outboxJob = obxRow;
    }

    const provider = deps.emailProvider || new ResendEmailProvider({ apiKey: getEnv('RESEND_API_KEY') });
    const summary = await processClaimedOutboxJobs(supabase, provider, [outboxJob], {
      fromAddress: deps.fromAddress || getEnv('RESEND_FROM_EMAIL') || 'WSG-01 Safety Alerts <alerts@wsg-safety.example>',
      replyToAddress: deps.replyToAddress || getEnv('RESEND_REPLY_TO_EMAIL') || undefined,
      appDeepLinkBase: deps.deepLinkBase || getEnv('WSG_INVITE_DEEP_LINK_BASE') || 'wsg01://invite',
      tokenEncryptionKey: tokenEncKey,
      allowMockFallback: Boolean(deps.supabase),
      nowMs: () => nowMs,
    });

    await supabase.from('audit_logs').insert({
      actor_user_id: caller.id,
      action: 'CAREGIVER_INVITATION_RESENT',
      target_type: 'device_caregiver_invitation',
      target_id: inv.id,
      metadata: {
        device_id: dev.id,
        recipient_masked: maskEmail(inv.invitee_email),
        resend_count: nextResendCount,
      },
    });

    return jsonResponse(
      {
        success: true,
        invitationId: inv.id,
        resendCount: nextResendCount,
        cooldownUntil: nextCooldownIso,
        expiresAt: nextExpiresIso,
        emailDeliveryStatus: summary.accepted === 1 ? 'provider_accepted' : 'queued',
      },
      200
    );
  } catch (err: any) {
    console.error('[ResendInvite] Unexpected error:', err?.message || 'internal_error');
    return jsonResponse({ error: 'SERVER_ERROR' }, 500);
  }
}

if (typeof (globalThis as any).Deno !== 'undefined') {
  serve((req: Request) => handleResendCaregiverInvitation(req));
}
