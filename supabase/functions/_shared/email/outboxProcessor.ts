// Persistent Email Outbox Processing Engine with bounded exponential backoff & token cleanup

import { EmailOutboxJob, EmailProvider } from './types.ts';
import { maskEmail, unsealTokenPayload } from './cryptoTokens.ts';
import { renderCaregiverInvitationEmail } from './templates.ts';

export interface OutboxProcessOptions {
  fromAddress: string;
  replyToAddress?: string;
  appDeepLinkBase?: string;
  tokenEncryptionKey?: string;
  nowMs?: () => number;
}

export interface OutboxProcessSummary {
  processed: number;
  accepted: number;
  retrying: number;
  failedPermanent: number;
  expired: number;
}

/**
 * Bounded exponential backoff in seconds:
 * attempt 1 -> 30s, 2 -> 60s, 3 -> 120s, 4 -> 240s, capped at 3600s.
 * Respects provider Retry-After (bounded to [15s, 3600s]) when present.
 */
export function computeRetryDelaySeconds(attemptCount: number, retryAfterSeconds?: number): number {
  if (retryAfterSeconds && Number.isFinite(retryAfterSeconds)) {
    return Math.max(15, Math.min(3600, Math.floor(retryAfterSeconds)));
  }
  const exp = 30 * Math.pow(2, Math.max(0, attemptCount - 1));
  return Math.min(3600, Math.floor(exp));
}

export async function processClaimedOutboxJobs(
  supabase: any,
  provider: EmailProvider,
  jobs: EmailOutboxJob[],
  opts: OutboxProcessOptions
): Promise<OutboxProcessSummary> {
  const summary: OutboxProcessSummary = {
    processed: 0,
    accepted: 0,
    retrying: 0,
    failedPermanent: 0,
    expired: 0,
  };

  const nowFn = opts.nowMs || (() => Date.now());
  const deepLinkBase = opts.appDeepLinkBase || 'wsg01://invite';

  for (const job of jobs) {
    summary.processed += 1;
    const currentMs = nowFn();
    const nowIso = new Date(currentMs).toISOString();

    // 1. Check job expiration before contacting provider
    if (Date.parse(job.expires_at) <= currentMs) {
      await supabase
        .from('email_outbox')
        .update({
          status: 'expired',
          protected_token_payload: null,
          locked_by: null,
          locked_at: null,
          last_error_code: 'JOB_EXPIRED',
          last_error_message: 'Invitation email expired prior to delivery',
          updated_at: nowIso,
        })
        .eq('id', job.id);
      summary.expired += 1;
      continue;
    }

    // 2. Render template (unsealing short-lived token if caregiver invitation)
    let html = '';
    let text = '';
    let subject = job.subject;

    try {
      if (job.email_type === 'caregiver_invitation') {
        if (!job.protected_token_payload) {
          throw new Error('MISSING_INVITE_TOKEN_PAYLOAD');
        }
        const rawToken = await unsealTokenPayload(job.protected_token_payload, opts.tokenEncryptionKey);
        const separator = deepLinkBase.includes('?') ? '&' : '?';
        const deepLink = `${deepLinkBase}${separator}token=${encodeURIComponent(rawToken)}`;

        const rendered = renderCaregiverInvitationEmail({
          ownerLabel: String(job.template_vars?.ownerLabel || 'WSG-01 Owner'),
          deviceName: String(job.template_vars?.deviceName || 'WSG-01 Washroom Guardian'),
          roomLabel: String(job.template_vars?.roomLabel || 'Washroom'),
          roleLabel: String(job.template_vars?.roleLabel || 'Emergency Responder'),
          inviteDeepLink: deepLink,
          inviteToken: rawToken,
          expiresHours: 24,
        });
        subject = rendered.subject;
        html = rendered.html;
        text = rendered.text;
      } else {
        subject = job.subject || 'WSG-01 Notification';
        text = String(job.template_vars?.text || '');
        html = String(job.template_vars?.html || `<p>${text}</p>`);
      }
    } catch (renderErr: any) {
      await supabase
        .from('email_outbox')
        .update({
          status: 'failed',
          protected_token_payload: null,
          locked_by: null,
          locked_at: null,
          last_error_code: 'TEMPLATE_RENDER_ERROR',
          last_error_message: String(renderErr?.message || 'Failed to prepare email content').slice(0, 200),
          failed_at: nowIso,
          updated_at: nowIso,
        })
        .eq('id', job.id);
      summary.failedPermanent += 1;
      continue;
    }

    // 3. Transmit via provider abstraction preserving idempotency key
    const sendRes = await provider.sendEmail({
      to: job.recipient_email,
      from: opts.fromAddress,
      replyTo: opts.replyToAddress,
      subject,
      html,
      text,
      idempotencyKey: job.idempotency_key,
      tags: [
        { name: 'email_type', value: job.email_type },
        ...(job.device_id ? [{ name: 'device_id', value: job.device_id }] : []),
      ],
    });

    if (sendRes.ok) {
      // Wipe protected_token_payload immediately once accepted by provider
      await supabase
        .from('email_outbox')
        .update({
          status: 'provider_accepted',
          provider: sendRes.provider,
          provider_message_id: sendRes.providerMessageId,
          protected_token_payload: null,
          locked_by: null,
          locked_at: null,
          provider_accepted_at: nowIso,
          last_error_code: null,
          last_error_message: null,
          updated_at: nowIso,
        })
        .eq('id', job.id);

      console.log(`[EmailOutbox] Job ${job.id} accepted by ${sendRes.provider} for ${maskEmail(job.recipient_email)}`);
      summary.accepted += 1;
      continue;
    }

    // 4. Retry vs Permanent Failure (preserving idempotency_key on retries!)
    const attemptsUsed = Number(job.attempt_count || 1);
    const maxAttempts = Number(job.max_attempts || 5);
    const canRetry = sendRes.retryable && attemptsUsed < maxAttempts;

    if (canRetry) {
      const delaySec = computeRetryDelaySeconds(attemptsUsed, sendRes.retryAfterSeconds);
      const nextIso = new Date(currentMs + delaySec * 1000).toISOString();
      const willExceedExpiry = Date.parse(nextIso) > Date.parse(job.expires_at);

      if (!willExceedExpiry) {
        await supabase
          .from('email_outbox')
          .update({
            status: 'queued',
            next_attempt_at: nextIso,
            locked_by: null,
            locked_at: null,
            last_error_code: sendRes.code,
            last_error_message: sendRes.message,
            updated_at: nowIso,
          })
          .eq('id', job.id);
        summary.retrying += 1;
        continue;
      }
    }

    await supabase
      .from('email_outbox')
      .update({
        status: 'failed',
        protected_token_payload: null,
        locked_by: null,
        locked_at: null,
        last_error_code: sendRes.code,
        last_error_message: sendRes.message,
        failed_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', job.id);
    summary.failedPermanent += 1;
  }

  return summary;
}
