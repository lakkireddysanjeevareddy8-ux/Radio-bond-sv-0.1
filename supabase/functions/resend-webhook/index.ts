// Supabase Edge Function: resend-webhook
// Receives signed Resend webhooks, verifies Svix HMAC-SHA256 signatures,
// deduplicates by svix-id, and applies monotonic out-of-order status transitions
// strictly to email delivery tracking (never granting caregiver access).

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.8';
import { verifyResendWebhookSignature } from '../_shared/email/resendProvider.ts';

export interface ResendWebhookDeps {
  supabase?: any;
  webhookSecret?: string;
  nowSecondsFn?: () => number;
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, svix-id, svix-timestamp, svix-signature',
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

export async function handleResendWebhook(
  req: Request,
  deps: ResendWebhookDeps = {}
): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return jsonResponse({ error: 'METHOD_NOT_ALLOWED' }, 405);

  try {
    const signingSecret = deps.webhookSecret ?? getEnv('RESEND_WEBHOOK_SECRET');
    if (!signingSecret) {
      return jsonResponse({ error: 'WEBHOOK_SECRET_NOT_CONFIGURED' }, 500);
    }

    const rawBody = await req.text();
    const svixId = req.headers.get('svix-id');
    const svixTimestamp = req.headers.get('svix-timestamp');
    const svixSignature = req.headers.get('svix-signature');

    const sigCheck = await verifyResendWebhookSignature({
      rawBody,
      svixId,
      svixTimestamp,
      svixSignature,
      signingSecret,
      nowSeconds: deps.nowSecondsFn ? deps.nowSecondsFn() : undefined,
    });

    if (!sigCheck.valid) {
      return jsonResponse({ error: 'INVALID_WEBHOOK_SIGNATURE', message: sigCheck.reason }, 401);
    }

    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return jsonResponse({ error: 'INVALID_JSON' }, 400);
    }

    const eventType = String(payload?.type || '').trim();
    const emailId = String(payload?.data?.email_id || payload?.data?.id || '').trim();
    const createdAtRaw = payload?.created_at || payload?.data?.created_at;
    const eventTimestampIso = createdAtRaw && !isNaN(Date.parse(createdAtRaw))
      ? new Date(createdAtRaw).toISOString()
      : new Date(sigCheck.timestampSec * 1000).toISOString();

    if (!eventType || !emailId) {
      return jsonResponse({ error: 'MALFORMED_WEBHOOK_EVENT' }, 400);
    }

    let supabase = deps.supabase;
    if (!supabase) {
      const supabaseUrl = getEnv('SUPABASE_URL');
      const serviceRole = getEnv('SUPABASE_SERVICE_ROLE_KEY');
      if (!supabaseUrl || !serviceRole) return jsonResponse({ error: 'SERVER_MISCONFIGURED' }, 500);
      supabase = createClient(supabaseUrl, serviceRole);
    }

    const bounceReason = payload?.data?.bounce?.message || payload?.data?.reason || null;
    const { data: rpcResult, error: rpcErr } = await supabase.rpc('apply_resend_webhook_event', {
      p_svix_id: svixId,
      p_provider_message_id: emailId,
      p_event_type: eventType,
      p_event_timestamp: eventTimestampIso,
      p_error_reason: bounceReason ? String(bounceReason).slice(0, 220) : null,
      p_summary: {
        type: eventType,
        email_id: emailId,
      },
    });

    if (rpcErr) {
      return jsonResponse({ error: 'WEBHOOK_APPLY_FAILED' }, 500);
    }

    return jsonResponse(
      {
        received: true,
        duplicate: Boolean(rpcResult?.duplicate),
        applied: Boolean(rpcResult?.applied),
        status: rpcResult?.status || null,
      },
      200
    );
  } catch (err: any) {
    console.error('[ResendWebhook] Unexpected error:', err?.message || 'internal_error');
    return jsonResponse({ error: 'SERVER_ERROR' }, 500);
  }
}

if (typeof (globalThis as any).Deno !== 'undefined') {
  serve((req: Request) => handleResendWebhook(req));
}
