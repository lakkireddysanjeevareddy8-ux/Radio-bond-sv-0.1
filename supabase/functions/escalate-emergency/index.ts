// Supabase Edge Function: escalate-emergency
// Escalates a verified real emergency to active, enabled trusted contacts
// according to the verified owner's emergency settings and writes audit logs.
//
// Security Model (Phase 2A):
// - Caller must be service_role, the event's owner_user_id, OR an active + enabled
//   caregiver explicitly belonging to event.owner_user_id (cross-tenant links rejected 403).
// - Isolates test emergencies: never transitions test alerts to 'escalating' and never
//   dispatches test alerts to caregivers.
// - Checks emergency_settings.automatic_escalation_enabled before escalating.
// - Ensures revoked or disabled contacts never receive notifications.
// - Uses channelId: 'emergency_alerts_v2'.

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.8';

export interface EscalateDeps {
  supabase?: any;
  fetchFn?: typeof fetch;
  serviceRoleKey?: string;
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

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function getRuntimeEnv(name: string): string {
  const denoEnv = (globalThis as any).Deno?.env;
  if (denoEnv && typeof denoEnv.get === 'function') {
    return denoEnv.get(name) || '';
  }
  return '';
}

export async function handleEscalateEmergency(
  req: Request,
  deps: EscalateDeps = {}
): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const fetchFn = deps.fetchFn || fetch;

  try {
    const supabaseUrl = getRuntimeEnv('SUPABASE_URL');
    const supabaseServiceRole = deps.serviceRoleKey ?? getRuntimeEnv('SUPABASE_SERVICE_ROLE_KEY');

    let supabase = deps.supabase;
    if (!supabase) {
      if (!supabaseUrl || !supabaseServiceRole) {
        return jsonResponse({ error: 'Server misconfigured: missing service credentials' }, 500);
      }
      supabase = createClient(supabaseUrl, supabaseServiceRole);
    }

    const authHeader = req.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return jsonResponse({ error: 'Unauthorized: Bearer token required' }, 401);
    }

    const token = authHeader.replace('Bearer ', '').trim();
    let callerUserId: string | null = null;
    let isServiceRole = false;

    if (supabaseServiceRole && timingSafeEqual(token, supabaseServiceRole)) {
      isServiceRole = true;
    } else {
      const { data: { user }, error: userErr } = await supabase.auth.getUser(token);
      if (userErr || !user) {
        return jsonResponse({ error: 'Unauthorized: Invalid authentication token' }, 401);
      }
      callerUserId = user.id;
    }

    let body: { eventId?: string };
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: 'Invalid JSON payload' }, 400);
    }

    const eventId = String(body?.eventId || '').trim();
    if (!eventId) {
      return jsonResponse({ error: 'Missing eventId' }, 400);
    }

    // 1. Fetch emergency event
    const { data: event, error: eventErr } = await supabase
      .from('emergency_events')
      .select('*')
      .eq('id', eventId)
      .maybeSingle();

    if (eventErr || !event) {
      return jsonResponse({ error: 'Emergency event not found' }, 404);
    }

    const ownerUserId = event.owner_user_id;
    if (!ownerUserId) {
      return jsonResponse({ error: 'Forbidden: Unowned event cannot escalate' }, 403);
    }

    // 2. Strict tenant-scoped caller authorization (must belong to event's owner_user_id)
    if (!isServiceRole && callerUserId) {
      const isOwner = ownerUserId === callerUserId;
      let isAuthorizedCaregiver = false;

      if (!isOwner) {
        try {
          const { data: cgRow } = await supabase
            .from('device_caregivers')
            .select('id, status')
            .eq('device_id', event.device_id)
            .eq('owner_user_id', ownerUserId)
            .eq('caregiver_user_id', callerUserId)
            .maybeSingle();

          if (cgRow?.status === 'active') {
            isAuthorizedCaregiver = true;
          } else if (cgRow && cgRow.status && cgRow.status !== 'active') {
            return jsonResponse({ error: 'Forbidden: Caregiver access has been revoked' }, 403);
          }
        } catch {}

        if (!isAuthorizedCaregiver) {
          const { data: ownerContacts } = await supabase
            .from('emergency_contacts')
            .select('id')
            .eq('owner_user_id', ownerUserId)
            .eq('is_enabled', true);

          const ownerContactIds = (ownerContacts || []).map((c: any) => c.id);
          if (ownerContactIds.length > 0) {
            const { data: contactLink } = await supabase
              .from('trusted_contact_users')
              .select('id')
              .eq('contact_user_id', callerUserId)
              .in('contact_id', ownerContactIds)
              .eq('status', 'active')
              .maybeSingle();

            if (contactLink) isAuthorizedCaregiver = true;
          }
        }

        if (!isAuthorizedCaregiver && event.device_id) {
          const { data: legacyLink } = await supabase
            .from('trusted_contacts')
            .select('id')
            .eq('device_id', event.device_id)
            .eq('owner_user_id', ownerUserId)
            .eq('contact_user_id', callerUserId)
            .eq('status', 'accepted')
            .maybeSingle();
          if (legacyLink) isAuthorizedCaregiver = true;
        }
      }

      if (!isOwner && !isAuthorizedCaregiver) {
        return jsonResponse(
          { error: 'Forbidden: Not authorized to escalate this emergency event' },
          403
        );
      }
    }

    // 3. Strictly isolate test events from caregiver escalation
    const isTest = Boolean(
      event.is_test === true ||
        event.source === 'test' ||
        event.trigger === 'TEST' ||
        event.trigger === 'APP_TEST' ||
        event.metadata?.is_test === true ||
        event.metadata?.isTestAlert === true
    );

    if (isTest) {
      return jsonResponse(
        {
          success: true,
          escalated: false,
          isolatedTestEvent: true,
          message: 'Test emergency event isolated from caregiver escalation',
          eventId,
          dispatchedCount: 0,
        },
        200
      );
    }

    // 4. Stop if already handled
    if (['acknowledged', 'resolved', 'cancelled'].includes(String(event.status || '').toLowerCase())) {
      return jsonResponse(
        {
          success: true,
          escalated: false,
          message: `Escalation stopped: event already ${event.status}`,
          eventId,
        },
        200
      );
    }

    // 5. Fetch owner's emergency settings
    const { data: settings } = await supabase
      .from('emergency_settings')
      .select('*')
      .eq('user_id', ownerUserId)
      .maybeSingle();

    if (settings && settings.automatic_escalation_enabled === false) {
      return jsonResponse(
        {
          success: true,
          escalated: false,
          message: 'Automatic escalation is disabled by the device owner',
          eventId,
          dispatchedCount: 0,
        },
        200
      );
    }

    // Transition status & lifecycle_state to ESCALATING cleanly
    try {
      if (typeof supabase.rpc === 'function') {
        await supabase.rpc('transition_emergency_lifecycle', {
          p_event_id: eventId,
          p_to_state: 'ESCALATING',
          p_actor_user_id: callerUserId,
          p_actor_role: isServiceRole ? 'system' : 'owner',
          p_reason: 'Escalation dispatched',
        });
      }
    } catch {}
    await supabase
      .from('emergency_events')
      .update({ status: 'escalating', lifecycle_state: 'ESCALATING', updated_at: new Date().toISOString() })
      .eq('id', eventId);

    const strategy = settings?.escalation_strategy || 'all';

    // 6. Fetch enabled emergency contacts scoped strictly to verified event owner
    const { data: contacts } = await supabase
      .from('emergency_contacts')
      .select('id, name, email, priority, is_enabled')
      .eq('owner_user_id', ownerUserId)
      .eq('is_enabled', true)
      .order('priority', { ascending: true });

    if (!contacts || contacts.length === 0) {
      return jsonResponse(
        { success: true, escalated: false, message: 'No enabled emergency contacts to escalate to', eventId, dispatchedCount: 0 },
        200
      );
    }

    let targets = contacts;
    if (strategy === 'priority') {
      const minPri = Math.min(...contacts.map((c: any) => c.priority));
      targets = contacts.filter((c: any) => c.priority === minPri);
    }

    // 7. Query ONLY active trusted_contact_users belonging to these enabled contacts
    const contactIds = targets.map((t: any) => t.id);
    const { data: linkedUsers } = await supabase
      .from('trusted_contact_users')
      .select('contact_id, contact_user_id')
      .in('contact_id', contactIds)
      .eq('status', 'active');

    const contactToUserMap = new Map<string, string>();
    (linkedUsers || []).forEach((u: any) => {
      if (u?.contact_id && u?.contact_user_id) {
        contactToUserMap.set(u.contact_id, u.contact_user_id);
      }
    });

    const userIds = Array.from(new Set(Array.from(contactToUserMap.values())));
    let pushTokens: any[] = [];
    if (userIds.length > 0) {
      const { data: devTokens } = await supabase
        .from('notification_devices')
        .select('push_token, user_id, platform')
        .in('user_id', userIds)
        .eq('is_active', true);
      pushTokens = devTokens || [];
    }

    const userToTokensMap = new Map<string, string[]>();
    for (const t of pushTokens) {
      if (!userToTokensMap.has(t.user_id)) {
        userToTokensMap.set(t.user_id, []);
      }
      userToTokensMap.get(t.user_id)!.push(t.push_token);
    }

    const locationLink =
      event.location_shared && event.location_lat && event.location_lng
        ? `https://maps.google.com/?q=${event.location_lat},${event.location_lng}`
        : null;

    let dispatchedCount = 0;

    for (const target of targets) {
      const recipientUserId = contactToUserMap.get(target.id);

      const { data: existingNotif } = await supabase
        .from('emergency_notifications')
        .select('id, status')
        .eq('emergency_event_id', eventId)
        .eq('contact_id', target.id)
        .maybeSingle();

      if (existingNotif && (existingNotif.status === 'sent' || existingNotif.status === 'delivered')) {
        continue;
      }

      const tokens = recipientUserId ? userToTokensMap.get(recipientUserId) || [] : [];
      if (tokens.length === 0) {
        await supabase.from('emergency_notifications').insert({
          emergency_event_id: eventId,
          contact_id: target.id,
          recipient_user_id: recipientUserId,
          notification_type: 'push',
          status: 'failed',
          failure_reason: 'Recipient has not registered an active push notification device in the WSG-01 app.',
        });
        continue;
      }

      const expoMessages = tokens.map((pushToken) => ({
        to: pushToken,
        title: 'EMERGENCY: WASHROOM SAFETY ALERT',
        body: `Urgent: Emergency alert on washroom guardian (${event.trigger || 'incident'}).${locationLink ? ' Location attached.' : ''} Tap to view.`,
        sound: 'emergency_siren.wav',
        priority: 'high',
        channelId: 'emergency_alerts_v2',
        data: {
          type: 'WSG01_EMERGENCY',
          eventId,
          externalEventId: event.external_event_id,
          deviceId: event.device_id,
          status: 'escalating',
          trigger: event.trigger,
          timestamp: event.detected_at,
          isTest: false,
          locationLat: event.location_lat,
          locationLng: event.location_lng,
          locationShared: event.location_shared,
        },
      }));

      try {
        const resp = await fetchFn('https://exp.host/--/api/v2/push/send', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(expoMessages),
        });

        const result = await resp.json();
        const success = resp.ok;
        if (success) dispatchedCount += expoMessages.length;

        await supabase.from('emergency_notifications').insert({
          emergency_event_id: eventId,
          contact_id: target.id,
          recipient_user_id: recipientUserId,
          notification_type: 'push',
          status: success ? 'provider_accepted' : 'failed',
          provider_message_id: result?.data?.[0]?.id,
          sent_at: new Date().toISOString(),
          failed_at: !success ? new Date().toISOString() : undefined,
          failure_reason: !success ? 'Push provider delivery error' : undefined,
        });
      } catch (err: any) {
        await supabase.from('emergency_notifications').insert({
          emergency_event_id: eventId,
          contact_id: target.id,
          recipient_user_id: recipientUserId,
          notification_type: 'push',
          status: 'failed',
          failed_at: new Date().toISOString(),
          failure_reason: err?.message || 'Network dispatch error',
        });
      }
    }

    return jsonResponse(
      {
        success: true,
        escalated: true,
        eventId,
        dispatchedCount,
        targetsEvaluated: targets.length,
      },
      200
    );
  } catch (err: any) {
    console.error('[EscalateEmergency] Error:', err?.message || 'internal_error');
    return jsonResponse({ error: 'Server error escalating emergency' }, 500);
  }
}

if (typeof (globalThis as any).Deno !== 'undefined') {
  serve((req: Request) => handleEscalateEmergency(req));
}
