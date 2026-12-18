// Provider-independent transactional email interfaces and delivery state definitions

export type EmailDeliveryStatus =
  | 'queued'
  | 'processing'
  | 'provider_accepted'
  | 'delivered'
  | 'delayed'
  | 'bounced'
  | 'failed'
  | 'expired'
  | 'cancelled';

export type EmailProviderErrorKind =
  | 'quota_exhausted'
  | 'rate_limited'
  | 'ambiguous_timeout'
  | 'provider_outage'
  | 'invalid_request'
  | 'unauthorized_provider';

export interface SendEmailRequest {
  to: string;
  from: string;
  replyTo?: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
  tags?: Array<{ name: string; value: string }>;
}

export type SendEmailResult =
  | {
      ok: true;
      provider: string;
      providerMessageId: string;
      status: 'provider_accepted';
    }
  | {
      ok: false;
      provider: string;
      retryable: boolean;
      kind: EmailProviderErrorKind;
      code: string;
      message: string;
      retryAfterSeconds?: number;
    };

export interface EmailProvider {
  readonly providerName: string;
  sendEmail(req: SendEmailRequest): Promise<SendEmailResult>;
}

export interface EmailOutboxJob {
  id: string;
  email_type:
    | 'caregiver_invitation'
    | 'invitation_revoked'
    | 'ownership_transfer_notice'
    | 'security_alert'
    | 'emergency_fallback_email';
  related_invitation_id?: string | null;
  owner_user_id?: string | null;
  device_id?: string | null;
  recipient_email: string;
  subject: string;
  template_name: string;
  template_vars: Record<string, any>;
  protected_token_payload?: string | null;
  idempotency_key: string;
  provider: string;
  provider_message_id?: string | null;
  status: EmailDeliveryStatus;
  attempt_count: number;
  max_attempts: number;
  next_attempt_at: string;
  expires_at: string;
  created_at?: string;
  ambiguous_timeout_at?: string | null;
  cancelled_at?: string | null;
}

const STATUS_RANK: Record<string, number> = {
  queued: 1,
  processing: 1,
  provider_accepted: 2,
  delayed: 3,
  delivered: 4,
  bounced: 5,
  failed: 5,
  expired: 5,
  cancelled: 5,
};

export type ResendWebhookEventType =
  | 'email.sent'
  | 'email.delivered'
  | 'email.delivery_delayed'
  | 'email.bounced'
  | 'email.complained'
  | 'email.failed';

export function mapWebhookEventToStatus(eventType: string): EmailDeliveryStatus | null {
  switch (eventType) {
    case 'email.sent':
      return 'provider_accepted';
    case 'email.delivery_delayed':
      return 'delayed';
    case 'email.delivered':
      return 'delivered';
    case 'email.bounced':
    case 'email.complained':
      return 'bounced';
    case 'email.failed':
      return 'failed';
    default:
      return null;
  }
}

export function resolveMonotonicEmailStatus(
  current: EmailDeliveryStatus,
  incomingEventType: string
): { nextStatus: EmailDeliveryStatus; upgraded: boolean } {
  const mapped = mapWebhookEventToStatus(incomingEventType);
  if (!mapped) {
    return { nextStatus: current, upgraded: false };
  }
  const curRank = STATUS_RANK[current] ?? 0;
  const nextRank = STATUS_RANK[mapped] ?? 0;
  if (nextRank > curRank) {
    return { nextStatus: mapped, upgraded: true };
  }
  return { nextStatus: current, upgraded: false };
}
