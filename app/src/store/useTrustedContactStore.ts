import { create } from 'zustand';
import { DeviceCaregiverInvitationSummary, ReceivedCaregiverInvitation, TrustedContact } from '../types';
import { supabase } from '../services/supabaseClient';
import { CaregiverInvitationService } from '../services/CaregiverInvitationService';
import { storage } from '../utils/storage';

interface TrustedContactStoreState {
  trustedContacts: TrustedContact[];
  deviceInvitations: DeviceCaregiverInvitationSummary[];
  receivedInvitations: ReceivedCaregiverInvitation[];
  familyMembers: import('../types').DeviceCaregiverMember[];
  isLoading: boolean;
  error: string | null;

  loadContactsForDevice: (deviceId: string) => Promise<void>;
  loadDeviceInvitations: (deviceId: string) => Promise<void>;
  loadReceivedInvitations: () => Promise<void>;
  loadFamilyMembers: (deviceId: string) => Promise<void>;
  sendCaregiverTestAlert: (deviceId: string, caregiverUserId?: string) => Promise<{ success: boolean; dispatchedCount?: number; message?: string; error?: string }>;
  removeCaregiverMember: (deviceId: string, caregiverUserId: string) => Promise<{ success: boolean; error?: string }>;
  leaveSharedDevice: (deviceId: string) => Promise<{ success: boolean; error?: string }>;
  acceptReceivedInvitation: (invitationId: string) => Promise<{ success: boolean; deviceId?: string; deviceName?: string; error?: string }>;
  declineReceivedInvitation: (invitationId: string) => Promise<{ success: boolean; error?: string }>;
  resetStore: () => void;
  inviteContact: (
    deviceId: string,
    email: string,
    name?: string,
    options?: { relationship?: string; role?: 'viewer' | 'responder' }
  ) => Promise<{ success: boolean; error?: string; emailDeliveryStatus?: string; inviteUrl?: string; simulated?: boolean }>;
  resendEmailInvitation: (deviceId: string, invitationId: string) => Promise<{ success: boolean; error?: string; retryAfterSeconds?: number; emailDeliveryStatus?: string }>;
  revokeEmailInvitation: (deviceId: string, invitationId: string) => Promise<{ success: boolean; error?: string }>;
  removeContact: (contactId: string) => Promise<{ success: boolean; error?: string }>;
  acceptInvite: (contactId: string) => Promise<{ success: boolean; error?: string }>;
}

const STORAGE_KEY_PREFIX = 'wsg_trusted_contacts_';

export const useTrustedContactStore = create<TrustedContactStoreState>((set, get) => ({
  trustedContacts: [],
  deviceInvitations: [],
  receivedInvitations: [],
  familyMembers: [],
  isLoading: false,
  error: null,

  loadDeviceInvitations: async (deviceId: string) => {
    if (!deviceId) return;
    const { data, error } = await CaregiverInvitationService.getOwnerDeviceInvitations(deviceId);
    if (!error) {
      set({ deviceInvitations: data });
    } else {
      set({ error });
    }
  },

  loadReceivedInvitations: async () => {
    set({ isLoading: true, error: null });
    const { data, error } = await CaregiverInvitationService.getMyReceivedInvitations();
    set({
      receivedInvitations: data,
      isLoading: false,
      error: error || null,
    });
  },

  loadContactsForDevice: async (deviceId: string) => {
    if (!deviceId) return;
    set({ isLoading: true, error: null });

    try {
      // 1. Fetch from Supabase
      const { data, error } = await supabase
        .from('trusted_contacts')
        .select('*')
        .eq('device_id', deviceId)
        .order('created_at', { ascending: false });

      if (!error && data) {
        const mapped: TrustedContact[] = data.map((row: any) => ({
          id: String(row.id),
          deviceId: row.device_id,
          ownerUserId: row.owner_user_id,
          contactUserId: row.contact_user_id,
          contactEmail: row.contact_email,
          contactName: row.contact_name,
          status: row.status,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }));

        set({ trustedContacts: mapped, isLoading: false });
        await storage.setJSON(STORAGE_KEY_PREFIX + deviceId, mapped);
        return;
      }

      // Fallback to local storage cache if offline or table not yet configured
      const cached = await storage.getJSON<TrustedContact[]>(STORAGE_KEY_PREFIX + deviceId, []);
      set({ trustedContacts: cached, isLoading: false });
    } catch (err: any) {
      console.warn('[TrustedContacts] Error loading contacts:', err);
      const cached = await storage.getJSON<TrustedContact[]>(STORAGE_KEY_PREFIX + deviceId, []);
      set({ trustedContacts: cached, isLoading: false, error: err.message });
    }
  },

  inviteContact: async (
    deviceId: string,
    email: string,
    name?: string,
    options?: { relationship?: string; role?: 'viewer' | 'responder' }
  ) => {
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      return { success: false, error: 'Please enter a valid email address.' };
    }

    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user?.id) {
        return { success: false, error: 'Authentication required to invite trusted contacts.' };
      }

      // Authoritative server-side invitation via Edge Function (never fake offline fallback)
      if (typeof (supabase as any).functions?.invoke !== 'function') {
        return { success: false, error: 'Server invitation service is unavailable offline.' };
      }
      const emailRes = await CaregiverInvitationService.sendDeviceInvitation({
        deviceId,
        email: cleanEmail,
        displayName: name?.trim(),
        relationship: options?.relationship?.trim() || 'Family / Caregiver',
        role: options?.role || 'responder',
      });
      if (!emailRes.success) {
        return { success: false, error: emailRes.error || 'Could not queue caregiver invitation email.' };
      }
      // Refresh list in background without blocking invitation success UX
      get().loadDeviceInvitations(deviceId).catch(() => {});
      return {
        success: true,
        emailDeliveryStatus: emailRes.emailDeliveryStatus,
        inviteUrl: emailRes.inviteUrl,
        simulated: emailRes.emailDeliveryStatus === 'queued',
      };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Failed to send invite.' };
    }
  },

  resendEmailInvitation: async (deviceId: string, invitationId: string) => {
    const res = await CaregiverInvitationService.resendDeviceInvitation(invitationId);
    if (res.success) {
      await get().loadDeviceInvitations(deviceId);
    }
    return res;
  },

  revokeEmailInvitation: async (deviceId: string, invitationId: string) => {
    const res = await CaregiverInvitationService.revokeDeviceInvitation({ deviceId, invitationId });
    if (res.success) {
      await get().loadDeviceInvitations(deviceId);
      await get().loadContactsForDevice(deviceId);
    }
    return res;
  },

  removeContact: async (contactId: string) => {
    try {
      const target = get().trustedContacts.find((c) => c.id === contactId);
      const deviceId = target?.deviceId;

      const { error } = await supabase.from('trusted_contacts').delete().eq('id', contactId);
      if (error) {
        return { success: false, error: error.message || 'Failed to remove trusted contact.' };
      }

      const filtered = get().trustedContacts.filter((c) => c.id !== contactId);
      set({ trustedContacts: filtered });
      if (deviceId) {
        await storage.setJSON(STORAGE_KEY_PREFIX + deviceId, filtered);
      }

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to remove contact' };
    }
  },

  acceptInvite: async (contactId: string) => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user?.id) {
        return { success: false, error: 'Authentication required to accept invitation.' };
      }

      const { error } = await supabase
        .from('trusted_contacts')
        .update({
          status: 'accepted',
          contact_user_id: user.id,
          updated_at: new Date().toISOString(),
        })
        .eq('id', contactId)
        .eq('status', 'pending');

      if (error) {
        return { success: false, error: error.message || 'Failed to accept invitation.' };
      }

      const updated = get().trustedContacts.map((c) =>
        c.id === contactId ? { ...c, status: 'accepted' as const, contactUserId: user.id } : c
      );
      set({ trustedContacts: updated });

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to accept invite' };
    }
  },

  loadFamilyMembers: async (deviceId: string) => {
    try {
      const res = await CaregiverInvitationService.getDeviceFamilyOverview(deviceId);
      if (!res.error) {
        set({ familyMembers: res.members });
      }
    } catch {}
  },

  sendCaregiverTestAlert: async (deviceId: string, caregiverUserId?: string) => {
    const res = await CaregiverInvitationService.sendCaregiverTestAlert({ deviceId, caregiverUserId });
    return res;
  },

  removeCaregiverMember: async (deviceId: string, caregiverUserId: string) => {
    const res = await CaregiverInvitationService.revokeDeviceInvitation({ deviceId, caregiverUserId });
    if (res.success) {
      await get().loadFamilyMembers(deviceId);
      await get().loadDeviceInvitations(deviceId);
      await get().loadContactsForDevice(deviceId);
    }
    return res;
  },

  leaveSharedDevice: async (deviceId: string) => {
    const res = await CaregiverInvitationService.leaveCaregiverRelationship(deviceId);
    if (res.success) {
      const { useDeviceStore } = await import('./useDeviceStore');
      await useDeviceStore.getState().loadSharedDevices();
    }
    return res;
  },

  acceptReceivedInvitation: async (invitationId: string) => {
    const res = await CaregiverInvitationService.acceptInvitationById(invitationId);
    if (res.success) {
      set({
        receivedInvitations: get().receivedInvitations.filter((inv) => inv.invitationId !== invitationId),
      });
      const { useDeviceStore } = await import('./useDeviceStore');
      await useDeviceStore.getState().loadSharedDevices();
    }
    return res;
  },

  declineReceivedInvitation: async (invitationId: string) => {
    const res = await CaregiverInvitationService.declineInvitation(invitationId);
    if (res.success) {
      set({
        receivedInvitations: get().receivedInvitations.filter((inv) => inv.invitationId !== invitationId),
      });
    }
    return res;
  },

  resetStore: () => {
    set({
      trustedContacts: [],
      deviceInvitations: [],
      receivedInvitations: [],
      familyMembers: [],
      isLoading: false,
      error: null,
    });
  },
}));
