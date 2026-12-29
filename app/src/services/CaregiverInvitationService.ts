// Mobile client interface for Phase 3A server-side email caregiver invitations.
// Contains ZERO email provider API keys, SMTP secrets, or invitation token storage
// beyond short-lived pending deep-link tokens awaiting user authentication.

import * as SecureStore from 'expo-secure-store';
import { supabase } from './supabaseClient';
import { DeviceCaregiverInvitationSummary } from '../types';
import { logger } from '../utils/logger';

const PENDING_INVITE_TOKEN_KEY = 'wsg_pending_caregiver_invite_token';
const INVITE_REQUEST_TIMEOUT_MS = 15_000;
let pendingMemoryToken: string | null = null;
const inFlightCreateInvites = new Map<string, Promise<any>>();

async function invokeWithTimeout(
  fnName: string,
  body: Record<string, unknown>,
  timeoutMs: number = INVITE_REQUEST_TIMEOUT_MS
): Promise<{ data: any; error: any; timedOut: boolean; durationMs: number }> {
  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const invokePromise = supabase.functions.invoke(fnName, { body });
    const timeoutPromise = new Promise<{ data: null; error: { message: string }; timedOut: true }>((resolve) => {
      timer = setTimeout(() => {
        resolve({
          data: null,
          error: { message: `${fnName} timed out after ${timeoutMs}ms` },
          timedOut: true,
        });
      }, timeoutMs);
    });

    const result: any = await Promise.race([
      invokePromise.then((res: any) => ({
        data: res?.data ?? null,
        error: res?.error ?? null,
        timedOut: false,
      })),
      timeoutPromise,
    ]);

    return {
      data: result.data,
      error: result.error,
      timedOut: Boolean(result.timedOut),
      durationMs: Date.now() - startedAt,
    };
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

async function extractEdgeError(error: any, fallbackMessage: string): Promise<{ code?: string; message: string; retryAfterSeconds?: number }> {
  try {
    const ctx = error?.context;
    if (ctx && typeof ctx.json === 'function') {
      const payload = await ctx.json();
      return {
        code: payload?.error,
        message: payload?.message || payload?.error || fallbackMessage,
        retryAfterSeconds: payload?.retryAfterSeconds,
      };
    }
  } catch {}
  return { message: error?.message || fallbackMessage };
}

export function extractInviteTokenFromUrl(url: string): string | null {
  if (!url || typeof url !== 'string') return null;
  try {
    const trimmed = url.trim();
    const isCustomScheme = trimmed.toLowerCase().startsWith('wsg01://invite');
    const isHttpsAppLink = /^https:\/\/[^/?#]+\/invite(?:[/?#]|$)/i.test(trimmed);
    if (!isCustomScheme && !isHttpsAppLink) {
      return null;
    }

    const queryStart = trimmed.indexOf('?');
    if (queryStart === -1) return null;
    const query = trimmed.slice(queryStart + 1).split('#')[0];
    for (const pair of query.split('&')) {
      const [rawKey, rawVal] = pair.split('=');
      if (rawKey === 'token' && rawVal) {
        const clean = decodeURIComponent(rawVal).trim();
        return clean.length >= 16 && /^[A-Za-z0-9_-]{16,128}$/.test(clean) ? clean : null;
      }
    }
  } catch {}
  return null;
}

export const CaregiverInvitationService = {
  async sendDeviceInvitation(params: {
    deviceId: string;
    email: string;
    displayName?: string;
    relationship?: string;
    role?: 'viewer' | 'responder';
  }): Promise<{
    success: boolean;
    invitationId?: string;
    emailDeliveryStatus?: string;
    cooldownUntil?: string;
    inviteUrl?: string;
    retryAfterSeconds?: number;
    reconciled?: boolean;
    error?: string;
  }> {
    const cleanDeviceId = String(params.deviceId || '').trim();
    const cleanEmail = String(params.email || '').trim().toLowerCase();
    const dedupeKey = `${cleanDeviceId}::${cleanEmail}`;

    const existingInFlight = inFlightCreateInvites.get(dedupeKey);
    if (existingInFlight) {
      logger.info('INVITE', 'Deduplicated concurrent create-caregiver-invitation request', {
        deviceId: cleanDeviceId,
      });
      return existingInFlight;
    }

    const task = (async () => {
      const startedAtMs = Date.now();
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) {
          return { success: false, error: 'You must be signed in to invite caregivers.' };
        }

        const { data, error, timedOut, durationMs } = await invokeWithTimeout('create-caregiver-invitation', {
          deviceId: cleanDeviceId,
          email: cleanEmail,
          displayName: params.displayName?.trim(),
          relationship: params.relationship?.trim() || 'Family / Caregiver',
          role: params.role || 'responder',
        });

        logger.info('INVITE', 'create-caregiver-invitation completed', {
          deviceId: cleanDeviceId,
          durationMs,
          timedOut,
          hasError: Boolean(error),
          hasSuccess: Boolean(data?.success),
        });

        if (error) {
          const parsed = await extractEdgeError(error, 'Failed to create caregiver invitation.');
          const isUncertainOutcome =
            timedOut || /network|fetch|timeout|aborted|502|503|504/i.test(String(parsed.message || ''));

          if (isUncertainOutcome) {
            const existing = await this.getOwnerDeviceInvitations(cleanDeviceId);
            const matched = existing.data.find(
              (inv) =>
                inv.inviteeEmail.toLowerCase() === cleanEmail &&
                inv.invitationStatus === 'pending' &&
                Date.parse(inv.createdAt) >= startedAtMs - 10_000
            );
            if (matched) {
              logger.info('INVITE', 'Reconciled uncertain invitation response from server state', {
                deviceId: cleanDeviceId,
                invitationId: matched.invitationId,
                durationMs: Date.now() - startedAtMs,
              });
              return {
                success: true,
                invitationId: matched.invitationId,
                emailDeliveryStatus: matched.emailDeliveryStatus,
                cooldownUntil: matched.cooldownUntil || undefined,
                reconciled: true,
              };
            }
          }

          return {
            success: false,
            retryAfterSeconds: parsed.retryAfterSeconds,
            error: timedOut
              ? 'Invitation request timed out after 15 seconds. Please check your connection and try again.'
              : parsed.message,
          };
        }

        return {
          success: Boolean(data?.success),
          invitationId: data?.invitationId,
          emailDeliveryStatus: data?.emailDeliveryStatus,
          cooldownUntil: data?.cooldownUntil,
          inviteUrl: data?.inviteUrl,
        };
      } catch (err: any) {
        logger.warn('INVITE', 'create-caregiver-invitation exception', {
          deviceId: cleanDeviceId,
          durationMs: Date.now() - startedAtMs,
          message: err?.message || 'error',
        });
        return { success: false, error: err?.message || 'Network error inviting caregiver.' };
      } finally {
        inFlightCreateInvites.delete(dedupeKey);
      }
    })();

    inFlightCreateInvites.set(dedupeKey, task);
    return task;
  },

  async resendDeviceInvitation(invitationId: string): Promise<{
    success: boolean;
    cooldownUntil?: string;
    retryAfterSeconds?: number;
    emailDeliveryStatus?: string;
    error?: string;
  }> {
    try {
      const { data, error } = await supabase.functions.invoke('resend-caregiver-invitation', {
        body: { invitationId },
      });

      if (error) {
        const parsed = await extractEdgeError(error, 'Failed to resend invitation email.');
        return {
          success: false,
          retryAfterSeconds: parsed.retryAfterSeconds,
          error: parsed.message,
        };
      }

      return {
        success: Boolean(data?.success),
        cooldownUntil: data?.cooldownUntil,
        emailDeliveryStatus: data?.emailDeliveryStatus,
      };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Network error resending invitation.' };
    }
  },

  async revokeDeviceInvitation(params: {
    invitationId?: string;
    deviceId?: string;
    caregiverUserId?: string;
  }): Promise<{ success: boolean; error?: string }> {
    try {
      const { data, error } = await supabase.functions.invoke('revoke-caregiver-access', {
        body: params,
      });

      if (error) {
        const parsed = await extractEdgeError(error, 'Failed to revoke access.');
        return { success: false, error: parsed.message };
      }

      return { success: Boolean(data?.success) };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Network error revoking caregiver access.' };
    }
  },

  async acceptInvitationByToken(rawToken: string): Promise<{
    success: boolean;
    deviceId?: string;
    deviceName?: string;
    code?: string;
    error?: string;
  }> {
    const clean = String(rawToken || '').trim();
    if (!clean) {
      return { success: false, error: 'Invitation token is required.' };
    }

    try {
      const { data, error } = await supabase.functions.invoke('accept-caregiver-invitation', {
        body: { token: clean },
      });

      if (error) {
        const parsed = await extractEdgeError(error, 'Could not accept caregiver invitation.');
        if (['INVITATION_ALREADY_CONSUMED', 'INVITATION_EXPIRED', 'INVITATION_REVOKED'].includes(parsed.code || '')) {
          await this.clearPendingInviteToken();
        }
        return { success: false, code: parsed.code, error: parsed.message };
      }

      await this.clearPendingInviteToken();
      return {
        success: Boolean(data?.success),
        deviceId: data?.deviceId,
        deviceName: data?.deviceName,
      };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Network error accepting invitation.' };
    }
  },

  async acceptInvitationById(invitationId: string): Promise<{
    success: boolean;
    deviceId?: string;
    deviceName?: string;
    code?: string;
    error?: string;
  }> {
    const cleanId = String(invitationId || '').trim();
    if (!cleanId) {
      return { success: false, error: 'Invitation ID is required.' };
    }

    try {
      const { data, error } = await supabase.functions.invoke('accept-caregiver-invitation', {
        body: { invitationId: cleanId },
      });

      if (error) {
        const parsed = await extractEdgeError(error, 'Could not accept caregiver invitation.');
        return { success: false, code: parsed.code, error: parsed.message };
      }

      return {
        success: Boolean(data?.success),
        deviceId: data?.deviceId,
        deviceName: data?.deviceName,
      };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Network error accepting invitation.' };
    }
  },

  async getMyReceivedInvitations(): Promise<{
    data: import('../types').ReceivedCaregiverInvitation[];
    error?: string;
  }> {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        return { data: [], error: 'Authentication required to check received invitations.' };
      }
      if (typeof (supabase as any).rpc !== 'function') {
        return { data: [], error: 'Supabase client is not initialized.' };
      }

      const { data, error } = await (supabase as any).rpc('get_my_received_invitations');
      if (error) {
        return { data: [], error: error.message || 'Unable to load received invitations.' };
      }

      const mapped: import('../types').ReceivedCaregiverInvitation[] = (Array.isArray(data) ? data : []).map((row: any) => ({
        invitationId: String(row.invitation_id),
        deviceId: String(row.device_id),
        deviceName: String(row.device_name || row.device_id),
        room: String(row.room || 'Washroom'),
        ownerUserId: String(row.owner_user_id),
        ownerEmail: String(row.owner_email || ''),
        ownerName: String(row.owner_name || 'Device Owner'),
        role: row.role === 'viewer' ? 'viewer' : 'responder',
        relationship: String(row.relationship || 'Family / Caregiver'),
        canViewTelemetry: row.can_view_telemetry !== false,
        canAcknowledge: row.can_acknowledge !== false,
        expiresAt: String(row.expires_at),
        createdAt: String(row.created_at),
      }));

      return { data: mapped };
    } catch (err: any) {
      return { data: [], error: err?.message || 'Network error loading received invitations.' };
    }
  },

  async declineInvitation(invitationId: string): Promise<{ success: boolean; error?: string }> {
    try {
      const cleanId = String(invitationId || '').trim();
      if (!cleanId) return { success: false, error: 'Invitation ID is required.' };
      const { data, error } = await (supabase as any).rpc('decline_caregiver_invitation_atomic', {
        p_invitation_id: cleanId,
      });
      if (error) {
        return { success: false, error: error.message || 'Failed to decline invitation.' };
      }
      return { success: Boolean(data?.success) };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Network error declining invitation.' };
    }
  },

  async leaveCaregiverRelationship(deviceId: string): Promise<{ success: boolean; error?: string }> {
    try {
      const cleanId = String(deviceId || '').trim();
      if (!cleanId) return { success: false, error: 'Device ID is required.' };
      const { data, error } = await (supabase as any).rpc('leave_caregiver_relationship_atomic', {
        p_device_id: cleanId,
      });
      if (error) {
        return { success: false, error: error.message || 'Failed to leave shared device.' };
      }
      return { success: Boolean(data?.success) };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Network error leaving shared device.' };
    }
  },

  async getOwnerDeviceInvitations(deviceId: string): Promise<{
    data: DeviceCaregiverInvitationSummary[];
    error?: string;
  }> {
    try {
      if (!deviceId) return { data: [] };
      const { data, error } = await supabase.rpc('get_owner_device_invitations', {
        p_device_id: deviceId,
      });

      if (error) {
        return { data: [], error: error.message };
      }

      const mapped: DeviceCaregiverInvitationSummary[] = (Array.isArray(data) ? data : []).map((row: any) => ({
        invitationId: String(row.invitation_id),
        deviceId: String(row.device_id),
        inviteeEmail: String(row.invitee_email),
        displayName: row.display_name || null,
        relationship: row.relationship || 'Family / Caregiver',
        role: row.role === 'viewer' ? 'viewer' : 'responder',
        invitationStatus: row.invitation_status,
        expiresAt: row.expires_at,
        createdAt: row.created_at,
        lastSentAt: row.last_sent_at || null,
        cooldownUntil: row.cooldown_until || null,
        resendCount: Number(row.resend_count || 0),
        emailDeliveryStatus: row.email_delivery_status || 'not_queued',
        emailDeliveryUpdatedAt: row.email_delivery_updated_at || null,
        emailErrorSummary: row.email_error_summary || null,
      }));

      return { data: mapped };
    } catch (err: any) {
      return { data: [], error: err?.message || 'Could not load invitation delivery statuses.' };
    }
  },

  async storePendingInviteToken(token: string): Promise<void> {
    const clean = String(token || '').trim();
    if (!clean) return;
    pendingMemoryToken = clean;
    try {
      const avail = await SecureStore.isAvailableAsync().catch(() => false);
      if (avail) {
        await SecureStore.setItemAsync(PENDING_INVITE_TOKEN_KEY, clean);
      }
      logger.info('INVITE', 'Stored pending invitation token cleanly until user signs in');
    } catch {}
  },

  async getPendingInviteToken(): Promise<string | null> {
    if (pendingMemoryToken) return pendingMemoryToken;
    try {
      const avail = await SecureStore.isAvailableAsync().catch(() => false);
      if (avail) {
        const stored = await SecureStore.getItemAsync(PENDING_INVITE_TOKEN_KEY);
        if (stored && stored.trim()) return stored.trim();
      }
    } catch {}
    return null;
  },

  async clearPendingInviteToken(): Promise<void> {
    pendingMemoryToken = null;
    try {
      const avail = await SecureStore.isAvailableAsync().catch(() => false);
      if (avail) {
        await SecureStore.deleteItemAsync(PENDING_INVITE_TOKEN_KEY);
      }
    } catch {}
  },

  async consumePendingInviteAfterAuth(): Promise<{ accepted: boolean; deviceName?: string; error?: string }> {
    const token = await this.getPendingInviteToken();
    if (!token) return { accepted: false };
    const res = await this.acceptInvitationByToken(token);
    if (res.success) {
      return { accepted: true, deviceName: res.deviceName };
    }
    return { accepted: false, error: res.error };
  },

  async getDeviceFamilyOverview(deviceId: string): Promise<{
    members: import('../types').DeviceCaregiverMember[];
    error?: string;
  }> {
    try {
      const cleanDeviceId = deviceId.trim();
      if (!cleanDeviceId) {
        return { members: [], error: 'Missing device ID.' };
      }

      if (typeof (supabase as any).rpc === 'function') {
        const { data, error } = await (supabase as any).rpc('get_device_family_overview', {
          p_device_id: cleanDeviceId,
        });

        if (!error && Array.isArray(data)) {
          return {
            members: data.map((row: any) => ({
              caregiverId: String(row.caregiver_id || row.id || ''),
              deviceId: String(row.device_id || cleanDeviceId),
              caregiverUserId: String(row.caregiver_user_id || ''),
              caregiverEmail: String(row.caregiver_email || ''),
              displayName: row.display_name || null,
              relationship: String(row.relationship || 'Family / Caregiver'),
              role: row.role === 'viewer' ? 'viewer' : 'responder',
              canViewTelemetry: row.can_view_telemetry !== false,
              canAcknowledge: row.can_acknowledge !== false,
              status: row.status === 'revoked' ? 'revoked' : 'active',
              hasActivePushToken: Boolean(row.has_active_push_token),
              activePushDevicesCount: Number(row.active_push_devices_count || 0),
              pushPlatforms: Array.isArray(row.push_platforms) ? row.push_platforms : [],
              lastPushSeenAt: row.last_push_seen_at || null,
              createdAt: String(row.created_at || new Date().toISOString()),
            })),
          };
        }

        if (error && !/Unknown RPC|does not exist/i.test(String(error.message || ''))) {
          return { members: [], error: error.message || 'Unable to load family members.' };
        }
      }

      const { data: cgRows, error: cgErr } = await supabase
        .from('device_caregivers')
        .select('*')
        .eq('device_id', cleanDeviceId)
        .eq('status', 'active');

      if (cgErr) {
        return { members: [], error: cgErr.message || 'Unable to load family members.' };
      }

      return {
        members: (cgRows || []).map((row: any) => ({
          caregiverId: String(row.id || ''),
          deviceId: String(row.device_id || cleanDeviceId),
          caregiverUserId: String(row.caregiver_user_id || ''),
          caregiverEmail: String(row.caregiver_email || ''),
          displayName: row.display_name || null,
          relationship: String(row.relationship || 'Family / Caregiver'),
          role: row.role === 'viewer' ? 'viewer' : 'responder',
          canViewTelemetry: row.can_view_telemetry !== false,
          canAcknowledge: row.can_acknowledge !== false,
          status: row.status === 'revoked' ? 'revoked' : 'active',
          hasActivePushToken: false,
          activePushDevicesCount: 0,
          pushPlatforms: [],
          lastPushSeenAt: null,
          createdAt: String(row.created_at || new Date().toISOString()),
        })),
      };
    } catch (err: any) {
      return { members: [], error: err?.message || 'Unable to load family members.' };
    }
  },

  async sendCaregiverTestAlert(params: {
    deviceId: string;
    caregiverUserId?: string;
    note?: string;
  }): Promise<{
    success: boolean;
    dispatchedCount?: number;
    recipientCount?: number;
    eventId?: string;
    error?: string;
    message?: string;
  }> {
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData?.session?.access_token) {
        return { success: false, error: 'Authentication required to send a test alert.' };
      }

      if (!supabase.functions?.invoke) {
        return { success: false, error: 'Caregiver test alerts require a connected Supabase backend.' };
      }

      const { data, error } = await supabase.functions.invoke('send-caregiver-test-alert', {
        body: {
          deviceId: params.deviceId.trim(),
          caregiverUserId: params.caregiverUserId?.trim() || undefined,
          note: params.note?.trim() || undefined,
        },
      });

      if (error || !data?.success) {
        return {
          success: false,
          dispatchedCount: Number(data?.dispatchedCount || 0),
          error:
            data?.message ||
            data?.error ||
            error?.message ||
            'Failed to send caregiver test notification.',
        };
      }

      return {
        success: true,
        dispatchedCount: Number(data.dispatchedCount || 0),
        recipientCount: Number(data.recipientCount || 0),
        eventId: data.eventId ? String(data.eventId) : undefined,
        message: 'Test alert sent to authorized caregiver phones (real escalation disabled).',
      };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'Failed to dispatch caregiver test alert.',
      };
    }
  },
};
