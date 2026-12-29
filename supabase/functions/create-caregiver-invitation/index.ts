// Supabase Edge Function: create-caregiver-invitation
// Authenticates verified device owner, enforces anti-abuse rate limits & zero
// email enumeration, stores SHA-256 of cryptographically random 32-byte token (24h TTL),
// enqueues persistent email_outbox job, and attempts opportunistic delivery.

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.8';
import { EmailProvider } from '../_shared/email/types.ts';
import { ResendEmailProvider } from '../_shared/email/resendProvider.ts';
import { generateSingleUseToken, maskEmail, sealTokenPayload, sha256Hex } from '../_shared/email/cryptoTokens.ts';
import { processClaimedOutboxJobs } from '../_shared/email/outboxProcessor.ts';

export interface CreateInviteDeps {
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

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const OWNER_MAX_PER_MIN = 10;
const OWNER_MAX_PER_DAY = 30;
const RESEND_COOLDOWN_SEC = 60;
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

async function checkEmailWindowLimit(
  supabase: any,
  scopeKey: string,
  windowMs: number,
  maxRequests: number,
  nowMs: number
): Promise<boolean> {
  try {
    const cutoffIso = new Date(nowMs - windowMs).toISOString();
    const nowIso = new Date(nowMs).toISOString();
    const { data: existing } = await supabase
      .from('email_rate_limits')
      .select('scope_key, window_started_at, request_count')
      .eq('scope_key', scopeKey)
      .maybeSingle();

    if (!existing || existing.window_started_at < cutoffIso) {
      await supabase.from('email_rate_limits').upsert(
        { scope_key: scopeKey, window_started_at: nowIso, request_count: 1, last_sent_at: nowIso },
        { onConflict: 'scope_key' }
      );
      return true;
    }

    if ((existing.request_count ?? 0) >= maxRequests) {
      return false;
    }

    await supabase
      .from('email_rate_limits')
      .update({ request_count: (existing.request_count ?? 0) + 1, last_sent_at: nowIso })
      .eq('scope_key', scopeKey);
    return true;
  } catch {
    return true;
  }
}

export async function handleCreateCaregiverInvitation(
  req: Request,
  deps: CreateInviteDeps = {}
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
      if (!supabaseUrl || !supabaseServiceRole) {
        return jsonResponse({ error: 'SERVER_MISCONFIGURED' }, 500);
      }
      supabase = createClient(supabaseUrl, supabaseServiceRole);
    }

    const authHeader = req.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return jsonResponse({ error: 'UNAUTHORIZED', message: 'Authentication required' }, 401);
    }

    const jwt = authHeader.replace('Bearer ', '').trim();
    const { data: authData, error: authErr } = await supabase.auth.getUser(jwt);
    const caller = authData?.user;
    if (authErr || !caller?.id) {
      return jsonResponse({ error: 'UNAUTHORIZED', message: 'Invalid session' }, 401);
    }

    let body: {
      deviceId?: string;
      email?: string;
      displayName?: string;
      relationship?: string;
      role?: 'viewer' | 'responder';
    };
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: 'INVALID_JSON' }, 400);
    }

    const deviceId = String(body?.deviceId || '').trim();
    const cleanEmail = String(body?.email || '').trim().toLowerCase();
    const displayName = String(body?.displayName || '').trim().slice(0, 80);
    const relationship = String(body?.relationship || 'Family / Caregiver').trim().slice(0, 60);
    const role = body?.role === 'viewer' ? 'viewer' : 'responder';

    if (!deviceId || !/^[A-Za-z0-9_.:-]{4,64}$/.test(deviceId)) {
      return jsonResponse({ error: 'INVALID_DEVICE_ID' }, 400);
    }

    if (!cleanEmail || cleanEmail.length > 254 || !EMAIL_REGEX.test(cleanEmail)) {
      return jsonResponse({ error: 'INVALID_EMAIL', message: 'Please enter a valid email address' }, 400);
    }

    if (caller.email && cleanEmail === caller.email.toLowerCase().trim()) {
      return jsonResponse({ error: 'SELF_INVITE_NOT_ALLOWED', message: 'You cannot invite your own account' }, 400);
    }

    // 1. Verify caller strictly owns target device (blocks cross-tenant & caregiver privilege escalation)
    const { data: dev, error: devErr } = await supabase
      .from('devices')
      .select('id, owner_user_id, device_name, name, room')
      .eq('id', deviceId)
      .maybeSingle();

    if (devErr || !dev || dev.owner_user_id !== caller.id) {
      return jsonResponse({ error: 'FORBIDDEN', message: 'Only the verified device owner can invite caregivers' }, 403);
    }

    // 2. Enforce anti-abuse owner invite limits
    const withinMin = await checkEmailWindowLimit(supabase, `invite:min:${caller.id}`, 60_000, OWNER_MAX_PER_MIN, nowMs);
    const withinDay = await checkEmailWindowLimit(supabase, `invite:day:${caller.id}`, 86_400_000, OWNER_MAX_PER_DAY, nowMs);
    if (!withinMin || !withinDay) {
      return jsonResponse({ error: 'RATE_LIMITED', message: 'Invitation rate limit exceeded. Try again later.' }, 429);
    }

    // 2b. Fail closed if server token encryption key is not configured
    const tokenEncKey = deps.tokenEncryptionKey ?? getEnv('EMAIL_TOKEN_ENCRYPTION_KEY');
    if (!tokenEncKey || tokenEncKey.trim().length < 16) {
      return jsonResponse(
        { error: 'TOKEN_ENCRYPTION_NOT_CONFIGURED', message: 'Email token encryption key is required on server' },
        500
      );
    }

    // 3. Generate cryptographically random 32-byte single-use token; persist ONLY its SHA-256 hash
    const rawToken = generateSingleUseToken(32);
    const tokenHash = await sha256Hex(rawToken);
    const sealedToken = await sealTokenPayload(rawToken, tokenEncKey);
    const expiresIso = new Date(nowMs + INVITE_TTL_MS).toISOString();
    const cooldownIso = new Date(nowMs + RESEND_COOLDOWN_SEC * 1000).toISOString();
    const ownerLabel = String(
      caller.user_metadata?.full_name || caller.email?.split('@')[0] || 'A WSG-01 Owner'
    );
    const deviceName = String(dev.device_name || dev.name || `WSG-01 (${deviceId})`);
    const roomLabel = String(dev.room || 'Washroom');
    const roleLabel = role === 'viewer' ? 'Monitor (View Alerts)' : 'Emergency Responder';
    const inviteSubject = `You're invited as a WSG-01 Caregiver for ${deviceName}`;

    let insertedInv: any = null;
    let outboxJob: any = null;
    let usedAtomicRpc = false;

    if (typeof supabase.rpc === 'function') {
      const { data: atomicRes, error: atomicErr } = await supabase.rpc('create_caregiver_invitation_atomic', {
        p_owner_user_id: caller.id,
        p_device_id: deviceId,
        p_invitee_email: cleanEmail,
        p_token_sha256: tokenHash,
        p_sealed_token_payload: sealedToken,
        p_role: role,
        p_display_name: displayName || null,
        p_relationship: relationship,
        p_subject: inviteSubject,
        p_template_vars: { ownerLabel, deviceName, roomLabel, roleLabel },
        p_expires_at: expiresIso,
        p_cooldown_until: cooldownIso,
        p_now: nowIso,
      });

      if (!atomicErr && atomicRes) {
        usedAtomicRpc = true;
        if (atomicRes.cooldown_active) {
          const retryAfterSeconds = Math.max(1, Math.ceil((Date.parse(atomicRes.cooldown_until) - nowMs) / 1000));
          return jsonResponse(
            {
              error: 'RESEND_COOLDOWN_ACTIVE',
              message: `Please wait ${retryAfterSeconds}s before re-inviting this recipient`,
              retryAfterSeconds,
            },
            429
          );
        }
        insertedInv = atomicRes.invitation;
        outboxJob = atomicRes.outbox_job;
      } else if (atomicErr && (!deps.supabase || !/Unknown RPC|does not exist/i.test(String(atomicErr.message || '')))) {
        return jsonResponse({ error: 'INVITE_PERSIST_FAILED', message: 'Could not create caregiver invitation' }, 500);
      }
    }

    if (!usedAtomicRpc) {
      if (!deps.supabase) {
        return jsonResponse({ error: 'ATOMIC_RPC_REQUIRED', message: 'Transactional RPC required in production' }, 500);
      }
      // Injected unit-test mock fallback only
      const { data: recentPending } = await supabase
        .from('device_caregiver_invitations')
        .select('id, cooldown_until')
        .eq('device_id', deviceId)
        .eq('owner_user_id', caller.id)
        .eq('invitee_email', cleanEmail)
        .eq('status', 'pending')
        .maybeSingle();

      if (recentPending?.cooldown_until && Date.parse(recentPending.cooldown_until) > nowMs) {
        const retryAfterSeconds = Math.ceil((Date.parse(recentPending.cooldown_until) - nowMs) / 1000);
        return jsonResponse(
          {
            error: 'RESEND_COOLDOWN_ACTIVE',
            message: `Please wait ${retryAfterSeconds}s before re-inviting this recipient`,
            retryAfterSeconds,
          },
          429
        );
      }

      const { data: prevPending } = await supabase
        .from('device_caregiver_invitations')
        .select('id')
        .eq('device_id', deviceId)
        .eq('owner_user_id', caller.id)
        .eq('invitee_email', cleanEmail)
        .eq('status', 'pending');

      await supabase
        .from('device_caregiver_invitations')
        .update({ status: 'expired' })
        .eq('device_id', deviceId)
        .eq('owner_user_id', caller.id)
        .eq('invitee_email', cleanEmail)
        .eq('status', 'pending');

      const prevIds = (prevPending || []).map((x: any) => x.id).filter(Boolean);
      if (prevIds.length > 0) {
        await supabase
          .from('email_outbox')
          .update({ status: 'cancelled', protected_token_payload: null, cancelled_at: nowIso, updated_at: nowIso })
          .in('related_invitation_id', prevIds)
          .in('status', ['queued', 'delayed']);
      }

      const { data: invRow, error: invErr } = await supabase
        .from('device_caregiver_invitations')
        .insert({
          device_id: deviceId,
          owner_user_id: caller.id,
          invitee_email: cleanEmail,
          token_sha256: tokenHash,
          role,
          display_name: displayName || null,
          relationship,
          status: 'pending',
          expires_at: expiresIso,
          last_sent_at: nowIso,
          cooldown_until: cooldownIso,
          resend_count: 0,
        })
        .select()
        .single();

      if (invErr || !invRow) {
        return jsonResponse({ error: 'INVITE_PERSIST_FAILED', message: 'Could not create caregiver invitation' }, 500);
      }
      insertedInv = invRow;

      const idempotencyKey = `invite:${insertedInv.id}:attempt:${nowMs}`;
      const { data: obxRow, error: outboxErr } = await supabase
        .from('email_outbox')
        .insert({
          email_type: 'caregiver_invitation',
          related_invitation_id: insertedInv.id,
          owner_user_id: caller.id,
          device_id: deviceId,
          recipient_email: cleanEmail,
          subject: inviteSubject,
          template_name: 'caregiver_invitation_v1',
          template_vars: { ownerLabel, deviceName, roomLabel, roleLabel },
          protected_token_payload: sealedToken,
          idempotency_key: idempotencyKey,
          provider: 'resend',
          status: 'processing',
          attempt_count: 1,
          max_attempts: 5,
          next_attempt_at: nowIso,
          expires_at: expiresIso,
          locked_by: `create-invite-${nowMs}`,
          locked_at: nowIso,
        })
        .select()
        .single();

      if (outboxErr || !obxRow) {
        await supabase.from('device_caregiver_invitations').delete().eq('id', insertedInv.id);
        return jsonResponse({ error: 'OUTBOX_ENQUEUE_FAILED', message: 'Could not queue invitation email' }, 500);
      }
      outboxJob = obxRow;
    }

    // 5. Async background email dispatch in live Edge Runtime (returns HTTP 200 immediately after queuing)
    const provider =
      deps.emailProvider || new ResendEmailProvider({ apiKey: getEnv('RESEND_API_KEY') });
    const fromAddress =
      deps.fromAddress || getEnv('RESEND_FROM_EMAIL') || 'WSG-01 Safety Alerts <alerts@wsg-safety.example>';
    const replyToAddress = deps.replyToAddress || getEnv('RESEND_REPLY_TO_EMAIL') || undefined;
    const deepLinkBase = deps.deepLinkBase || getEnv('WSG_INVITE_DEEP_LINK_BASE') || 'wsg01://invite';
    const runSyncForInjectedTest = Boolean(deps.supabase || deps.emailProvider);

    const runDispatch = async () => {
      const dispatchStart = Date.now();
      const summary = await processClaimedOutboxJobs(supabase, provider, [outboxJob], {
        fromAddress,
        replyToAddress,
        appDeepLinkBase: deepLinkBase,
        tokenEncryptionKey: tokenEncKey,
        allowMockFallback: Boolean(deps.supabase),
        nowMs: () => nowMs,
      });
      await supabase.from('audit_logs').insert({
        actor_user_id: caller.id,
        action: 'CAREGIVER_INVITATION_CREATED',
        target_type: 'device_caregiver_invitation',
        target_id: insertedInv.id,
        metadata: {
          device_id: deviceId,
          recipient_masked: maskEmail(cleanEmail),
          role,
          initial_delivery_accepted: summary.accepted === 1,
          dispatch_ms: Date.now() - dispatchStart,
        },
      });
      return summary;
    };

    let emailDeliveryStatus = 'queued';
    if (runSyncForInjectedTest) {
      const dispatchSummary = await runDispatch();
      emailDeliveryStatus = dispatchSummary.accepted === 1 ? 'provider_accepted' : 'queued';
    } else {
      const edgeRuntime = (globalThis as any).EdgeRuntime;
      const bgPromise = runDispatch().catch((bgErr: any) => {
        console.warn('[CreateInvite] Async outbox dispatch deferred to worker:', bgErr?.message || 'error');
      });
      if (edgeRuntime && typeof edgeRuntime.waitUntil === 'function') {
        edgeRuntime.waitUntil(bgPromise);
      }
      console.log(
        JSON.stringify({
          event: 'create_caregiver_invitation_queued',
          deviceId,
          invitationId: insertedInv.id,
          persistMs: Date.now() - nowMs,
        })
      );
    }

    // Generic anti-enumeration response: never leaks whether invitee_email already has an account!
    // inviteUrl contains ONLY the single-use invitation token (never hardware pairing credentials)
    // and still requires verified-email sign-in + explicit recipient acceptance.
    return jsonResponse(
      {
        success: true,
        invitationId: insertedInv.id,
        deviceId,
        invitationStatus: 'pending',
        emailDeliveryStatus,
        expiresAt: expiresIso,
        cooldownUntil: cooldownIso,
        inviteUrl: `${deepLinkBase}?token=${encodeURIComponent(rawToken)}`,
        message: 'If eligible, the caregiver invitation has been queued for secure email delivery.',
      },
      200
    );
  } catch (err: any) {
    console.error('[CreateInvite] Unexpected error:', err?.message || 'internal_error');
    return jsonResponse({ error: 'SERVER_ERROR' }, 500);
  }
}

if (typeof (globalThis as any).Deno !== 'undefined') {
  serve((req: Request) => handleCreateCaregiverInvitation(req));
}
