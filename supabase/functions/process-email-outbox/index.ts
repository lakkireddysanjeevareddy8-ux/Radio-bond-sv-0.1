// Supabase Edge Function: process-email-outbox
// Scheduled / webhook-triggered background worker that safely claims queued email
// jobs using FOR UPDATE SKIP LOCKED, enforces retries/expiration, and delivers via Resend.

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.8';
import { EmailOutboxJob, EmailProvider } from '../_shared/email/types.ts';
import { ResendEmailProvider } from '../_shared/email/resendProvider.ts';
import { timingSafeEqual } from '../_shared/email/cryptoTokens.ts';
import { processClaimedOutboxJobs } from '../_shared/email/outboxProcessor.ts';

export interface OutboxWorkerDeps {
  supabase?: any;
  emailProvider?: EmailProvider;
  workerSecret?: string;
  serviceRoleKey?: string;
  fromAddress?: string;
  replyToAddress?: string;
  deepLinkBase?: string;
  tokenEncryptionKey?: string;
  nowMs?: () => number;
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, content-type, x-outbox-secret',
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

export async function handleProcessEmailOutbox(
  req: Request,
  deps: OutboxWorkerDeps = {}
): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return jsonResponse({ error: 'METHOD_NOT_ALLOWED' }, 405);

  try {
    const supabaseUrl = getEnv('SUPABASE_URL');
    const serviceRole = deps.serviceRoleKey ?? getEnv('SUPABASE_SERVICE_ROLE_KEY');
    const workerSecret = deps.workerSecret ?? getEnv('OUTBOX_WORKER_SECRET');

    const authHeader = req.headers.get('Authorization') || '';
    const secretHeader = req.headers.get('x-outbox-secret') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    const authorizedBySecret = Boolean(workerSecret && secretHeader && timingSafeEqual(secretHeader, workerSecret));
    const authorizedByServiceRole = Boolean(serviceRole && bearer && timingSafeEqual(bearer, serviceRole));

    if (!authorizedBySecret && !authorizedByServiceRole) {
      return jsonResponse({ error: 'UNAUTHORIZED' }, 401);
    }

    let supabase = deps.supabase;
    if (!supabase) {
      if (!supabaseUrl || !serviceRole) return jsonResponse({ error: 'SERVER_MISCONFIGURED' }, 500);
      supabase = createClient(supabaseUrl, serviceRole);
    }

    let body: { workerId?: string; limit?: number } = {};
    try {
      const txt = await req.text();
      if (txt) body = JSON.parse(txt);
    } catch {
      body = {};
    }

    const workerId = String(body.workerId || `outbox-${Date.now()}`).slice(0, 64);
    const limit = Math.max(1, Math.min(Number(body.limit || 20), 50));

    let claimedJobs: any = null;
    let claimErr: any = null;
    const v2Res = await supabase.rpc('claim_email_outbox_jobs_v2', {
      p_worker_id: workerId,
      p_limit: limit,
      p_lease_seconds: 300,
      p_idempotency_retention_seconds: 86400,
    });
    if (v2Res.error && deps.supabase && /Unknown RPC|does not exist/i.test(String(v2Res.error.message || ''))) {
      const v1Res = await supabase.rpc('claim_email_outbox_jobs', {
        p_worker_id: workerId,
        p_limit: limit,
      });
      claimedJobs = v1Res.data;
      claimErr = v1Res.error;
    } else {
      claimedJobs = v2Res.data;
      claimErr = v2Res.error;
    }

    if (claimErr) {
      return jsonResponse({ error: 'CLAIM_FAILED' }, 500);
    }

    const jobs: EmailOutboxJob[] = Array.isArray(claimedJobs) ? claimedJobs : [];
    const provider = deps.emailProvider || new ResendEmailProvider({ apiKey: getEnv('RESEND_API_KEY') });

    const summary = await processClaimedOutboxJobs(supabase, provider, jobs, {
      fromAddress: deps.fromAddress || getEnv('RESEND_FROM_EMAIL') || 'WSG-01 Safety Alerts <alerts@wsg-safety.example>',
      replyToAddress: deps.replyToAddress || getEnv('RESEND_REPLY_TO_EMAIL') || undefined,
      appDeepLinkBase: deps.deepLinkBase || getEnv('WSG_INVITE_DEEP_LINK_BASE') || 'wsg01://invite',
      tokenEncryptionKey: deps.tokenEncryptionKey ?? getEnv('EMAIL_TOKEN_ENCRYPTION_KEY'),
      allowMockFallback: Boolean(deps.supabase),
      nowMs: deps.nowMs,
    });

    return jsonResponse({ success: true, workerId, ...summary }, 200);
  } catch (err: any) {
    console.error('[ProcessEmailOutbox] Unexpected error:', err?.message || 'internal_error');
    return jsonResponse({ error: 'SERVER_ERROR' }, 500);
  }
}

if (typeof (globalThis as any).Deno !== 'undefined') {
  serve((req: Request) => handleProcessEmailOutbox(req));
}
