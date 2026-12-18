// Mobile client interface for Phase 3A server-side email caregiver invitations.
// Contains ZERO email provider API keys, SMTP secrets, or invitation token storage
// beyond short-lived pending deep-link tokens awaiting user authentication.

import * as SecureStore from 'expo-secure-store';
import { supabase } from './supabaseClient';
import { DeviceCaregiverInvitationSummary } from '../types';
import { logger } from '../utils/logger';

const PENDING_INVITE_TOKEN_KEY = 'wsg_pending_caregiver_invite_token';
let pendingMemoryToken: string | null = null;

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
    retryAfterSeconds?: number;
    error?: string;
  }> {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        return { success: false, error: 'You must be signed in to invite caregivers.' };
      }

      const { data, error } = await supabase.functions.invoke('create-caregiver-invitation', {
        body: {
          deviceId: params.deviceId,
          email: params.email.trim().toLowerCase(),
          displayName: params.displayName?.trim(),
          relationship: params.relationship?.trim() || 'Family / Caregiver',
          role: params.role || 'responder',
        },
      });

      if (error) {
        const parsed = await extractEdgeError(error, 'Failed to create caregiver invitation.');
        return {
          success: false,
          retryAfterSeconds: parsed.retryAfterSeconds,
          error: parsed.message,
        };
      }

      return {
        success: Boolean(data?.success),
        invitationId: data?.invitationId,
        emailDeliveryStatus: data?.emailDeliveryStatus,
        cooldownUntil: data?.cooldownUntil,
      };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Network error inviting caregiver.' };
    }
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
};
