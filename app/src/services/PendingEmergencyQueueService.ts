import { NativeModules, Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { EmergencyEvent } from '../types';
import { storage } from '../utils/storage';
import { logger } from '../utils/logger';

export type EmergencySyncStatus =
  | 'SYNCED'
  | 'PENDING_SYNC'
  | 'AUTH_EXPIRED'
  | 'UNAUTHORIZED_FORBIDDEN';

export type EmergencyRecoveryClassification =
  | 'ACTIVE_EMERGENCY'
  | 'HISTORICAL_OUTAGE_RECOVERY';

export interface QueuedOfflineEmergency {
  eventId: string;
  deviceId: string;
  deviceName: string;
  userId: string;
  trigger: string;
  source: string;
  severity: 'CRITICAL' | 'WARNING' | 'INFO';
  isTest: boolean;
  detectedAtMs: number;
  detectedAtIso: string;
  queuedAtMs: number;
  lastAttemptAtMs: number | null;
  nextRetryAtMs: number;
  syncedAtIso: string | null;
  serverEventUuid: string | null;
  classification: EmergencyRecoveryClassification;
  attempts: number;
  syncStatus: EmergencySyncStatus;
  lastError: string | null;
  sensitiveRefKey?: string | null;
}

export interface EmergencyQueueHealth {
  pendingCount: number;
  activePendingCount: number;
  historicalPendingCount: number;
  authExpiredCount: number;
  syncedRecentCount: number;
  storageExhausted: boolean;
  droppedHistoricalCount: number;
  lastFlushAtIso: string | null;
}

export interface EmergencyQueueSyncResult {
  eventId: string;
  syncStatus: EmergencySyncStatus;
  classification: EmergencyRecoveryClassification;
  serverEventUuid?: string | null;
  duplicate?: boolean;
  message: string;
}

interface SensitiveEmergencyPayload {
  deviceName: string;
  room?: string;
  locationLat?: number;
  locationLng?: number;
  metadata?: Record<string, any>;
}

const QUEUE_KEY_PREFIX = 'wsg_pending_emergencies_';
const WAL_KEY_PREFIX = 'wsg_pending_emergencies_wal_';
const SENSITIVE_KEY_PREFIX = 'wsg_emg_sec_';

export const EMERGENCY_OUTBOX_LIMITS = {
  MAX_QUEUE_ITEMS: 100,
  ACTIVE_EMERGENCY_RESERVE: 75,
  SYNCED_RETENTION_MS: 24 * 60 * 60 * 1000,
  HISTORICAL_OUTAGE_THRESHOLD_MS: 15 * 60 * 1000,
  BASE_BACKOFF_MS: 2000,
  MAX_BACKOFF_MS: 300000,
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Computes bounded exponential retry backoff with up to 20% negative jitter
 * to prevent synchronized thundering-herd retries across offline devices.
 */
export function computeBackoffDelayMs(
  attempts: number,
  baseMs: number = EMERGENCY_OUTBOX_LIMITS.BASE_BACKOFF_MS,
  maxMs: number = EMERGENCY_OUTBOX_LIMITS.MAX_BACKOFF_MS
): number {
  const exp = Math.min(10, Math.max(0, attempts));
  const raw = Math.min(maxMs, baseMs * Math.pow(2, exp));
  const jitter = 1 - Math.random() * 0.2;
  return Math.max(500, Math.round(raw * jitter));
}

function sanitizeKeySegment(value: string): string {
  return String(value || 'default').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 64);
}

class PendingEmergencyQueueServiceClass {
  private listeners: Set<(items: QueuedOfflineEmergency[]) => void> = new Set();
  private userWriteLocks: Map<string, Promise<any>> = new Map();
  private isFlushing = false;
  private activePriorityPending = false;
  private lastKnownUserId: string | null = null;
  private storageExhausted = false;
  private droppedHistoricalCount = 0;
  private lastFlushAtIso: string | null = null;

  public subscribe(cb: (items: QueuedOfflineEmergency[]) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private notifyListeners(items: QueuedOfflineEmergency[]): void {
    this.listeners.forEach((cb) => {
      try {
        cb(items);
      } catch {}
    });
  }

  private queueKey(userId: string): string {
    return `${QUEUE_KEY_PREFIX}${userId}`;
  }

  private walKey(userId: string): string {
    return `${WAL_KEY_PREFIX}${userId}`;
  }

  private sensitiveKey(userId: string, eventId: string): string {
    return `${SENSITIVE_KEY_PREFIX}${sanitizeKeySegment(userId)}_${sanitizeKeySegment(eventId)}`;
  }

  private getCurrentUserId(): string | null {
    try {
      const { useAppStore } = require('../store/useAppStore');
      const uid = useAppStore.getState()?.user?.id || null;
      if (uid) {
        this.lastKnownUserId = uid;
        return uid;
      }
      return this.lastKnownUserId;
    } catch {
      return this.lastKnownUserId;
    }
  }

  private serializeUserWrite<T>(userId: string, op: () => Promise<T>): Promise<T> {
    const prev = this.userWriteLocks.get(userId) || Promise.resolve();
    const next = prev.then(op, op);
    this.userWriteLocks.set(
      userId,
      next.catch(() => undefined)
    );
    return next;
  }

  private classifyOutageAge(detectedAtMs: number, nowMs: number = Date.now()): EmergencyRecoveryClassification {
    const ageMs = Math.max(0, nowMs - detectedAtMs);
    return ageMs > EMERGENCY_OUTBOX_LIMITS.HISTORICAL_OUTAGE_THRESHOLD_MS
      ? 'HISTORICAL_OUTAGE_RECOVERY'
      : 'ACTIVE_EMERGENCY';
  }

  private async saveSensitivePayload(
    userId: string,
    eventId: string,
    payload: SensitiveEmergencyPayload
  ): Promise<string | null> {
    const refKey = this.sensitiveKey(userId, eventId);
    try {
      const isAvail = await SecureStore.isAvailableAsync().catch(() => false);
      if (isAvail) {
        await SecureStore.setItemAsync(refKey, JSON.stringify(payload), {
          keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
        });
        return refKey;
      }
    } catch {}
    // Encrypted platform fallback inside account-scoped local queue storage if SecureStore is unavailable (Web/Jest)
    try {
      await storage.setJSON(refKey, payload);
      return refKey;
    } catch {
      return null;
    }
  }

  private async loadSensitivePayload(
    userId: string,
    eventId: string,
    refKey?: string | null
  ): Promise<SensitiveEmergencyPayload | null> {
    const key = refKey || this.sensitiveKey(userId, eventId);
    try {
      const isAvail = await SecureStore.isAvailableAsync().catch(() => false);
      if (isAvail) {
        const raw = await SecureStore.getItemAsync(key);
        if (raw) return JSON.parse(raw) as SensitiveEmergencyPayload;
      }
    } catch {}
    try {
      return await storage.getJSON<SensitiveEmergencyPayload | null>(key, null);
    } catch {
      return null;
    }
  }

  private async deleteSensitivePayload(userId: string, eventId: string, refKey?: string | null): Promise<void> {
    const key = refKey || this.sensitiveKey(userId, eventId);
    try {
      const isAvail = await SecureStore.isAvailableAsync().catch(() => false);
      if (isAvail) await SecureStore.deleteItemAsync(key);
    } catch {}
    try {
      await storage.removeItem(key);
    } catch {}
  }

  /**
   * Replays an uncommitted Write-Ahead Log (WAL) left behind if the app crashed mid-write.
   */
  private async recoverWalIfPresent(userId: string): Promise<QueuedOfflineEmergency[]> {
    const mainRaw = await storage.getJSON<QueuedOfflineEmergency[]>(this.queueKey(userId), []);
    const walRaw = await storage.getJSON<QueuedOfflineEmergency[] | null>(this.walKey(userId), null);

    const baseList = Array.isArray(mainRaw) ? mainRaw.filter((i) => i && i.userId === userId) : [];
    if (!Array.isArray(walRaw) || walRaw.length === 0) {
      return baseList;
    }

    const byEvent = new Map<string, QueuedOfflineEmergency>();
    for (const item of baseList) {
      byEvent.set(item.eventId, item);
    }
    for (const w of walRaw) {
      if (!w || w.userId !== userId || !w.eventId) continue;
      const existing = byEvent.get(w.eventId);
      if (!existing || w.attempts >= existing.attempts || w.syncStatus === 'SYNCED') {
        byEvent.set(w.eventId, w);
      }
    }

    const recovered = Array.from(byEvent.values());
    await storage.setJSON(this.queueKey(userId), recovered);
    await storage.removeItem(this.walKey(userId));
    logger.warn('EMERGENCY', `Recovered ${walRaw.length} outbox item(s) from crash WAL`);
    return recovered;
  }

  /**
   * Applies queue bounds without silently dropping recent unsynced active emergencies.
   * Evicts expired SYNCED items first, then oldest SYNCED, then oldest historical recovery items.
   */
  private async pruneForCapacity(
    userId: string,
    items: QueuedOfflineEmergency[],
    nowMs: number
  ): Promise<QueuedOfflineEmergency[]> {
    let working = items.filter((i) => i && i.userId === userId);
    const expiredSynced = working.filter(
      (i) => i.syncStatus === 'SYNCED' && nowMs - (i.lastAttemptAtMs || i.queuedAtMs) > EMERGENCY_OUTBOX_LIMITS.SYNCED_RETENTION_MS
    );
    for (const ex of expiredSynced) {
      await this.deleteSensitivePayload(userId, ex.eventId, ex.sensitiveRefKey);
    }
    working = working.filter((i) => !expiredSynced.includes(i));

    if (working.length <= EMERGENCY_OUTBOX_LIMITS.MAX_QUEUE_ITEMS) {
      return working;
    }

    // 1. Evict oldest SYNCED audit items first
    const synced = working
      .filter((i) => i.syncStatus === 'SYNCED')
      .sort((a, b) => a.queuedAtMs - b.queuedAtMs);
    const unsynced = working.filter((i) => i.syncStatus !== 'SYNCED');

    while (synced.length + unsynced.length > EMERGENCY_OUTBOX_LIMITS.MAX_QUEUE_ITEMS && synced.length > 0) {
      const removed = synced.shift()!;
      await this.deleteSensitivePayload(userId, removed.eventId, removed.sensitiveRefKey);
    }

    // 2. If still exceeding limit because of prolonged multi-day outage, trim oldest HISTORICAL items
    // while strictly protecting recent ACTIVE_EMERGENCY unsynced records.
    if (unsynced.length > EMERGENCY_OUTBOX_LIMITS.MAX_QUEUE_ITEMS) {
      const historicalIdx = unsynced
        .filter((i) => i.classification === 'HISTORICAL_OUTAGE_RECOVERY')
        .sort((a, b) => a.detectedAtMs - b.detectedAtMs);
      while (unsynced.length > EMERGENCY_OUTBOX_LIMITS.MAX_QUEUE_ITEMS && historicalIdx.length > 0) {
        const victim = historicalIdx.shift()!;
        const idx = unsynced.findIndex((x) => x.eventId === victim.eventId);
        if (idx >= 0) {
          unsynced.splice(idx, 1);
          this.droppedHistoricalCount += 1;
          await this.deleteSensitivePayload(userId, victim.eventId, victim.sensitiveRefKey);
        }
      }
    }

    return [...unsynced, ...synced].slice(-EMERGENCY_OUTBOX_LIMITS.MAX_QUEUE_ITEMS);
  }

  private async commitQueueWal(userId: string, items: QueuedOfflineEmergency[]): Promise<void> {
    const pruned = await this.pruneForCapacity(userId, items, Date.now());
    this.activePriorityPending = pruned.some(
      (i) => i.syncStatus === 'PENDING_SYNC' && i.classification === 'ACTIVE_EMERGENCY'
    );
    try {
      await storage.setJSON(this.walKey(userId), pruned);
      await storage.setJSON(this.queueKey(userId), pruned);
      await storage.removeItem(this.walKey(userId));
      this.storageExhausted = false;
      this.notifyListeners(pruned);
    } catch (err: any) {
      this.storageExhausted = true;
      logger.error('EMERGENCY', 'Storage write failed; compacting synced records to protect active outbox', err);
      const emergencyOnly = pruned.filter((i) => i.syncStatus !== 'SYNCED');
      try {
        await storage.setJSON(this.queueKey(userId), emergencyOnly);
        await storage.removeItem(this.walKey(userId));
        this.notifyListeners(emergencyOnly);
      } catch {}
    }
  }

  public async getQueue(userId?: string | null): Promise<QueuedOfflineEmergency[]> {
    const uid = userId || this.getCurrentUserId();
    if (!uid) return [];
    const items = await this.serializeUserWrite(uid, () => this.recoverWalIfPresent(uid));

    if (Platform.OS === 'android') {
      try {
        const wsgFg = NativeModules?.WSGForegroundService;
        if (wsgFg && typeof wsgFg.getPendingEmergencyEvents === 'function') {
          const nativeEvents = await wsgFg.getPendingEmergencyEvents();
          if (Array.isArray(nativeEvents) && nativeEvents.length > 0) {
            const seen = new Set(items.map((i) => i.eventId));
            let changed = false;
            for (const ne of nativeEvents) {
              if (!ne?.eventId || (ne.userId && ne.userId !== uid) || seen.has(ne.eventId)) continue;
              const detectedMs = Number(ne.detectedAtMs || ne.queuedAtMs || Date.now());
              const refKey = await this.saveSensitivePayload(uid, String(ne.eventId), {
                deviceName: String(ne.deviceName || 'Washroom Safety Guardian'),
                room: ne.location ? String(ne.location) : undefined,
                metadata: { capturedOfflineNative: true },
              });
              items.push({
                eventId: String(ne.eventId),
                deviceId: String(ne.deviceId || 'WSG-01'),
                deviceName: String(ne.deviceName || 'Washroom Safety Guardian'),
                userId: uid,
                trigger: String(ne.trigger || 'BLE_FALL_EMERGENCY'),
                source: ne.isTest ? 'test' : 'manual_device_trigger',
                severity: 'CRITICAL',
                isTest: Boolean(ne.isTest),
                detectedAtMs: detectedMs,
                detectedAtIso: new Date(detectedMs).toISOString(),
                queuedAtMs: Number(ne.queuedAtMs || Date.now()),
                lastAttemptAtMs: null,
                nextRetryAtMs: 0,
                syncedAtIso: null,
                serverEventUuid: null,
                classification: this.classifyOutageAge(detectedMs),
                attempts: Number(ne.attempts || 0),
                syncStatus: 'PENDING_SYNC',
                lastError: 'Captured offline in Android background service',
                sensitiveRefKey: refKey,
              });
              seen.add(String(ne.eventId));
              changed = true;
            }
            if (changed) {
              await this.serializeUserWrite(uid, () => this.commitQueueWal(uid, items));
            }
          }
        }
      } catch {}
    }

    return items;
  }

  public isEmergencyPriorityActive(): boolean {
    return this.activePriorityPending;
  }

  public async hasPendingActiveEmergencies(userId?: string | null): Promise<boolean> {
    const queue = await this.getQueue(userId);
    const active = queue.some(
      (i) => i.syncStatus === 'PENDING_SYNC' && i.classification === 'ACTIVE_EMERGENCY'
    );
    this.activePriorityPending = active;
    return active;
  }

  public async getQueueHealth(userId?: string | null): Promise<EmergencyQueueHealth> {
    const queue = await this.getQueue(userId);
    return {
      pendingCount: queue.filter((i) => i.syncStatus === 'PENDING_SYNC' || i.syncStatus === 'AUTH_EXPIRED').length,
      activePendingCount: queue.filter(
        (i) => i.syncStatus === 'PENDING_SYNC' && i.classification === 'ACTIVE_EMERGENCY'
      ).length,
      historicalPendingCount: queue.filter(
        (i) => i.syncStatus === 'PENDING_SYNC' && i.classification === 'HISTORICAL_OUTAGE_RECOVERY'
      ).length,
      authExpiredCount: queue.filter((i) => i.syncStatus === 'AUTH_EXPIRED').length,
      syncedRecentCount: queue.filter((i) => i.syncStatus === 'SYNCED').length,
      storageExhausted: this.storageExhausted,
      droppedHistoricalCount: this.droppedHistoricalCount,
      lastFlushAtIso: this.lastFlushAtIso,
    };
  }

  /**
   * Durably persists an incoming BLE or local emergency event before attempting cloud delivery.
   * Never silently drops events when internet/Supabase is unavailable or app terminates mid-flight.
   */
  public async recordAndSyncEmergency(
    event: EmergencyEvent,
    options: { syncNow?: boolean } = {}
  ): Promise<EmergencyQueueSyncResult> {
    const userId = event.ownerUserId || this.getCurrentUserId();
    const detectedMs = event.timestamp ? Date.parse(event.timestamp) || Date.now() : Date.now();
    const classification = this.classifyOutageAge(detectedMs);

    if (!userId) {
      return {
        eventId: event.eventId || event.id,
        syncStatus: 'AUTH_EXPIRED',
        classification,
        message: 'No authenticated user account available for cloud persistence.',
      };
    }

    const cleanEventId = String(event.eventId || event.id || `emg_${detectedMs}`).trim();
    const refKey = await this.saveSensitivePayload(userId, cleanEventId, {
      deviceName: event.deviceName || 'Washroom Safety Guardian',
      room: event.metadata?.room,
      locationLat: event.locationLat,
      locationLng: event.locationLng,
      metadata: event.metadata,
    });

    await this.serializeUserWrite(userId, async () => {
      const current = await this.recoverWalIfPresent(userId);
      const existing = current.find((i) => i.eventId === cleanEventId);
      if (existing) {
        return; // Idempotent: preserve original detectedAtMs & sync state
      }

      const entry: QueuedOfflineEmergency = {
        eventId: cleanEventId,
        deviceId: event.deviceId || 'WSG-000001',
        deviceName: event.deviceName || 'Washroom Safety Guardian',
        userId,
        trigger: event.trigger || 'EMERGENCY',
        source: String(event.source || (event.isTest || event.isTestAlert ? 'test' : 'manual_device_trigger')),
        severity: event.severity || 'CRITICAL',
        isTest: Boolean(event.isTest || event.isTestAlert),
        detectedAtMs: detectedMs,
        detectedAtIso: new Date(detectedMs).toISOString(),
        queuedAtMs: Date.now(),
        lastAttemptAtMs: null,
        nextRetryAtMs: 0,
        syncedAtIso: null,
        serverEventUuid: null,
        classification,
        attempts: 0,
        syncStatus: 'PENDING_SYNC',
        lastError: null,
        sensitiveRefKey: refKey,
      };
      current.push(entry);
      await this.commitQueueWal(userId, current);
    });

    if (options.syncNow !== false) {
      await this.flushPending(userId, { forceImmediate: true });
      const postQueue = await this.getQueue(userId);
      const updated = postQueue.find((i) => i.eventId === cleanEventId);
      if (updated) {
        return {
          eventId: cleanEventId,
          syncStatus: updated.syncStatus,
          classification: updated.classification,
          serverEventUuid: updated.serverEventUuid,
          message:
            updated.syncStatus === 'SYNCED'
              ? 'Synchronized with backend'
              : updated.lastError || 'Queued offline pending network restoration',
        };
      }
    }

    return {
      eventId: cleanEventId,
      syncStatus: 'PENDING_SYNC',
      classification,
      message: 'Persisted in durable offline emergency outbox',
    };
  }

  /**
   * Synchronizes pending offline emergencies in chronological detection order using
   * bounded exponential backoff + jitter and server-confirmed idempotent persistence.
   */
  public async flushPending(
    targetUserId?: string | null,
    options: { forceImmediate?: boolean } = {}
  ): Promise<{ syncedCount: number; remainingCount: number; historicalRecoveredCount: number }> {
    if (this.isFlushing) {
      const q = await this.getQueue(targetUserId);
      return {
        syncedCount: 0,
        remainingCount: q.filter((i) => i.syncStatus === 'PENDING_SYNC' || i.syncStatus === 'AUTH_EXPIRED').length,
        historicalRecoveredCount: 0,
      };
    }

    this.isFlushing = true;
    try {
      const { supabase } = require('./supabaseClient');
      let uid = targetUserId || this.getCurrentUserId();

      try {
        const { data: userRes, error: authErr } = await supabase.auth.getUser();
        if (authErr || !userRes?.user?.id) {
          if (uid) {
            await this.markAllPendingAuthExpired(uid, 'Session expired; awaiting sign-in to resume sync');
            const q = await this.getQueue(uid);
            return {
              syncedCount: 0,
              remainingCount: q.filter((i) => i.syncStatus !== 'SYNCED').length,
              historicalRecoveredCount: 0,
            };
          }
          return { syncedCount: 0, remainingCount: 0, historicalRecoveredCount: 0 };
        }
        uid = userRes.user.id;
        this.lastKnownUserId = uid;
      } catch {
        if (!uid) return { syncedCount: 0, remainingCount: 0, historicalRecoveredCount: 0 };
      }

      const activeUid = uid!;
      const items = await this.getQueue(activeUid);
      const nowMs = Date.now();

      const dueOrAll = items
        .filter((i) => i.userId === activeUid && (i.syncStatus === 'PENDING_SYNC' || i.syncStatus === 'AUTH_EXPIRED'))
        .sort((a, b) => a.detectedAtMs - b.detectedAtMs);

      if (dueOrAll.length === 0) {
        return { syncedCount: 0, remainingCount: 0, historicalRecoveredCount: 0 };
      }

      let syncedCount = 0;
      let historicalRecoveredCount = 0;
      const updatedMap = new Map<string, QueuedOfflineEmergency>(items.map((i) => [i.eventId, i]));

      for (const item of dueOrAll) {
        if (!options.forceImmediate && item.syncStatus === 'PENDING_SYNC' && item.nextRetryAtMs > nowMs) {
          continue;
        }

        const currentClassification = this.classifyOutageAge(item.detectedAtMs, nowMs);
        const sensitive = await this.loadSensitivePayload(activeUid, item.eventId, item.sensitiveRefKey);
        const result = await this.dispatchSingleToBackend(supabase, {
          ...item,
          classification: currentClassification,
          deviceName: sensitive?.deviceName || item.deviceName,
        }, sensitive);

        if (result.syncStatus === 'SYNCED') {
          syncedCount += 1;
          if (currentClassification === 'HISTORICAL_OUTAGE_RECOVERY') {
            historicalRecoveredCount += 1;
          }
          updatedMap.set(item.eventId, {
            ...item,
            classification: result.classification,
            syncStatus: 'SYNCED',
            serverEventUuid: result.serverEventUuid || item.serverEventUuid,
            syncedAtIso: new Date().toISOString(),
            lastAttemptAtMs: nowMs,
            attempts: item.attempts + 1,
            lastError: null,
          });
          await this.clearNativeBufferEvent(item.eventId);
        } else if (result.syncStatus === 'UNAUTHORIZED_FORBIDDEN') {
          updatedMap.delete(item.eventId);
          await this.deleteSensitivePayload(activeUid, item.eventId, item.sensitiveRefKey);
          await this.clearNativeBufferEvent(item.eventId);
          logger.warn('EMERGENCY', `Purged unauthorized emergency outbox event ${item.eventId}: ${result.message}`);
        } else {
          const nextAttempts = item.attempts + 1;
          const backoffMs = computeBackoffDelayMs(nextAttempts);
          updatedMap.set(item.eventId, {
            ...item,
            classification: currentClassification,
            attempts: nextAttempts,
            lastAttemptAtMs: nowMs,
            nextRetryAtMs: result.syncStatus === 'AUTH_EXPIRED' ? nowMs : nowMs + backoffMs,
            syncStatus: result.syncStatus,
            lastError: result.message,
          });
          if (result.syncStatus === 'AUTH_EXPIRED') {
            break; // Stop remaining network calls cleanly when credentials expired
          }
        }
      }

      const finalItems = Array.from(updatedMap.values());
      await this.serializeUserWrite(activeUid, () => this.commitQueueWal(activeUid, finalItems));
      this.lastFlushAtIso = new Date().toISOString();

      return {
        syncedCount,
        remainingCount: finalItems.filter(
          (i) => i.syncStatus === 'PENDING_SYNC' || i.syncStatus === 'AUTH_EXPIRED'
        ).length,
        historicalRecoveredCount,
      };
    } finally {
      this.isFlushing = false;
    }
  }

  private async markAllPendingAuthExpired(userId: string, reason: string): Promise<void> {
    await this.serializeUserWrite(userId, async () => {
      const items = await this.recoverWalIfPresent(userId);
      const updated = items.map((i) =>
        i.syncStatus === 'PENDING_SYNC'
          ? { ...i, syncStatus: 'AUTH_EXPIRED' as const, lastError: reason }
          : i
      );
      await this.commitQueueWal(userId, updated);
    });
  }

  private async dispatchSingleToBackend(
    supabase: any,
    item: QueuedOfflineEmergency,
    sensitive: SensitiveEmergencyPayload | null
  ): Promise<EmergencyQueueSyncResult> {
    try {
      const isHistorical = item.classification === 'HISTORICAL_OUTAGE_RECOVERY';
      const titlePrefix = item.isTest ? 'TEST EMERGENCY' : isHistorical ? 'RECOVERED EMERGENCY' : 'CRITICAL EMERGENCY';

      if (typeof supabase.rpc === 'function') {
        const { data, error } = await supabase.rpc('sync_offline_emergency_event', {
          p_device_id: item.deviceId,
          p_external_event_id: item.eventId,
          p_trigger: item.trigger,
          p_source: item.isTest ? 'test' : item.source,
          p_severity: item.severity.toLowerCase(),
          p_is_test: item.isTest,
          p_detected_at: item.detectedAtIso,
          p_hardware_uptime_sec: null,
          p_location_lat: sensitive?.locationLat ?? null,
          p_location_lng: sensitive?.locationLng ?? null,
          p_location_shared: Boolean(sensitive?.locationLat !== undefined && sensitive?.locationLng !== undefined),
          p_metadata: {
            ...(sensitive?.metadata || {}),
            ...(sensitive?.room ? { room: sensitive.room } : {}),
            offline_attempts: item.attempts + 1,
          },
          p_push_title: `${titlePrefix}: ${item.deviceName}`,
          p_push_body: `${item.trigger} alert from ${item.deviceName}.`,
        });

        if (!error && data?.success) {
          return {
            eventId: item.eventId,
            syncStatus: 'SYNCED',
            classification: (data.classification as EmergencyRecoveryClassification) || item.classification,
            serverEventUuid: data.event_uuid || null,
            duplicate: Boolean(data.duplicate),
            message: 'Confirmed by server store-and-forward RPC',
          };
        }

        if (error) {
          const msg = String(error.message || '');
          // Only fall back to table upsert if running against an older backend lacking Migration 20 RPC
          if (!/function public\.sync_offline_emergency_event|Unknown RPC|does not exist/i.test(msg)) {
            return this.classifySyncError(error, item.classification);
          }
        }
      }

      // Compatibility path if Migration 20 RPC is unavailable in a minimal environment:
      // idempotent check + authenticated owner insert
      const { data: existing, error: selErr } = await supabase
        .from('emergency_events')
        .select('id, status')
        .eq('device_id', item.deviceId)
        .eq('external_event_id', item.eventId)
        .maybeSingle();

      if (selErr) {
        return this.classifySyncError(selErr, item.classification);
      }
      if (existing?.id) {
        return {
          eventId: item.eventId,
          syncStatus: 'SYNCED',
          classification: item.classification,
          serverEventUuid: existing.id,
          duplicate: true,
          message: 'Already confirmed on server',
        };
      }

      const isUuid = UUID_REGEX.test(item.eventId);
      const { error: insErr } = await supabase.from('emergency_events').insert({
        ...(isUuid ? { id: item.eventId } : {}),
        external_event_id: item.eventId,
        owner_user_id: item.userId,
        device_id: item.deviceId,
        event_type: item.isTest ? 'test_emergency' : 'emergency',
        severity: item.severity.toLowerCase(),
        status: isHistorical ? 'resolved' : 'active',
        detected_at: item.detectedAtIso,
        trigger: item.trigger,
        is_test: item.isTest,
        source: item.isTest ? 'test' : item.source,
        server_received_at: new Date().toISOString(),
        metadata: {
          ...(sensitive?.metadata || {}),
          offline_store_and_forward: true,
          historical_outage_recovery: isHistorical,
        },
      });

      if (!insErr) {
        return {
          eventId: item.eventId,
          syncStatus: 'SYNCED',
          classification: item.classification,
          message: 'Synchronized via owner emergency_events insert',
        };
      }
      // Unique violation 23505 confirms idempotent prior arrival
      if (String(insErr.code || '') === '23505') {
        return {
          eventId: item.eventId,
          syncStatus: 'SYNCED',
          classification: item.classification,
          duplicate: true,
          message: 'Deduplicated cleanly via DB unique constraint',
        };
      }
      return this.classifySyncError(insErr, item.classification);
    } catch (err: any) {
      return this.classifySyncError(err, item.classification);
    }
  }

  private classifySyncError(
    err: any,
    classification: EmergencyRecoveryClassification
  ): EmergencyQueueSyncResult {
    const code = String(err?.code || '');
    const status = Number(err?.status || 0);
    const msg = String(err?.message || 'Offline / request interrupted');

    if (status === 401 || /jwt expired|invalid jwt|unauthorized|authentication required/i.test(msg)) {
      return { eventId: '', syncStatus: 'AUTH_EXPIRED', classification, message: msg };
    }
    if (
      status === 403 ||
      code === '42501' ||
      /forbidden|row-level security|only the verified device owner/i.test(msg)
    ) {
      return { eventId: '', syncStatus: 'UNAUTHORIZED_FORBIDDEN', classification, message: msg };
    }
    return { eventId: '', syncStatus: 'PENDING_SYNC', classification, message: msg };
  }

  private async clearNativeBufferEvent(eventId: string): Promise<void> {
    if (Platform.OS !== 'android') return;
    try {
      await NativeModules?.WSGForegroundService?.markPendingEmergencySynced?.(eventId);
    } catch {}
  }

  public async clearForUser(userId?: string | null): Promise<void> {
    const uid = userId || this.getCurrentUserId();
    if (!uid) return;
    await this.serializeUserWrite(uid, async () => {
      const existing = await this.recoverWalIfPresent(uid);
      for (const item of existing) {
        await this.deleteSensitivePayload(uid, item.eventId, item.sensitiveRefKey);
      }
      await storage.removeItem(this.walKey(uid));
      await storage.removeItem(this.queueKey(uid));
      this.notifyListeners([]);
    });
  }
}

export const PendingEmergencyQueueService = new PendingEmergencyQueueServiceClass();
