// Provider-independent multi-channel emergency delivery abstraction (Phase 4)
// Supports:
//  - Expo Push notifications (Push Send API + Expo Receipt reconciliation)
//  - Android Native high-priority emergency channel metadata (emergency_alerts_v2)
//  - Supplementary Email Fallback via Phase 3A EmailProvider (optional, explicit config only)
//  - Configurable interfaces for future SMS and automated Voice-Call escalation

export type EmergencyChannelType =
  | 'expo_push'
  | 'android_native'
  | 'email_fallback'
  | 'sms'
  | 'voice_call';

export type OutboxOutcome =
  | 'provider_accepted'
  | 'delivery_receipt_ok'
  | 'transient_error'
  | 'timeout'
  | 'invalid_token'
  | 'permanent_error'
  | 'cancelled';

export interface EmergencyChannelMessage {
  outboxId: string;
  emergencyEventId: string;
  deviceId: string;
  recipientUserId: string;
  target: string; // Expo push token, email address, or E.164 phone (for future SMS/voice)
  channel: EmergencyChannelType;
  title: string;
  body: string;
  isTest: boolean;
  data: Record<string, unknown>;
}

export interface ChannelDispatchResult {
  outcome: OutboxOutcome;
  providerTicketId?: string;
  errorCode?: string;
  errorMessage?: string;
  latencyMs: number;
}

export interface EmergencyDeliveryChannel {
  readonly channel: EmergencyChannelType;
  dispatch(message: EmergencyChannelMessage): Promise<ChannelDispatchResult>;
}

export interface SmsProviderConfig {
  enabled: boolean;
  providerName?: string;
}

export interface VoiceCallProviderConfig {
  enabled: boolean;
  providerName?: string;
}

export class ExpoPushNotificationChannel implements EmergencyDeliveryChannel {
  public readonly channel: EmergencyChannelType = 'expo_push';
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(fetchFn: typeof fetch = fetch, timeoutMs = 8000) {
    this.fetchFn = fetchFn;
    this.timeoutMs = timeoutMs;
  }

  public async dispatch(msg: EmergencyChannelMessage): Promise<ChannelDispatchResult> {
    const start = Date.now();
    if (!msg.target || (!msg.target.startsWith('ExponentPushToken[') && !msg.target.startsWith('ExpoPushToken['))) {
      return {
        outcome: 'invalid_token',
        errorCode: 'MALFORMED_EXPO_TOKEN',
        errorMessage: 'Push token is missing or not a valid Expo push token format',
        latencyMs: Date.now() - start,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const resp = await this.fetchFn('https://exp.host/--/api/v2/push/send', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Accept-Encoding': 'gzip, deflate',
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify([
          {
            to: msg.target,
            title: msg.title,
            body: msg.body,
            sound: msg.isTest ? 'default' : 'emergency_siren.wav',
            priority: 'high',
            ttl: 900,
            channelId: 'emergency_alerts_v2',
            categoryIdentifier: 'emergency',
            _displayInForeground: true,
            interruptionLevel: 'time-sensitive',
            data: {
              ...msg.data,
              type: 'WSG01_EMERGENCY',
              eventId: msg.emergencyEventId,
              deviceId: msg.deviceId,
              isTest: msg.isTest,
              isTestAlert: msg.isTest,
            },
          },
        ]),
      });

      const latencyMs = Date.now() - start;
      const parsed = await resp.json().catch(() => ({}));

      if (!resp.ok) {
        const isTransient = resp.status === 429 || resp.status >= 500;
        return {
          outcome: isTransient ? 'transient_error' : 'permanent_error',
          errorCode: `HTTP_${resp.status}`,
          errorMessage: `Expo Push HTTP ${resp.status}`,
          latencyMs,
        };
      }

      const ticket = Array.isArray(parsed?.data) ? parsed.data[0] : parsed?.data;
      if (ticket?.status === 'error') {
        const errCode = String(ticket?.details?.error || ticket?.message || 'PUSH_TICKET_ERROR');
        if (errCode === 'DeviceNotRegistered' || errCode === 'InvalidCredentials') {
          return {
            outcome: 'invalid_token',
            errorCode: errCode,
            errorMessage: String(ticket?.message || errCode),
            latencyMs,
          };
        }
        return {
          outcome: 'transient_error',
          errorCode: errCode,
          errorMessage: String(ticket?.message || errCode),
          latencyMs,
        };
      }

      return {
        outcome: 'provider_accepted',
        providerTicketId: ticket?.id ? String(ticket.id) : undefined,
        latencyMs,
      };
    } catch (err: any) {
      const latencyMs = Date.now() - start;
      const isTimeout = err?.name === 'AbortError' || /timeout|aborted/i.test(String(err?.message || ''));
      return {
        outcome: isTimeout ? 'timeout' : 'transient_error',
        errorCode: isTimeout ? 'NETWORK_TIMEOUT' : 'NETWORK_ERROR',
        errorMessage: String(err?.message || 'Push transport error').slice(0, 250),
        latencyMs,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async checkReceipts(
    ticketIds: string[]
  ): Promise<Record<string, { status: 'ok' | 'error'; errorCode?: string; message?: string }>> {
    if (ticketIds.length === 0) return {};
    try {
      const resp = await this.fetchFn('https://exp.host/--/api/v2/push/getReceipts', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ids: ticketIds }),
      });
      if (!resp.ok) return {};
      const json = await resp.json().catch(() => ({}));
      const out: Record<string, { status: 'ok' | 'error'; errorCode?: string; message?: string }> = {};
      const dataMap = json?.data || {};
      for (const id of ticketIds) {
        const rec = dataMap[id];
        if (!rec) continue;
        if (rec.status === 'ok') {
          out[id] = { status: 'ok' };
        } else if (rec.status === 'error') {
          out[id] = {
            status: 'error',
            errorCode: String(rec?.details?.error || 'RECEIPT_ERROR'),
            message: String(rec?.message || 'Expo push receipt failed'),
          };
        }
      }
      return out;
    } catch {
      return {};
    }
  }
}

export class UnconfiguredEscalationChannel implements EmergencyDeliveryChannel {
  public readonly channel: EmergencyChannelType;
  private readonly reason: string;

  constructor(channel: 'email_fallback' | 'sms' | 'voice_call', reason: string) {
    this.channel = channel;
    this.reason = reason;
  }

  public async dispatch(_msg: EmergencyChannelMessage): Promise<ChannelDispatchResult> {
    return {
      outcome: 'permanent_error',
      errorCode: 'CHANNEL_NOT_CONFIGURED',
      errorMessage: this.reason,
      latencyMs: 0,
    };
  }
}
