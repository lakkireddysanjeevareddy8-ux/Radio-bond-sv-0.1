import { Platform } from 'react-native';
import { EmergencyEvent, EmergencyPushPayload } from '../types';
import { EmergencySoundService } from './EmergencySoundService';
import { logger } from '../utils/logger';

/**
 * EmergencyPushService
 * 
 * Handles incoming push messages, validates emergency type,
 * deduplicates retries by eventId, and triggers native Android
 * high-importance emergency alarm notifications.
 */
class EmergencyPushServiceClass {
  private processedEventIds: Set<string> = new Set<string>();
  private handsetDeliveryReceipts: HandsetDeliveryReceipt[] = [];
  private pushTicketDiagnostics: PushTicketDiagnostic[] = [];
  private onEmergencyReceivedCallback?: (event: EmergencyEvent) => void;
  private tokenRefreshSub: any = null;
  private lastDiagnosticCode: PushRegistrationFailureCode = 'NONE';
  private lastDiagnosticMessage: string | null = null;
  private static readonly MAX_PUSH_AGE_MS = 30 * 60 * 1000;

  public setOnEmergencyReceived(callback: (event: EmergencyEvent) => void) {
    this.onEmergencyReceivedCallback = callback;
  }

  /**
   * Process incoming push payload (from FCM, Supabase Webhook, or local device bridge).
   * Validates type = EMERGENCY, deduplicates by eventId, and triggers urgent notification flow.
   */
  /**
   * Check if an emergency event has already been handled by either Realtime or Push.
   */
  public isEventAlreadyProcessed(eventId: string): boolean {
    return this.processedEventIds.has(eventId);
  }

  /**
   * Explicitly record an event as processed to prevent duplicate alerts.
   */
  public markEventProcessed(eventId: string): void {
    this.processedEventIds.add(eventId);
    if (this.processedEventIds.size > 100) {
      const oldest = Array.from(this.processedEventIds)[0];
      this.processedEventIds.delete(oldest);
    }
  }

  /**
   * Resets processed events memory (used for testing and user session resets).
   */
  public clearProcessedEvents(): void {
    this.processedEventIds.clear();
  }

  /**
   * Process incoming push payload (from FCM, Expo Push, Supabase Webhook, or local device bridge).
   * Validates type = EMERGENCY / WSG01_EMERGENCY, deduplicates by eventId, and triggers urgent notification flow.
   */
  public handleIncomingPush(rawPayload: any): boolean {
    if (!rawPayload) return false;

    // Normalize payload properties
    const type = rawPayload.type || (rawPayload.data && rawPayload.data.type);
    if (type !== 'EMERGENCY' && type !== 'WSG01_EMERGENCY') {
      return false; // Route only WSG-01 emergency events
    }

    const eventId = String(
      rawPayload.eventId ||
      (rawPayload.data && rawPayload.data.eventId) ||
      rawPayload.id ||
      `emg_${Date.now()}`
    );

    const rawStatus = String(
      rawPayload.status || (rawPayload.data && rawPayload.data.status) || ''
    ).toLowerCase();
    const rawLifecycle = String(
      rawPayload.lifecycleState ||
      rawPayload.lifecycle_state ||
      (rawPayload.data && (rawPayload.data.lifecycleState || rawPayload.data.lifecycle_state)) ||
      ''
    ).toUpperCase();

    if (
      ['resolved', 'cancelled', 'safe', 'closed', 'false_alarm'].includes(rawStatus) ||
      ['RESOLVED', 'CANCELLED'].includes(rawLifecycle)
    ) {
      logger.info('EMERGENCY', `Ignoring already-closed/resolved emergency push ${eventId} (status=${rawStatus || rawLifecycle})`);
      if (Platform.OS === 'android') {
        try {
          const { NativeModules } = require('react-native');
          NativeModules?.WSGForegroundService?.markEventProcessedNative?.(eventId, true)?.catch?.(() => {});
        } catch {}
      }
      return false;
    }

    const rawTimestamp =
      rawPayload.timestamp ||
      (rawPayload.data && rawPayload.data.timestamp) ||
      null;
    if (rawTimestamp) {
      const parsedMs = typeof rawTimestamp === 'number' ? rawTimestamp : Date.parse(String(rawTimestamp));
      const MIN_VALID_WALL_CLOCK_MS = 1577836800000; // 2020-01-01T00:00:00Z (ignore monotonic ESP32 uptime epochs)
      if (
        Number.isFinite(parsedMs) &&
        parsedMs >= MIN_VALID_WALL_CLOCK_MS &&
        Date.now() - parsedMs > EmergencyPushServiceClass.MAX_PUSH_AGE_MS
      ) {
        logger.warn('EMERGENCY', `Ignoring expired push alert ${eventId} (${Math.round((Date.now() - parsedMs) / 60000)}m old)`);
        return false;
      }
    }

    // Deduplicate: If this event was already processed, avoid duplicate ringing/notifications
    if (this.processedEventIds.has(eventId)) {
      logger.warn('EMERGENCY', `Ignoring duplicate emergency event: ${eventId}`);
      console.log(`[EmergencyPushService] Ignoring duplicate emergency event: ${eventId}`);
      return false; // Deduplicated
    }
    this.markEventProcessed(eventId);
    if (Platform.OS === 'android') {
      try {
        const { NativeModules } = require('react-native');
        NativeModules?.WSGForegroundService?.markEventProcessedNative?.(eventId, false)?.catch?.(() => {});
      } catch {}
    }

    const deviceId =
      rawPayload.deviceId ||
      (rawPayload.data && rawPayload.data.deviceId) ||
      'WSG-000001';

    const deviceName =
      rawPayload.deviceName ||
      (rawPayload.data && rawPayload.data.deviceName) ||
      'Washroom Safety Guardian';

    const severity =
      rawPayload.severity ||
      (rawPayload.data && rawPayload.data.severity) ||
      'CRITICAL';

    const presenceDuration = Number(
      rawPayload.presenceDuration ||
      (rawPayload.data && rawPayload.data.presenceDuration) ||
      0
    );

    const timestamp =
      rawPayload.timestamp ||
      (rawPayload.data && rawPayload.data.timestamp) ||
      new Date().toISOString();

    const isTest = Boolean(
      rawPayload.isTest ||
      rawPayload.isTestAlert ||
      (rawPayload.data && (rawPayload.data.isTest || rawPayload.data.isTestAlert))
    );

    const locationLat = rawPayload.locationLat ?? rawPayload.data?.locationLat;
    const locationLng = rawPayload.locationLng ?? rawPayload.data?.locationLng;
    const locationShared = Boolean(rawPayload.locationShared ?? rawPayload.data?.locationShared);
    const ownerName = rawPayload.ownerName || rawPayload.data?.ownerName;
    const status = rawPayload.status || rawPayload.data?.status || 'active';
    const room =
      rawPayload.room ||
      rawPayload.locationLabel ||
      (rawPayload.data && (rawPayload.data.room || rawPayload.data.locationLabel)) ||
      'Master Washroom';

    const emergencyEvent: EmergencyEvent = {
      id: eventId,
      eventId: eventId,
      deviceId: deviceId,
      deviceName: deviceName,
      type: 'EMERGENCY',
      eventType: 'EMERGENCY',
      trigger: rawPayload.trigger || (rawPayload.data && rawPayload.data.trigger) || (isTest ? 'OTHER' : 'BUTTON'),
      severity: severity,
      presenceDuration: presenceDuration,
      timestamp: timestamp,
      status: status,
      isTestAlert: isTest,
      locationLat: locationLat !== undefined ? Number(locationLat) : undefined,
      locationLng: locationLng !== undefined ? Number(locationLng) : undefined,
      locationShared: locationShared,
      metadata: { ownerName, room },
    };

    logger.info('EMERGENCY', `Dispatching emergency alert: ${eventId} (${severity}, ${emergencyEvent.trigger})`, {
      eventId,
      deviceId,
      severity,
      trigger: emergencyEvent.trigger,
      isTest,
    });

    // 1. Dispatch through Android Native / Web Notification channel with sound & vibration
    EmergencySoundService.dispatchEmergencyNotification(emergencyEvent);

    // 2. Record handset receipt telemetry (distinct from provider acceptance & user acknowledgement)
    this.recordHandsetDeliveryReceipt({
      eventId,
      deviceId,
      stage: 'handset_received',
      channel: Platform.OS === 'android' ? 'android_push_or_ble' : Platform.OS,
      receivedAtIso: new Date().toISOString(),
    });

    // 3. Notify in-app subscriber / zustand store
    if (this.onEmergencyReceivedCallback) {
      this.onEmergencyReceivedCallback(emergencyEvent);
    }

    return true;
  }

  public recordHandsetDeliveryReceipt(receipt: HandsetDeliveryReceipt): void {
    this.handsetDeliveryReceipts = [
      ...this.handsetDeliveryReceipts.filter((r) => r.eventId !== receipt.eventId),
      receipt,
    ].slice(-25);
  }

  public getHandsetDeliveryReceipts(): HandsetDeliveryReceipt[] {
    return [...this.handsetDeliveryReceipts];
  }

  /**
   * Register physical hardware device with Expo Push Service and store
   * token securely in Supabase notification_devices and device_push_tokens tables.
   */
  public async registerForPushNotifications(deviceId: string = 'WSG-000001'): Promise<string | null> {
    try {
      const { supabase } = require('./supabaseClient');
      const user = require('../store/useAppStore').useAppStore.getState().user;
      let userId = user?.id;
      if (!userId) {
        try {
          const authRes = await supabase.auth.getUser();
          userId = authRes?.data?.user?.id;
        } catch {}
      }

      if (Platform.OS === 'web') {
        // On Web: request Notification permission if supported
        if (typeof window !== 'undefined' && 'Notification' in window) {
          try {
            const perm = await Notification.requestPermission();
            if (perm === 'granted' && userId) {
              const webPseudoToken = `web_${userId.slice(0, 8)}_${Math.random().toString(36).slice(2, 8)}`;
              await supabase.from('notification_devices').upsert(
                {
                  user_id: userId,
                  platform: 'web',
                  push_token: webPseudoToken,
                  device_name: 'Web Browser PWA',
                  is_active: true,
                  last_seen_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                },
                { onConflict: 'user_id,push_token' }
              );
            }
          } catch {}
        }
        return null;
      }

      const { PermissionService } = require('./PermissionService');
      const permStatus = await PermissionService.requestNotificationPermission();
      if (permStatus !== 'granted') {
        this.lastDiagnosticCode = 'PERMISSION_DENIED';
        this.lastDiagnosticMessage = 'Android notification permission is not granted.';
        console.log('[EmergencyPushService] Push registration skipped: Notification permission not granted');
        return null;
      }

      const Notifications = require('expo-notifications');
      let projectId: string | undefined;
      try {
        const Constants = require('expo-constants')?.default;
        projectId =
          Constants?.expoConfig?.extra?.eas?.projectId ||
          Constants?.easConfig?.projectId;
      } catch {}

      let tokenData: any;
      try {
        tokenData = projectId
          ? await Notifications.getExpoPushTokenAsync({ projectId })
          : await Notifications.getExpoPushTokenAsync();
      } catch (tokenErr: any) {
        const msg = String(tokenErr?.message || tokenErr || 'Token acquisition failed');
        const isFirebaseMissing =
          /FirebaseApp|google-services|FCM|Default FirebaseApp is not initialized/i.test(msg);
        this.lastDiagnosticCode = isFirebaseMissing
          ? 'FIREBASE_CONFIG_MISSING'
          : !projectId
          ? 'PROJECT_ID_MISSING'
          : 'TOKEN_ACQUISITION_FAILED';
        this.lastDiagnosticMessage = isFirebaseMissing
          ? 'Firebase Android google-services.json is missing for com.sanjuamazing.app; FCM push token cannot initialize.'
          : msg.slice(0, 180);
        console.warn('[EmergencyPushService] Error getting Expo push token:', msg);
        return null;
      }

      const token = tokenData?.data;
      if (!token || typeof token !== 'string') {
        this.lastDiagnosticCode = 'TOKEN_ACQUISITION_FAILED';
        this.lastDiagnosticMessage = 'Expo push token provider returned an empty token.';
        return null;
      }

      // Upsert into Supabase notification_devices table
      if (userId) {
        try {
          const { EmergencyContactService } = require('./EmergencyContactService');
          await EmergencyContactService.registerNotificationDevice(token, Platform.OS, `${Platform.OS === 'ios' ? 'iPhone' : 'Android'} Device`);
        } catch (devErr) {
          console.warn('[EmergencyPushService] Error saving to notification_devices:', devErr);
        }
      }

      // Backward compatible upsert into device_push_tokens table (only when user is authenticated)
      let pushTableUpsertOk = false;
      if (userId) {
        try {
          const { error } = await supabase
            .from('device_push_tokens')
            .upsert(
              {
                device_id: deviceId,
                push_token: token,
                platform: Platform.OS,
                provider: 'expo',
                user_id: userId,
                active: true,
                updated_at: new Date().toISOString(),
              },
              { onConflict: 'device_id,push_token' }
            );

          if (error) {
            this.lastDiagnosticCode = 'SUPABASE_UPSERT_FAILED';
            this.lastDiagnosticMessage = `Supabase push token registration failed: ${error.message}`;
            console.warn('[EmergencyPushService] Error saving push token to Supabase:', error.message);
          } else {
            pushTableUpsertOk = true;
            this.lastDiagnosticCode = 'REGISTERED';
            this.lastDiagnosticMessage = null;
            console.log('[EmergencyPushService] Push token registered for authenticated user.');
          }
        } catch (dbErr: any) {
          this.lastDiagnosticCode = 'SUPABASE_UPSERT_FAILED';
          this.lastDiagnosticMessage = dbErr?.message || 'Supabase push token storage failed';
          console.warn('[EmergencyPushService] Database error saving push token:', dbErr);
        }
      } else {
        this.lastDiagnosticCode = 'UNAUTHENTICATED';
        this.lastDiagnosticMessage = 'Sign in required before linking push token to your WSG-01 account.';
      }

      if (token) {
        // Deactivate stale cached token cleanly when FCM/Expo rotates installation token
        try {
          const { storage } = require('../utils/storage');
          const previousCached = (await storage.getJSON('wsg_current_expo_push_token', null)) as { token?: string } | null;
          if (previousCached?.token && previousCached.token !== token) {
            await this.unregisterInvalidOrExpiredToken(previousCached.token, 'token_rotated');
          }
        } catch {}
        await this.saveCurrentInstallationToken(token);
        this.startPushTokenRefreshListener(deviceId);
        if (pushTableUpsertOk) {
          this.lastDiagnosticCode = 'REGISTERED';
        }
      }

      return token;
    } catch (err) {
      console.warn('[EmergencyPushService] Registration error:', err);
      return null;
    }
  }

  /**
   * Helper to construct a standardized push payload for backend / ESP32 dispatch.
   */
  public createPayload(params: {
    deviceId: string;
    deviceName: string;
    severity?: 'CRITICAL' | 'WARNING' | 'INFO';
    presenceDuration?: number;
    eventId?: string;
    isTest?: boolean;
  }): EmergencyPushPayload {
    const eventId = params.eventId || `emg_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    return {
      type: 'EMERGENCY',
      eventId: eventId,
      deviceId: params.deviceId,
      deviceName: params.deviceName,
      severity: params.severity || 'CRITICAL',
      timestamp: new Date().toISOString(),
      presenceDuration: params.presenceDuration ?? 0,
      isTest: params.isTest,
    };
  }

  /**
   * Request Notification permission for emergency alerts across Android (13+ POST_NOTIFICATIONS),
   * iOS, and Web.
   */
  public async requestNotificationPermission(): Promise<boolean> {
    try {
      const { PermissionService } = require('./PermissionService');
      const status = await PermissionService.requestNotificationPermission();
      return status === 'granted';
    } catch {
      return false;
    }
  }

  /**
   * Check if notification permission is currently granted
   */
  public async checkNotificationPermission(): Promise<boolean> {
    try {
      const { PermissionService } = require('./PermissionService');
      const status = await PermissionService.checkNotificationPermission();
      return status === 'granted';
    } catch {
      return false;
    }
  }

  /**
   * Reset deduplication cache (useful for testing)
   */
  public clearDeduplicationCache() {
    this.processedEventIds.clear();
  }

  /**
   * Dispatch a low-priority notification when a device heartbeat is missed (>2x expected interval).
   * STRICT REQUIREMENT: Never conflate with an emergency.
   */
  public async dispatchLowPriorityOfflineNotification(
    deviceId: string,
    deviceName: string = 'Washroom Guardian',
    minutesOffline: number = 20
  ): Promise<void> {
    const title = `⚠️ ${deviceName} is Offline`;
    const body = `No heartbeat received in ${minutesOffline} min. Local safety siren remains active on device.`;
    await EmergencySoundService.dispatchMaintenanceNotification(title, body, {
      type: 'DEVICE_OFFLINE_MAINTENANCE',
      deviceId,
      minutesOffline,
    });
  }

  public startPushTokenRefreshListener(deviceId: string = 'WSG-000001'): void {
    if (Platform.OS === 'web' || this.tokenRefreshSub) return;
    try {
      const Notifications = require('expo-notifications');
      if (typeof Notifications.addPushTokenListener === 'function') {
        this.tokenRefreshSub = Notifications.addPushTokenListener(() => {
          logger.info('EMERGENCY', 'Device push token rotated; re-registering Expo token cleanly');
          this.registerForPushNotifications(deviceId).catch(() => {});
        });
      }
    } catch {}
  }

  public stopPushTokenRefreshListener(): void {
    try {
      if (this.tokenRefreshSub && typeof this.tokenRefreshSub.remove === 'function') {
        this.tokenRefreshSub.remove();
      }
    } catch {}
    this.tokenRefreshSub = null;
  }

  private async saveCurrentInstallationToken(token: string): Promise<void> {
    try {
      const { storage } = require('../utils/storage');
      await storage.setJSON('wsg_current_expo_push_token', {
        token,
        updatedAt: new Date().toISOString(),
      });
    } catch {}
  }

  public async deactivateCurrentInstallationToken(): Promise<{
    success: boolean;
    deactivatedCount?: number;
  }> {
    try {
      const { storage } = require('../utils/storage');
      const cached = (await storage.getJSON('wsg_current_expo_push_token')) as { token?: string } | null;
      let token = cached?.token || null;

      if (!token) {
        try {
          const Notifications = require('expo-notifications');
          const { status } = await Notifications.getPermissionsAsync();
          if (status === 'granted') {
            const tokenResp = await Notifications.getExpoPushTokenAsync();
            token = tokenResp?.data || null;
          }
        } catch {}
      }

      if (!token) {
        return { success: true, deactivatedCount: 0 };
      }

      let deactivatedCount = 0;
      const { supabase } = require('./supabaseClient');
      if (typeof (supabase as any).rpc === 'function') {
        const { data, error } = await (supabase as any).rpc('deactivate_user_push_token', {
          p_push_token: token,
        });
        if (!error && data?.success) {
          deactivatedCount =
            Number(data.deactivated_notification_devices || 0) +
            Number(data.deactivated_device_push_tokens || 0);
        }
      }

      try {
        await storage.removeItem('wsg_current_expo_push_token');
      } catch {}

      return { success: true, deactivatedCount };
    } catch (err) {
      console.warn('[EmergencyPushService] deactivateCurrentInstallationToken error:', err);
      return { success: false };
    }
  }

  /**
   * Deactivate a stale, rotated, or provider-rejected (e.g., DeviceNotRegistered) push token
   * in Supabase so dead tokens are never repeatedly targeted on subsequent emergencies.
   */
  public async unregisterInvalidOrExpiredToken(
    token: string,
    reason: string = 'DeviceNotRegistered'
  ): Promise<{ success: boolean; deactivatedCount: number }> {
    if (!token || typeof token !== 'string') {
      return { success: false, deactivatedCount: 0 };
    }
    try {
      let deactivatedCount = 0;
      const { supabase } = require('./supabaseClient');
      if (typeof (supabase as any).rpc === 'function') {
        const { data, error } = await (supabase as any).rpc('deactivate_user_push_token', {
          p_push_token: token,
        });
        if (!error && data?.success) {
          deactivatedCount =
            Number(data.deactivated_notification_devices || 0) +
            Number(data.deactivated_device_push_tokens || 0);
        }
      }

      try {
        const { storage } = require('../utils/storage');
        const cached = (await storage.getJSON('wsg_current_expo_push_token', null)) as { token?: string } | null;
        if (cached?.token === token) {
          await storage.removeItem('wsg_current_expo_push_token');
        }
      } catch {}

      logger.info('EMERGENCY', 'Deactivated invalid/expired push token', {
        reason,
        tokenPrefix: `${token.slice(0, 18)}...`,
        deactivatedCount,
      });
      return { success: true, deactivatedCount };
    } catch (err) {
      console.warn('[EmergencyPushService] unregisterInvalidOrExpiredToken error:', err);
      return { success: false, deactivatedCount: 0 };
    }
  }

  public async getPushReadinessSummary(): Promise<PushReadinessSummary> {
    try {
      const granted = await this.checkNotificationPermission();
      const { storage } = require('../utils/storage');
      const cached = (await storage.getJSON('wsg_current_expo_push_token')) as { token?: string } | null;
      const token = cached?.token || null;

      let easProjectId: string | null = null;
      let androidGoogleServicesConfigured = Platform.OS !== 'android';
      try {
        const Constants = require('expo-constants')?.default;
        easProjectId =
          Constants?.expoConfig?.extra?.eas?.projectId ||
          Constants?.easConfig?.projectId ||
          null;
        if (Platform.OS === 'android') {
          androidGoogleServicesConfigured = Boolean(Constants?.expoConfig?.android?.googleServicesFile);
        }
      } catch {}

      let diagnosticCode = this.lastDiagnosticCode;
      let diagnosticMessage = this.lastDiagnosticMessage;
      if (token) {
        diagnosticCode = 'REGISTERED';
        diagnosticMessage = null;
      } else if (diagnosticCode === 'NONE') {
        if (!granted) {
          diagnosticCode = 'PERMISSION_DENIED';
          diagnosticMessage = 'Android notification permission is not granted.';
        } else if (Platform.OS === 'android' && !androidGoogleServicesConfigured) {
          diagnosticCode = 'FIREBASE_CONFIG_MISSING';
          diagnosticMessage = 'Firebase Android config (google-services.json / expo.android.googleServicesFile) is not configured for com.sanjuamazing.app.';
        } else if (!easProjectId) {
          diagnosticCode = 'PROJECT_ID_MISSING';
          diagnosticMessage = 'EAS Project ID is missing from app configuration.';
        }
      }

      return {
        permissionStatus: granted ? 'granted' : 'denied',
        hasExpoToken: Boolean(token),
        registeredTokenPrefix: token ? `${token.slice(0, 22)}...` : null,
        diagnosticCode,
        diagnosticMessage,
        easProjectId,
        androidGoogleServicesConfigured,
      };
    } catch {
      return {
        permissionStatus: 'undetermined',
        hasExpoToken: false,
        registeredTokenPrefix: null,
        diagnosticCode: this.lastDiagnosticCode || 'NONE',
        diagnosticMessage: this.lastDiagnosticMessage,
        easProjectId: null,
        androidGoogleServicesConfigured: Platform.OS !== 'android',
      };
    }
  }

  public async triggerCaregiverReadinessTestNotification(
    deviceName?: string
  ): Promise<{ success: boolean; error?: string }> {
    try {
      const granted = await this.checkNotificationPermission();
      if (!granted) {
        return {
          success: false,
          error: 'Notification permission is not enabled on this phone. Enable alerts in Settings first.',
        };
      }
      const Notifications = require('expo-notifications');
      await Notifications.scheduleNotificationAsync({
        content: {
          title: 'TEST READY — WSG-01 Family Safety',
          body: `Notification channel verified for ${deviceName || 'shared WSG-01 devices'}. No real emergency triggered.`,
          sound: 'default',
          data: {
            type: 'WSG01_READINESS_TEST',
            isTest: true,
          },
        },
        trigger: null,
      });
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Unable to trigger local test notification.' };
    }
  }

  public recordPushTicketDiagnostic(ticket: PushTicketDiagnostic): void {
    this.pushTicketDiagnostics = [
      ...this.pushTicketDiagnostics.filter((t) => t.ticketId !== ticket.ticketId),
      ticket,
    ].slice(-50);
  }

  public getPushTicketDiagnostics(): PushTicketDiagnostic[] {
    return [...this.pushTicketDiagnostics];
  }

  /**
   * Fetch Expo push receipts for dispatched ticket IDs and deactivate DeviceNotRegistered tokens.
   */
  public async fetchExpoPushReceipts(
    ticketIds: string[],
    tokenByTicketId?: Record<string, string>
  ): Promise<{ checked: number; errors: Array<{ ticketId: string; error: string }> }> {
    const cleanIds = ticketIds.filter((id) => typeof id === 'string' && id.trim().length > 0);
    if (cleanIds.length === 0) return { checked: 0, errors: [] };

    const resp = await fetch('https://exp.host/--/api/v2/push/getReceipts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ ids: cleanIds }),
    });
    if (!resp.ok) {
      throw new Error(`Expo getReceipts failed with HTTP ${resp.status}`);
    }
    const json: any = await resp.json();
    const receipts = json?.data || {};
    const errors: Array<{ ticketId: string; error: string }> = [];

    for (const id of cleanIds) {
      const rec = receipts[id];
      if (!rec) continue;
      const errCode = rec?.details?.error || (rec.status === 'error' ? rec.message || 'EXPO_RECEIPT_ERROR' : undefined);
      this.recordPushTicketDiagnostic({
        ticketId: id,
        status: rec.status === 'ok' ? 'ok' : 'error',
        receiptStatus: rec.status === 'ok' ? 'ok' : 'error',
        errorCode: errCode,
        checkedAtIso: new Date().toISOString(),
      });
      if (rec.status === 'error') {
        errors.push({ ticketId: id, error: String(errCode || 'UNKNOWN') });
        if (errCode === 'DeviceNotRegistered' && tokenByTicketId?.[id]) {
          await this.unregisterInvalidOrExpiredToken(tokenByTicketId[id], 'DeviceNotRegistered');
        }
      }
    }
    return { checked: cleanIds.length, errors };
  }

  public static validateGoogleServicesConfig(
    rawJson: any,
    expectedProjectId: string = 'project-1a27bcbf-5ccc-437c-977',
    expectedPackage: string = 'com.sanjuamazing.app'
  ): { valid: boolean; reason?: string } {
    if (!rawJson || typeof rawJson !== 'object') {
      return { valid: false, reason: 'google-services.json is missing or invalid JSON.' };
    }
    const actualProject = rawJson?.project_info?.project_id;
    if (actualProject !== expectedProjectId) {
      return { valid: false, reason: `Firebase project_id mismatch: expected ${expectedProjectId}, got ${actualProject || 'missing'}.` };
    }
    const clients: any[] = Array.isArray(rawJson?.client) ? rawJson.client : [];
    const hasPkg = clients.some((c) => c?.client_info?.android_client_info?.package_name === expectedPackage);
    if (!hasPkg) {
      return { valid: false, reason: `Android package ${expectedPackage} not found in google-services.json.` };
    }
    return { valid: true };
  }
}

export const EmergencyPushService = new EmergencyPushServiceClass();

export type PushRegistrationFailureCode =
  | 'NONE'
  | 'REGISTERED'
  | 'PERMISSION_DENIED'
  | 'FIREBASE_CONFIG_MISSING'
  | 'PROJECT_ID_MISSING'
  | 'TOKEN_ACQUISITION_FAILED'
  | 'UNAUTHENTICATED'
  | 'SUPABASE_UPSERT_FAILED'
  | 'WEB_UNSUPPORTED';

export interface PushReadinessSummary {
  permissionStatus: string;
  hasExpoToken: boolean;
  registeredTokenPrefix: string | null;
  diagnosticCode?: PushRegistrationFailureCode;
  diagnosticMessage?: string | null;
  easProjectId?: string | null;
  androidGoogleServicesConfigured?: boolean;
}

export interface HandsetDeliveryReceipt {
  eventId: string;
  deviceId: string;
  stage: 'handset_received';
  channel: string;
  receivedAtIso: string;
}

export interface PushTicketDiagnostic {
  ticketId: string;
  status: 'ok' | 'error';
  receiptStatus?: 'pending' | 'ok' | 'error';
  errorCode?: string;
  checkedAtIso: string;
}

