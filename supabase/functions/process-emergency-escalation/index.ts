// Supabase Edge Function: process-emergency-escalation
// Server-authoritative background worker executing:
//   1. Due automatic escalations (`claim_due_emergency_escalations`), independent
//      of the owner's mobile app remaining open or online.
//   2. Crash-recoverable emergency notification outbox dispatch + retry backoff
//      + Expo Push receipt reconciliation + dead-lettering + invalid token deactivation.
//   3. Real-time recipient authorization verification at dispatch time (blocking
//      revoked caregivers & logged-out/inactive installation push tokens).

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.8';
import {
  ChannelDispatchResult,
  EmergencyChannelMessage,
  ExpoPushNotificationChannel,
  UnconfiguredEscalationChannel,
} from '../_shared/emergency/channels.ts';

export interface ProcessEscalationDeps {
  supabase?: any;
  fetchFn?: typeof fetch;
  workerSecret?: string;
  serviceRoleKey?: string;
  nowMs?: () => number;
  workerId?: string;
  emailFallbackEnabled?: boolean;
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

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function getEnv(name: string): string {
  const denoEnv = (globalThis as any).Deno?.env;
  return denoEnv && typeof denoEnv.get === 'function' ? denoEnv.get(name) || '' : '';
}

export async function handleProcessEmergencyEscalation(
  req: Request,
  deps: ProcessEscalationDeps = {}
): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return jsonResponse({ error: 'METHOD_NOT_ALLOWED' }, 405);

  const nowMs = deps.nowMs ? deps.nowMs() : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const workerId = deps.workerId || `wsg-esc-worker-${nowMs}`;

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
      if (!supabaseUrl || !serviceRole) {
        return jsonResponse({ error: 'SERVER_MISCONFIGURED' }, 500);
      }
      supabase = createClient(supabaseUrl, serviceRole);
    }

    const pushChannel = new ExpoPushNotificationChannel(deps.fetchFn || fetch);
    const emailChannel = new UnconfiguredEscalationChannel(
      'email_fallback',
      'Email fallback channel requires verified domain credentials (Resend)'
    );

    const summary = {
      escalationsClaimed: 0,
      escalationsTriggered: 0,
      escalationsHalted: 0,
      outboxClaimed: 0,
      recoveredFromCrash: 0,
      unauthorizedCancelled: 0,
      providerAccepted: 0,
      receiptsVerified: 0,
      invalidTokensDeactivated: 0,
      retried: 0,
      deadLettered: 0,
    };

    // =========================================================================
    // PHASE A: Process Due Server-Side Escalation Jobs
    // =========================================================================
    if (typeof supabase.rpc === 'function') {
      const { data: dueEscalations } = await supabase.rpc('claim_due_emergency_escalations', {
        p_worker_id: workerId,
        p_limit: 20,
        p_lease_seconds: 45,
        p_now: nowIso,
      });

      for (const esc of dueEscalations || []) {
        summary.escalationsClaimed += 1;

        const stateUpper = String(esc.event_lifecycle_state || '').toUpperCase();
        // Test isolation or already acknowledged/responding/resolved incident -> halt escalation cleanly
        if (esc.is_test || ['ACKNOWLEDGED', 'RESPONDING', 'RESOLVED', 'CANCELLED'].includes(stateUpper)) {
          await supabase
            .from('emergency_escalations')
            .update({
              status: esc.is_test
                ? 'isolated_test'
                : ['RESOLVED'].includes(stateUpper)
                ? 'halted_resolved'
                : stateUpper === 'CANCELLED'
                ? 'cancelled'
                : 'halted_acknowledged',
              halt_reason: `Halted by state=${stateUpper}`,
              lease_owner: null,
              lease_expires_at: null,
              updated_at: nowIso,
            })
            .eq('id', esc.escalation_id);
          summary.escalationsHalted += 1;
          continue;
        }

        // Verify owner's emergency_settings right now before escalating
        const { data: ownerSettings } = await supabase
          .from('emergency_settings')
          .select('automatic_escalation_enabled, escalation_strategy')
          .eq('user_id', esc.owner_user_id)
          .maybeSingle();

        if (ownerSettings && ownerSettings.automatic_escalation_enabled === false) {
          await supabase
            .from('emergency_escalations')
            .update({
              status: 'disabled',
              halt_reason: 'Disabled by owner emergency_settings',
              lease_owner: null,
              lease_expires_at: null,
              updated_at: nowIso,
            })
            .eq('id', esc.escalation_id);
          summary.escalationsHalted += 1;
          continue;
        }

        // Transition incident lifecycle to ESCALATING via state machine RPC
        await supabase.rpc('transition_emergency_lifecycle', {
          p_event_id: esc.emergency_event_id,
          p_to_state: 'ESCALATING',
          p_actor_user_id: null,
          p_actor_role: 'worker',
          p_reason: `Escalation step ${Number(esc.current_step || 0) + 1} triggered server-side`,
          p_metadata: { escalation_id: esc.escalation_id },
        });

        // Resolve ONLY currently active caregivers (respecting revocations)
        const { data: activeCg } = await supabase
          .from('device_caregivers')
          .select('caregiver_user_id, display_name, caregiver_email')
          .eq('device_id', esc.device_id)
          .eq('owner_user_id', esc.owner_user_id)
          .eq('status', 'active');

        const cgIds = (activeCg || []).map((c: any) => c.caregiver_user_id).filter(Boolean);
        if (cgIds.length > 0) {
          const { data: tokens } = await supabase
            .from('notification_devices')
            .select('user_id, push_token')
            .in('user_id', cgIds)
            .eq('is_active', true);

          for (const t of tokens || []) {
            if (!t?.push_token || !t?.user_id) continue;
            await supabase.from('emergency_notification_outbox').upsert(
              {
                emergency_event_id: esc.emergency_event_id,
                device_id: esc.device_id,
                recipient_user_id: t.user_id,
                push_token: t.push_token,
                channel: 'expo_push',
                escalation_step: Number(esc.current_step || 0) + 1,
                payload: {
                  title: 'ESCALATED: UNACKNOWLEDGED WASHROOM EMERGENCY',
                  body: `Urgent escalation step ${Number(esc.current_step || 0) + 1} for ${esc.device_id} (${esc.event_trigger || 'EMERGENCY'}).`,
                  eventId: esc.emergency_event_id,
                  deviceId: esc.device_id,
                  trigger: esc.event_trigger || 'EMERGENCY',
                  isTest: false,
                  escalated: true,
                },
                status: 'queued',
                attempts: 0,
                next_attempt_at: nowIso,
              },
              { onConflict: 'emergency_event_id,recipient_user_id,push_token', ignoreDuplicates: true }
            );
          }

          // Optional supplementary email fallback if explicitly enabled by config
          if (deps.emailFallbackEnabled) {
            for (const c of activeCg || []) {
              if (c?.caregiver_email && c?.caregiver_user_id) {
                await supabase.from('emergency_notification_outbox').insert({
                  emergency_event_id: esc.emergency_event_id,
                  device_id: esc.device_id,
                  recipient_user_id: c.caregiver_user_id,
                  push_token: c.caregiver_email,
                  channel: 'email_fallback',
                  escalation_step: Number(esc.current_step || 0) + 1,
                  payload: {
                    title: 'WSG-01 Escalated Emergency Alert',
                    body: `Unacknowledged emergency on ${esc.device_id}`,
                    eventId: esc.emergency_event_id,
                    deviceId: esc.device_id,
                  },
                  status: 'queued',
                  attempts: 0,
                  next_attempt_at: nowIso,
                });
              }
            }
          }
        }

        const nextStep = Number(esc.current_step || 0) + 1;
        const maxSteps = Number(esc.max_steps || 3);
        const done = nextStep >= maxSteps;
        const nextDelayMs = Math.max(10, Math.min(300, Number(esc.delay_seconds || 30))) * 1000;

        await supabase
          .from('emergency_escalations')
          .update({
            status: done ? 'completed' : 'escalating',
            current_step: nextStep,
            last_escalated_at: nowIso,
            next_escalation_at: new Date(nowMs + nextDelayMs).toISOString(),
            lease_owner: null,
            lease_expires_at: null,
            updated_at: nowIso,
          })
          .eq('id', esc.escalation_id);

        summary.escalationsTriggered += 1;
      }

      // =========================================================================
      // PHASE B: Claim Outbox Jobs (Pending, Retries, Crashed Leases, Receipts)
      // =========================================================================
      const { data: claimedJobs } = await supabase.rpc('claim_emergency_outbox_jobs', {
        p_worker_id: workerId,
        p_limit: 40,
        p_lease_seconds: 45,
        p_now: nowIso,
      });

      const receiptCheckJobs: any[] = [];

      for (const job of claimedJobs || []) {
        summary.outboxClaimed += 1;
        if (job.recovered_from_crash) summary.recoveredFromCrash += 1;

        // Enforce dispatch-time recipient authorization
        if (job.authorization_valid === false) {
          await supabase.rpc('reconcile_emergency_outbox_attempt', {
            p_outbox_id: job.outbox_id,
            p_outcome: 'cancelled',
            p_provider_ticket_id: null,
            p_error_code: 'RECIPIENT_REVOKED_OR_INACTIVE',
            p_error_message: job.skip_reason || 'Recipient authorization or token no longer active at dispatch time',
            p_latency_ms: 0,
            p_now: nowIso,
          });
          summary.unauthorizedCancelled += 1;
          continue;
        }

        if (job.status === 'provider_accepted' && job.provider_ticket_id) {
          receiptCheckJobs.push(job);
          continue;
        }

        const msg: EmergencyChannelMessage = {
          outboxId: job.outbox_id,
          emergencyEventId: job.emergency_event_id,
          deviceId: job.device_id,
          recipientUserId: job.recipient_user_id,
          target: job.push_token,
          channel: job.channel || 'expo_push',
          title: String(job.payload?.title || 'EMERGENCY: WASHROOM SAFETY ALERT'),
          body: String(job.payload?.body || 'Emergency detected on WSG-01 unit.'),
          isTest: Boolean(job.is_test),
          data: (job.payload && typeof job.payload === 'object') ? job.payload : {},
        };

        let result: ChannelDispatchResult;
        if (msg.channel === 'email_fallback') {
          result = await emailChannel.dispatch(msg);
        } else {
          result = await pushChannel.dispatch(msg);
        }

        const recRes = await supabase.rpc('reconcile_emergency_outbox_attempt', {
          p_outbox_id: job.outbox_id,
          p_outcome: result.outcome,
          p_provider_ticket_id: result.providerTicketId || null,
          p_error_code: result.errorCode || null,
          p_error_message: result.errorMessage || null,
          p_latency_ms: result.latencyMs,
          p_now: nowIso,
        });

        if (result.outcome === 'provider_accepted') summary.providerAccepted += 1;
        else if (result.outcome === 'invalid_token') summary.invalidTokensDeactivated += 1;
        else if (recRes?.data?.status === 'dead_letter') summary.deadLettered += 1;
        else summary.retried += 1;
      }

      // =========================================================================
      // PHASE C: Reconcile Expo Push Delivery Receipts for Accepted Tickets
      // =========================================================================
      if (receiptCheckJobs.length > 0) {
        const ticketIds = receiptCheckJobs
          .map((j) => j.provider_ticket_id)
          .filter((id: unknown): id is string => typeof id === 'string' && id.length > 0);
        const receipts = await pushChannel.checkReceipts(ticketIds);

        for (const job of receiptCheckJobs) {
          const r = receipts[job.provider_ticket_id];
          if (!r) {
            // Receipt not yet available from Expo -> keep as retrying/accepted cleanly
            await supabase.rpc('reconcile_emergency_outbox_attempt', {
              p_outbox_id: job.outbox_id,
              p_outcome: 'provider_accepted',
              p_provider_ticket_id: job.provider_ticket_id,
              p_error_code: null,
              p_error_message: 'Receipt pending at provider',
              p_latency_ms: 0,
              p_now: nowIso,
            });
            continue;
          }

          if (r.status === 'ok') {
            await supabase.rpc('reconcile_emergency_outbox_attempt', {
              p_outbox_id: job.outbox_id,
              p_outcome: 'delivery_receipt_ok',
              p_provider_ticket_id: job.provider_ticket_id,
              p_error_code: null,
              p_error_message: null,
              p_latency_ms: 0,
              p_now: nowIso,
            });
            summary.receiptsVerified += 1;
          } else {
            const isInvalidToken = r.errorCode === 'DeviceNotRegistered' || r.errorCode === 'InvalidCredentials';
            await supabase.rpc('reconcile_emergency_outbox_attempt', {
              p_outbox_id: job.outbox_id,
              p_outcome: isInvalidToken ? 'invalid_token' : 'transient_error',
              p_provider_ticket_id: job.provider_ticket_id,
              p_error_code: r.errorCode || 'RECEIPT_ERROR',
              p_error_message: r.message || 'Receipt reported delivery failure',
              p_latency_ms: 0,
              p_now: nowIso,
            });
            if (isInvalidToken) summary.invalidTokensDeactivated += 1;
            else summary.retried += 1;
          }
        }
      }
    }

    return jsonResponse({ success: true, workerId, timestamp: nowIso, summary }, 200);
  } catch (err: any) {
    console.error('[ProcessEmergencyEscalation] Error:', err?.message || 'internal_error');
    return jsonResponse({ error: 'INTERNAL_ERROR' }, 500);
  }
}

if (typeof (globalThis as any).Deno !== 'undefined') {
  serve((req: Request) => handleProcessEmergencyEscalation(req));
}
