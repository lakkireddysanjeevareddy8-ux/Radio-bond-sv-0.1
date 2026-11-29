// Supabase Edge Function: device-emergency-ingress
// Authenticated IoT ingress endpoint for WSG-01 hardware devices reporting
// emergency events over Wi-Fi directly to the cloud backend.
//
// Authentication: Validates x-device-id and x-device-token (pairing token)
// against the devices table without embedding service-role keys in firmware.

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.8';

interface DeviceEmergencyPayload {
  type?: string;
  event?: string;
  id?: string;
  eventId?: string;
  deviceId?: string;
  deviceName?: string;
  trigger?: string;
  source?: string;
  timestamp?: number | string;
  is_test?: boolean;
  severity?: string;
  stillness_seconds?: number;
  token?: string;
  location_lat?: number;
  location_lng?: number;
  location_shared?: boolean;
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', {
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-device-id, x-device-token',
      },
    });
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
    const supabaseServiceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || supabaseAnonKey;

    const supabase = createClient(supabaseUrl, supabaseServiceRole);

    let body: DeviceEmergencyPayload;
    try {
      body = await req.json();
    } catch {
      return new Response(JSON.stringify({ error: 'Invalid JSON payload' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // 1. Resolve Device ID and Pairing Token
    const deviceId = (
      req.headers.get('x-device-id') ||
      body.deviceId ||
      'WSG-000001'
    ).trim();

    const deviceToken = (
      req.headers.get('x-device-token') ||
      body.token ||
      ''
    ).trim();

    if (!deviceToken) {
      return new Response(
        JSON.stringify({
          status: 'ERROR',
          error: 'AUTH_FAILED',
          message: 'Valid device pairing token required in x-device-token header or payload token field',
        }),
        {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }

    // 2. Authenticate Device Against Supabase devices Table
    const { data: devRecord, error: devErr } = await supabase
      .from('devices')
      .select('id, owner_user_id, device_token, device_name, name, room')
      .eq('id', deviceId)
      .maybeSingle();

    if (devErr || !devRecord) {
      // Check canonical alias 'WSG-000001'
      const { data: aliasRecord } = await supabase
        .from('devices')
        .select('id, owner_user_id, device_token, device_name, name, room')
        .eq('id', 'WSG-000001')
        .maybeSingle();

      if (!aliasRecord || aliasRecord.device_token !== deviceToken) {
        return new Response(
          JSON.stringify({
            status: 'ERROR',
            error: 'AUTH_FAILED',
            message: 'Device authentication failed: Device ID not found or pairing token mismatch',
          }),
          {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }
    } else if (devRecord.device_token && devRecord.device_token.trim() !== deviceToken) {
      return new Response(
        JSON.stringify({
          status: 'ERROR',
          error: 'AUTH_FAILED',
          message: 'Device authentication failed: Invalid device pairing token',
        }),
        {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }

    const effectiveOwnerId = devRecord?.owner_user_id;
    const effectiveDeviceName =
      devRecord?.device_name ||
      devRecord?.name ||
      body.deviceName ||
      `WSG-01 (${deviceId})`;
    const effectiveRoom = devRecord?.room || 'Washroom';

    // 3. Normalize Event ID for BLE & Cloud Deduplication
    const eventId = String(
      body.eventId ||
      body.id ||
      `emg_${deviceId}_${Date.now()}`
    );

    const isTest = Boolean(
      body.is_test ||
      body.event === 'TEST_EMERGENCY' ||
      body.trigger === 'APP_TEST' ||
      body.trigger === 'TEST'
    );

    const trigger = body.trigger || (isTest ? 'APP_TEST' : (body.source || 'HARDWARE_RADAR'));
    const severity = body.severity || 'CRITICAL';
    const timestampStr = typeof body.timestamp === 'number'
      ? new Date(body.timestamp * 1000).toISOString()
      : (body.timestamp || new Date().toISOString());

    // 4. Store Event in emergency_events Table
    const eventRow = {
      id: eventId,
      device_id: deviceId,
      owner_user_id: effectiveOwnerId,
      trigger: trigger,
      status: 'active',
      is_test: isTest,
      detected_at: timestampStr,
      created_at: new Date().toISOString(),
      metadata: {
        source: body.source || 'ESP32_WIFI',
        severity: severity,
        room: effectiveRoom,
        deviceName: effectiveDeviceName,
        stillness_seconds: body.stillness_seconds,
        via_ingress: true,
      },
    };

    const { error: insertErr } = await supabase
      .from('emergency_events')
      .upsert(eventRow, { onConflict: 'id' });

    if (insertErr) {
      console.warn('[Ingress] Warning on emergency_events upsert:', insertErr);
    }

    // Also update emergencies table for legacy mobile dashboards
    try {
      await supabase.from('emergencies').upsert({
        device_id: deviceId,
        user_id: effectiveOwnerId,
        status: 'ACTIVE',
        trigger_type: trigger,
        detected_at: timestampStr,
        created_at: new Date().toISOString(),
      });
    } catch {}

    // 5. Query Active Push Tokens for Owner and Authorized Caregivers
    let targetTokens: { push_token: string; user_id?: string; isOwner: boolean }[] = [];

    if (effectiveOwnerId) {
      // Owner push tokens
      const { data: ownerDevs } = await supabase
        .from('notification_devices')
        .select('push_token, user_id')
        .eq('user_id', effectiveOwnerId)
        .eq('is_active', true);

      (ownerDevs || []).forEach((t: any) => {
        if (t?.push_token) targetTokens.push({ push_token: t.push_token, user_id: t.user_id, isOwner: true });
      });

      // Authorized trusted contacts (caregivers & family members)
      const { data: contacts } = await supabase
        .from('emergency_contacts')
        .select('id')
        .eq('owner_user_id', effectiveOwnerId)
        .eq('is_enabled', true);

      if (contacts && contacts.length > 0) {
        const contactIds = contacts.map((c: any) => c.id);
        const { data: linkedUsers } = await supabase
          .from('trusted_contact_users')
          .select('contact_user_id')
          .in('contact_id', contactIds)
          .eq('status', 'active');

        const contactUserIds = (linkedUsers || []).map((l: any) => l.contact_user_id).filter(Boolean);

        if (contactUserIds.length > 0) {
          const { data: contactDevs } = await supabase
            .from('notification_devices')
            .select('push_token, user_id')
            .in('user_id', contactUserIds)
            .eq('is_active', true);

          (contactDevs || []).forEach((t: any) => {
            if (t?.push_token) targetTokens.push({ push_token: t.push_token, user_id: t.user_id, isOwner: false });
          });
        }
      }
    }

    // Also include tokens linked to device directly in device_push_tokens
    const { data: legacyDevTokens } = await supabase
      .from('device_push_tokens')
      .select('push_token, user_id')
      .eq('device_id', deviceId)
      .eq('active', true);

    (legacyDevTokens || []).forEach((t: any) => {
      if (t?.push_token && !targetTokens.some((existing) => existing.push_token === t.push_token)) {
        targetTokens.push({ push_token: t.push_token, user_id: t.user_id, isOwner: true });
      }
    });

    // Deduplicate tokens
    const uniqueTokensMap = new Map<string, any>();
    targetTokens.forEach((item) => uniqueTokensMap.set(item.push_token, item));
    const uniqueRecipients = Array.from(uniqueTokensMap.values());

    // 6. Build and Dispatch High-Priority Expo Push Notifications
    const pushMessages = [];
    const notifTitle = isTest
      ? '🚨 TEST EMERGENCY ALERT'
      : '🚨 EMERGENCY: WASHROOM SAFETY ALERT';

    const notifBody = isTest
      ? `[TEST MODE] Safety verification from ${effectiveDeviceName} (${effectiveRoom}). Tap to open alarm.`
      : `Critical safety event on ${effectiveDeviceName} (${effectiveRoom}). Trigger: ${trigger}. Tap to respond.`;

    for (const recipient of uniqueRecipients) {
      if (
        recipient.push_token.startsWith('ExponentPushToken[') ||
        recipient.push_token.startsWith('ExpoPushToken[')
      ) {
        pushMessages.push({
          to: recipient.push_token,
          title: notifTitle,
          body: notifBody,
          sound: 'emergency_siren.wav',
          priority: 'high',
          channelId: 'emergency_alerts_v2',
          categoryIdentifier: 'emergency',
          _displayInForeground: true,
          interruptionLevel: 'time-sensitive',
          data: {
            type: 'WSG01_EMERGENCY',
            eventId: eventId,
            deviceId: deviceId,
            deviceName: effectiveDeviceName,
            trigger: trigger,
            severity: severity,
            timestamp: timestampStr,
            status: 'ACTIVE',
            isTestAlert: isTest,
            room: effectiveRoom,
            locationLabel: effectiveRoom,
            _aps: {
              'interruption-level': 'time-sensitive',
              sound: {
                critical: 1,
                name: 'emergency_siren.wav',
                volume: 1.0,
              },
            },
          },
        });
      }
    }
          },
        });
      }
    }

    let pushSuccess = false;
    let pushResult: any = null;

    if (pushMessages.length > 0) {
      try {
        const pushRes = await fetch('https://exp.host/--/api/v2/push/send', {
          method: 'POST',
          headers: {
            'Accept': 'application/json',
            'Accept-Encoding': 'gzip, deflate',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(pushMessages),
        });
        pushResult = await pushRes.json();
        pushSuccess = pushRes.ok;
        console.log(`[Ingress] Dispatched ${pushMessages.length} emergency push notification(s)`);
      } catch (pushErr) {
        console.error('[Ingress] Push dispatch network error:', pushErr);
      }
    }

    // 7. Log Notifications in emergency_notifications Table
    try {
      for (const r of uniqueRecipients) {
        if (r.user_id) {
          await supabase.from('emergency_notifications').insert({
            emergency_event_id: eventId,
            recipient_user_id: r.user_id,
            notification_type: 'push',
            status: pushSuccess ? 'delivered' : 'failed',
            sent_at: new Date().toISOString(),
            delivered_at: pushSuccess ? new Date().toISOString() : undefined,
          });
        }
      }
    } catch {}

    // 8. Return Authenticated Success Confirmation to ESP32
    return new Response(
      JSON.stringify({
        status: 'OK',
        success: true,
        eventId: eventId,
        deviceId: deviceId,
        delivered: true,
        pushDispatched: pushSuccess,
        recipientsCount: uniqueRecipients.length,
        timestamp: new Date().toISOString(),
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  } catch (err: any) {
    console.error('[Ingress] Server error:', err);
    return new Response(
      JSON.stringify({ status: 'ERROR', error: 'SERVER_ERROR', message: err.message || 'Server error' }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
});
