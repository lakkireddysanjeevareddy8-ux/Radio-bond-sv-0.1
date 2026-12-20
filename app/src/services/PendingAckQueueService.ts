import { NativeModules, Platform } from 'react-native';
import { storage } from '../utils/storage';
import { logger } from '../utils/logger';
import { computeBackoffDelayMs } from './PendingEmergencyQueueService';

export type AckSyncStatus =
  | 'SYNCED'
  | 'PENDING_SYNC'
  | 'AUTH_EXPIRED'
  | 'UNAUTHORIZED_FORBIDDEN';

export interface QueuedEmergencyAck {
  eventId: string;
  deviceId: string;
  action: 'acknowledged' | 'responding';
  actorName: string;
  userId: string;
  queuedAtMs: number;
  attempts: number;
  nextRetryAtMs?: number;
  syncStatus: AckSyncStatus;
  lastError?: string | null;
}

export interface AckSyncResult {
  syncStatus: AckSyncStatus;
  message: string;
  syncedAt?: string;
}

const STORAGE_KEY_PREFIX = 'wsg_pending_acks_';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class PendingAckQueueServiceClass {
  private listeners: Set<(items: QueuedEmergencyAck[]) => void> = new Set();
  private isFlushing = false;
  private lastKnownUserId: string | null = null;

  public subscribe(cb: (items: QueuedEmergencyAck[]) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private notifyListeners(items: QueuedEmergencyAck[]): void {
    this.listeners.forEach((cb) => {
      try {
        cb(items);
      } catch {}
    });
  }

  private storageKey(userId: string): string {
    return `${STORAGE_KEY_PREFIX}${userId}`;
  }

  public async getQueue(userId?: string | null): Promise<QueuedEmergencyAck[]> {
    const uid = userId || this.getCurrentUserId();
    let localItems: QueuedEmergencyAck[] = [];
    if (uid) {
      try {
        const stored = await storage.getJSON<QueuedEmergencyAck[]>(this.storageKey(uid), []);
        if (Array.isArray(stored)) {
          localItems = stored.filter((item) => item && item.userId === uid);
        }
      } catch {}
    }

    // Merge any items captured natively while RN JS was backgrounded/killed
    if (Platform.OS === 'android') {
      try {
        const wsgFg = NativeModules?.WSGForegroundService;
        if (wsgFg && typeof wsgFg.getPendingAcknowledgements === 'function') {
          const nativeList = await wsgFg.getPendingAcknowledgements();
          if (Array.isArray(nativeList)) {
            const seen = new Set(localItems.map((i) => `${i.userId}:${i.eventId}`));
            for (const n of nativeList) {
              if (!n?.eventId) continue;
              if (uid && n.userId && n.userId !== uid) continue;
              const key = `${n.userId || uid || 'unknown'}:${n.eventId}`;
              if (!seen.has(key)) {
                seen.add(key);
                localItems.push({
                  eventId: String(n.eventId),
                  deviceId: String(n.deviceId || 'WSG-01'),
                  action: n.action === 'acknowledged' ? 'acknowledged' : 'responding',
                  actorName: String(n.actorName || 'Responder'),
                  userId: String(n.userId || uid || ''),
                  queuedAtMs: Number(n.queuedAtMs || Date.now()),
                  attempts: Number(n.attempts || 1),
                  syncStatus: (n.syncStatus as AckSyncStatus) || 'PENDING_SYNC',
                  lastError: n.lastError || null,
                });
              }
            }
          }
        }
      } catch {}
    }

    return localItems;
  }

  private getCurrentUserId(): string | null {
    try {
      const { useAppStore } = require('../store/useAppStore');
      const storeUid = useAppStore.getState()?.user?.id || null;
      if (storeUid) {
        this.lastKnownUserId = storeUid;
        return storeUid;
      }
      return this.lastKnownUserId;
    } catch {
      return this.lastKnownUserId;
    }
  }

  private getActorName(): string {
    try {
      const { useAppStore } = require('../store/useAppStore');
      const user = useAppStore.getState()?.user;
      return (
        user?.user_metadata?.full_name ||
        user?.user_metadata?.name ||
        user?.email?.split('@')[0] ||
        'Family Responder'
      );
    } catch {
      return 'Family Responder';
    }
  }

  private async saveQueue(userId: string, items: QueuedEmergencyAck[]): Promise<void> {
    const owned = items.filter((i) => i.userId === userId);
    const unsynced = owned.filter((i) => i.syncStatus !== 'SYNCED');
    const synced = owned.filter((i) => i.syncStatus === 'SYNCED');
    // Prioritize preserving unsynced acknowledgements over completed history
    const clean =
      unsynced.length >= 50
        ? unsynced.slice(-50)
        : [...synced.slice(-(50 - unsynced.length)), ...unsynced];
    await storage.setJSON(this.storageKey(userId), clean);
    this.notifyListeners(clean);
  }

  /**
   * Authenticates current session & caregiver authority, calls `acknowledge_emergency_synchronized`,
   * and persists locally as PENDING_SYNC on transient offline failures. Never uses service_role credentials.
   */
  public async submitOrQueueAck(
    eventId: string,
    deviceId: string = 'WSG-01',
    action: 'acknowledged' | 'responding' = 'responding'
  ): Promise<AckSyncResult> {
    const { supabase } = require('./supabaseClient');
    const cleanEventId = String(eventId || '').trim();
    if (!cleanEventId) {
      return { syncStatus: 'UNAUTHORIZED_FORBIDDEN', message: 'Missing emergency event ID' };
    }

    let userId = this.getCurrentUserId();
    let actorName = this.getActorName();

    try {
      const { data: userRes, error: authErr } = await supabase.auth.getUser();
      if (authErr || !userRes?.user?.id) {
        return {
          syncStatus: 'AUTH_EXPIRED',
          message: 'Active authenticated session required to acknowledge emergency alerts.',
        };
      }
      userId = userRes.user.id;
      this.lastKnownUserId = userId;
      actorName =
        userRes.user.user_metadata?.full_name ||
        userRes.user.user_metadata?.name ||
        userRes.user.email?.split('@')[0] ||
        actorName;
    } catch {
      if (!userId) {
        return {
          syncStatus: 'AUTH_EXPIRED',
          message: 'Session unavailable. Sign in again to synchronize acknowledgement.',
        };
      }
    }

    const res = await this.dispatchAckRpc(supabase, cleanEventId, deviceId, action, actorName, userId!);

    if (res.syncStatus === 'SYNCED' || res.syncStatus === 'UNAUTHORIZED_FORBIDDEN') {
      const existing = await this.getQueue(userId);
      const filtered = existing.filter((i) => i.eventId !== cleanEventId);
      if (userId) await this.saveQueue(userId, filtered);
      return res;
    }

    // Persist offline / transient failure or auth-expired state distinctly from server confirmation
    if (userId) {
      const existing = await this.getQueue(userId);
      const prev = existing.find((i) => i.eventId === cleanEventId);
      const attempts = (prev?.attempts || 0) + 1;
      const nextEntry: QueuedEmergencyAck = {
        eventId: cleanEventId,
        deviceId,
        action,
        actorName,
        userId,
        queuedAtMs: prev?.queuedAtMs || Date.now(),
        attempts,
        nextRetryAtMs: Date.now() + computeBackoffDelayMs(attempts),
        syncStatus: res.syncStatus,
        lastError: res.message,
      };
      const updated = existing.filter((i) => i.eventId !== cleanEventId);
      updated.push(nextEntry);
      await this.saveQueue(userId, updated);
    }

    return res;
  }

  public async flushPending(
    targetUserId?: string | null,
    options: { respectBackoff?: boolean } = {}
  ): Promise<{
    syncedCount: number;
    remainingCount: number;
    rejectedCount: number;
  }> {
    if (this.isFlushing) {
      const q = await this.getQueue(targetUserId);
      return { syncedCount: 0, remainingCount: q.length, rejectedCount: 0 };
    }
    this.isFlushing = true;

    try {
      const { supabase } = require('./supabaseClient');
      let uid = targetUserId || this.getCurrentUserId();
      try {
        const { data: userRes, error: authErr } = await supabase.auth.getUser();
        if (authErr || !userRes?.user?.id) {
          const q = await this.getQueue(uid);
          return { syncedCount: 0, remainingCount: q.length, rejectedCount: 0 };
        }
        uid = userRes.user.id;
      } catch {
        if (!uid) return { syncedCount: 0, remainingCount: 0, rejectedCount: 0 };
      }

      if (Platform.OS === 'android') {
        try {
          const wsgFg = NativeModules?.WSGForegroundService;
          if (wsgFg && typeof wsgFg.flushPendingAcknowledgements === 'function') {
            await wsgFg.flushPendingAcknowledgements();
          }
        } catch {}
      }

      const items = await this.getQueue(uid);
      if (items.length === 0) {
        return { syncedCount: 0, remainingCount: 0, rejectedCount: 0 };
      }

      let syncedCount = 0;
      let rejectedCount = 0;
      const remaining: QueuedEmergencyAck[] = [];
      const nowMs = Date.now();

      for (const item of items) {
        if (item.userId !== uid) continue;
        if (item.syncStatus === 'SYNCED' || item.syncStatus === 'UNAUTHORIZED_FORBIDDEN') continue;

        if (options.respectBackoff === true && item.syncStatus === 'PENDING_SYNC' && (item.nextRetryAtMs || 0) > nowMs) {
          remaining.push(item);
          continue;
        }

        const res = await this.dispatchAckRpc(
          supabase,
          item.eventId,
          item.deviceId,
          item.action,
          item.actorName,
          uid
        );

        if (res.syncStatus === 'SYNCED') {
          syncedCount += 1;
        } else if (res.syncStatus === 'UNAUTHORIZED_FORBIDDEN') {
          rejectedCount += 1;
          logger.warn('ACK_SYNC', `Purged unauthorized pending ack for event ${item.eventId}: ${res.message}`);
        } else {
          const nextAttempts = item.attempts + 1;
          remaining.push({
            ...item,
            attempts: nextAttempts,
            nextRetryAtMs: res.syncStatus === 'AUTH_EXPIRED' ? nowMs : nowMs + computeBackoffDelayMs(nextAttempts),
            syncStatus: res.syncStatus,
            lastError: res.message,
          });
        }
      }

      if (uid) {
        await this.saveQueue(uid, remaining);
      }

      return { syncedCount, remainingCount: remaining.length, rejectedCount };
    } finally {
      this.isFlushing = false;
    }
  }

  public async clearForUser(userId?: string | null): Promise<void> {
    const uid = userId || this.getCurrentUserId();
    if (!uid) return;
    try {
      await storage.removeItem(this.storageKey(uid));
      this.notifyListeners([]);
    } catch {}
  }

  private async dispatchAckRpc(
    supabase: any,
    eventId: string,
    deviceId: string,
    action: 'acknowledged' | 'responding',
    actorName: string,
    userId: string
  ): Promise<AckSyncResult> {
    try {
      let targetUuid = UUID_REGEX.test(eventId) ? eventId : null;
      if (!targetUuid) {
        const { data: evRow, error: lookupErr } = await supabase
          .from('emergency_events')
          .select('id')
          .eq('external_event_id', eventId)
          .eq('device_id', deviceId)
          .maybeSingle();

        if (lookupErr) {
          return this.classifyError(lookupErr);
        }
        targetUuid = evRow?.id && UUID_REGEX.test(evRow.id) ? evRow.id : null;
      }

      if (!targetUuid) {
        return {
          syncStatus: 'PENDING_SYNC',
          message: 'Incident UUID not yet replicated on backend; retained offline for automatic retry.',
        };
      }

      if (typeof supabase.rpc === 'function') {
        const { error: rpcErr } = await supabase.rpc('acknowledge_emergency_synchronized', {
          p_event_id: targetUuid,
          p_action: action,
          p_actor_name: actorName,
        });
        if (!rpcErr) {
          return {
            syncStatus: 'SYNCED',
            message: 'Acknowledgement synchronized with backend',
            syncedAt: new Date().toISOString(),
          };
        }
        return this.classifyError(rpcErr);
      }

      const { error: updErr } = await supabase
        .from('emergency_events')
        .update({
          status: 'acknowledged',
          acknowledged_at: new Date().toISOString(),
          acknowledged_by: userId,
          updated_at: new Date().toISOString(),
        })
        .eq('id', targetUuid);

      if (!updErr) {
        return {
          syncStatus: 'SYNCED',
          message: 'Acknowledgement synchronized with backend',
          syncedAt: new Date().toISOString(),
        };
      }
      return this.classifyError(updErr);
    } catch (err: any) {
      const msg = String(err?.message || 'Network unavailable');
      if (/401|jwt|expired|unauthorized/i.test(msg)) {
        return { syncStatus: 'AUTH_EXPIRED', message: msg };
      }
      return { syncStatus: 'PENDING_SYNC', message: msg };
    }
  }

  private classifyError(err: any): AckSyncResult {
    const code = String(err?.code || '');
    const msg = String(err?.message || 'Backend error');
    const status = Number(err?.status || 0);

    if (status === 401 || /jwt expired|invalid token|unauthorized: authentication required/i.test(msg)) {
      return { syncStatus: 'AUTH_EXPIRED', message: msg };
    }
    if (
      status === 403 ||
      code === '42501' ||
      /forbidden|row-level security|not authorized|only device owners or responder/i.test(msg)
    ) {
      return { syncStatus: 'UNAUTHORIZED_FORBIDDEN', message: msg };
    }
    return { syncStatus: 'PENDING_SYNC', message: msg };
  }
}

export const PendingAckQueueService = new PendingAckQueueServiceClass();
