// Resend EmailProvider implementation + Svix HMAC-SHA256 webhook signature verifier

import { EmailProvider, SendEmailRequest, SendEmailResult } from './types.ts';
import { timingSafeEqual } from './cryptoTokens.ts';

export interface ResendProviderConfig {
  apiKey: string;
  endpointUrl?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

export class ResendEmailProvider implements EmailProvider {
  public readonly providerName = 'resend';
  private readonly apiKey: string;
  private readonly endpointUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(config: ResendProviderConfig) {
    this.apiKey = (config.apiKey || '').trim();
    this.endpointUrl = config.endpointUrl || 'https://api.resend.com/emails';
    this.timeoutMs = config.timeoutMs ?? 8000;
    this.fetchFn = config.fetchFn || fetch;
  }

  public async sendEmail(req: SendEmailRequest): Promise<SendEmailResult> {
    if (!this.apiKey) {
      return {
        ok: false,
        provider: this.providerName,
        retryable: true,
        kind: 'unauthorized_provider',
        code: 'MISSING_API_KEY',
        message: 'Email provider API key is not configured on server',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const resp = await this.fetchFn(this.endpointUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': req.idempotencyKey,
        },
        body: JSON.stringify({
          from: req.from,
          to: [req.to],
          reply_to: req.replyTo,
          subject: req.subject,
          html: req.html,
          text: req.text,
          tags: req.tags,
        }),
        signal: controller.signal,
      });

      const rawText = await resp.text();
      let parsed: any = null;
      try {
        parsed = rawText ? JSON.parse(rawText) : null;
      } catch {
        parsed = null;
      }

      if (resp.ok && parsed?.id) {
        return {
          ok: true,
          provider: this.providerName,
          providerMessageId: String(parsed.id),
          status: 'provider_accepted',
        };
      }

      const retryAfterHeader = resp.headers?.get?.('retry-after');
      const retryAfterSeconds = retryAfterHeader && !isNaN(Number(retryAfterHeader))
        ? Math.max(1, Number(retryAfterHeader))
        : undefined;

      const errCode = String(parsed?.name || `HTTP_${resp.status}`);
      const errMessage = String(parsed?.message || `Email provider returned HTTP ${resp.status}`).slice(0, 220);

      if (resp.status === 429) {
        const isQuota = /quota|limit_exceeded|daily/i.test(`${errCode} ${errMessage}`);
        return {
          ok: false,
          provider: this.providerName,
          retryable: true,
          kind: isQuota ? 'quota_exhausted' : 'rate_limited',
          code: isQuota ? 'QUOTA_EXHAUSTED' : 'RATE_LIMITED',
          message: errMessage,
          retryAfterSeconds: retryAfterSeconds ?? (isQuota ? 1800 : 60),
        };
      }

      if (resp.status >= 500) {
        return {
          ok: false,
          provider: this.providerName,
          retryable: true,
          kind: 'provider_outage',
          code: errCode,
          message: errMessage,
        };
      }

      if (resp.status === 401 || resp.status === 403) {
        return {
          ok: false,
          provider: this.providerName,
          retryable: false,
          kind: 'unauthorized_provider',
          code: errCode,
          message: 'Email provider authentication or domain verification failed',
        };
      }

      return {
        ok: false,
        provider: this.providerName,
        retryable: false,
        kind: 'invalid_request',
        code: errCode,
        message: errMessage,
      };
    } catch (err: any) {
      const isAbort = err?.name === 'AbortError' || /timeout|aborted/i.test(String(err?.message || ''));
      return {
        ok: false,
        provider: this.providerName,
        retryable: true,
        kind: isAbort ? 'ambiguous_timeout' : 'provider_outage',
        code: isAbort ? 'AMBIGUOUS_TIMEOUT' : 'NETWORK_ERROR',
        message: isAbort
          ? 'Provider request timed out; safe to retry using preserved idempotency key'
          : 'Temporary network failure reaching email provider',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

export interface WebhookVerifyInput {
  rawBody: string;
  svixId: string | null;
  svixTimestamp: string | null;
  svixSignature: string | null;
  signingSecret: string;
  nowSeconds?: number;
  toleranceSeconds?: number;
}

export async function verifyResendWebhookSignature(
  input: WebhookVerifyInput
): Promise<{ valid: true; timestampSec: number } | { valid: false; reason: string }> {
  const { rawBody, svixId, svixTimestamp, svixSignature, signingSecret } = input;
  if (!signingSecret || !svixId || !svixTimestamp || !svixSignature) {
    return { valid: false, reason: 'Missing required webhook verification headers or secret' };
  }

  const tsSec = Number(svixTimestamp);
  if (!Number.isFinite(tsSec) || tsSec <= 0) {
    return { valid: false, reason: 'Invalid webhook timestamp' };
  }

  const nowSec = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = input.toleranceSeconds ?? 300; // 5-minute replay protection
  if (Math.abs(nowSec - tsSec) > tolerance) {
    return { valid: false, reason: 'Webhook timestamp outside allowed replay window' };
  }

  const secretPart = (
    signingSecret.startsWith('whsec_')
      ? signingSecret.slice('whsec_'.length)
      : signingSecret
  ).trim();

  let secretBytes: Uint8Array;
  try {
    const bin = atob(secretPart);
    secretBytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      secretBytes[i] = bin.charCodeAt(i);
    }
  } catch {
    return { valid: false, reason: 'Malformed webhook signing secret' };
  }

  const signedContent = `${svixId}.${svixTimestamp}.${rawBody}`;
  const hmacKey = await globalThis.crypto.subtle.importKey(
    'raw',
    secretBytes as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = new Uint8Array(
    await globalThis.crypto.subtle.sign('HMAC', hmacKey, new TextEncoder().encode(signedContent))
  );

  let expectedBin = '';
  for (let i = 0; i < sigBuf.length; i++) {
    expectedBin += String.fromCharCode(sigBuf[i]);
  }
  const expectedB64 = btoa(expectedBin);

  // Svix header can list space-delimited "v1,<sig> v1,<sig2>"
  const candidates = svixSignature.trim().split(/\s+/);
  for (const item of candidates) {
    const commaIdx = item.indexOf(',');
    if (commaIdx <= 0) continue;
    const version = item.slice(0, commaIdx);
    const sig = item.slice(commaIdx + 1);
    if (version === 'v1' && sig && timingSafeEqual(sig, expectedB64)) {
      return { valid: true, timestampSec: tsSec };
    }
  }

  return { valid: false, reason: 'Webhook HMAC signature mismatch' };
}
