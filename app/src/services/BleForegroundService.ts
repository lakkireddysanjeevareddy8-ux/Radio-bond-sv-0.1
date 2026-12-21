import { Platform, NativeModules } from 'react-native';
import { logger } from '../utils/logger';

const WSGForegroundService = NativeModules?.WSGForegroundService;

class BleForegroundServiceClass {
  public static readonly CHANNEL_ID = 'ble_background_monitoring';
  public static readonly CHANNEL_NAME = 'Safety Guardian Background Service';
  public static readonly NOTIFICATION_ID = 'wsg_ble_foreground_service';

  private isChannelInitialized: boolean = false;
  private currentDeviceName: string = '';
  private isForegroundActive: boolean = false;
  private lastStatusText: string = '';
  private lastReconnectingState: boolean | null = null;

  /**
   * Initializes the dedicated Android low-importance notification channel
   * used exclusively for the silent, non-intrusive ongoing foreground service notification.
   */
  public async initChannel(): Promise<void> {
    if (this.isChannelInitialized || Platform.OS !== 'android') return;

    try {
      const Notifications = require('expo-notifications');
      await Notifications.setNotificationChannelAsync(BleForegroundServiceClass.CHANNEL_ID, {
        name: BleForegroundServiceClass.CHANNEL_NAME,
        importance: Notifications.AndroidImportance.LOW,
        sound: null,
        enableVibrate: false,
        enableLights: false,
        showBadge: false,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
      });
      this.isChannelInitialized = true;
      logger.info('BLE_FG', 'Foreground notification channel initialized');
    } catch (e: any) {
      logger.warn('BLE_FG', `Could not initialize foreground channel: ${e?.message}`);
    }
  }

  /**
   * Starts or updates the genuine connectedDevice Android foreground service.
   * If the native module is compiled into the APK, triggers ServiceCompat.startForeground().
   * Otherwise falls back to expo-notifications ongoing persistent notification.
   */
  public async startForegroundNotification(deviceName: string): Promise<void> {
    if (Platform.OS !== 'android') return;

    this.currentDeviceName = deviceName || 'Washroom Safety Guardian';
    const statusText = `Connected to ${this.currentDeviceName} — 24/7 safety monitoring active`;

    // 1. Genuine native Android connectedDevice service (only mark active after native start succeeds)
    if (WSGForegroundService && typeof WSGForegroundService.startService === 'function') {
      try {
        await WSGForegroundService.startService(this.currentDeviceName, statusText);
        this.isForegroundActive = true;
        this.lastStatusText = statusText;
        this.lastReconnectingState = false;
        logger.info('BLE_FG', `Native connectedDevice foreground service started for ${this.currentDeviceName}`);
        return;
      } catch (nativeErr: any) {
        logger.warn('BLE_FG', `Native foreground service start error, falling back to notification: ${nativeErr?.message}`);
      }
    }

    // 2. Fallback via expo-notifications (strictly silent)
    try {
      await this.initChannel();
      const Notifications = require('expo-notifications');

      await Notifications.scheduleNotificationAsync({
        identifier: BleForegroundServiceClass.NOTIFICATION_ID,
        content: {
          title: 'Washroom Safety Active',
          body: statusText,
          sticky: true,
          autoDismiss: false,
          sound: null,
          vibrate: [],
          channelId: BleForegroundServiceClass.CHANNEL_ID,
          priority: Notifications.AndroidNotificationPriority.LOW,
          color: '#0EA5E9',
        },
        trigger: null,
      });

      this.isForegroundActive = true;
      this.lastStatusText = statusText;
      this.lastReconnectingState = false;
      logger.info('BLE_FG', `Active persistent notification posted for ${this.currentDeviceName}`);
    } catch (e: any) {
      this.isForegroundActive = false;
      logger.warn('BLE_FG', `Could not schedule foreground notification: ${e?.message}`);
    }
  }

  /**
   * Updates notification content during reconnect loop silently without alert chime.
   * Deduplicated so identical states do not cause spam.
   */
  public async updateForegroundNotification(deviceName: string, isReconnecting: boolean): Promise<void> {
    if (Platform.OS !== 'android' || !this.isForegroundActive) return;

    this.currentDeviceName = deviceName || this.currentDeviceName || 'Washroom Safety Guardian';
    const statusText = isReconnecting
      ? `Reconnecting to ${this.currentDeviceName}...`
      : `Connected to ${this.currentDeviceName} — 24/7 safety monitoring active`;

    if (this.lastStatusText === statusText && this.lastReconnectingState === isReconnecting) {
      // Deduplicated: avoid redundant notification posts
      return;
    }
    this.lastStatusText = statusText;
    this.lastReconnectingState = isReconnecting;

    // 1. Genuine native Android connectedDevice service update
    if (WSGForegroundService && typeof WSGForegroundService.updateStatus === 'function') {
      try {
        await WSGForegroundService.updateStatus(this.currentDeviceName, statusText, !isReconnecting);
        return;
      } catch (nativeErr) {
        // Fall back to notification update
      }
    }

    // 2. Fallback via expo-notifications (strictly silent)
    try {
      await this.initChannel();
      const Notifications = require('expo-notifications');

      await Notifications.scheduleNotificationAsync({
        identifier: BleForegroundServiceClass.NOTIFICATION_ID,
        content: {
          title: 'Washroom Safety Guardian',
          body: statusText,
          sticky: true,
          autoDismiss: false,
          sound: null,
          vibrate: [],
          channelId: BleForegroundServiceClass.CHANNEL_ID,
          priority: Notifications.AndroidNotificationPriority.LOW,
          color: '#0EA5E9',
        },
        trigger: null,
      });
    } catch (e: any) {
      logger.warn('BLE_FG', `Could not update foreground notification: ${e?.message}`);
    }
  }

  /**
   * Dismisses the persistent ongoing notification and stops foreground service.
   */
  public async stopForegroundNotification(): Promise<void> {
    if (Platform.OS !== 'android') return;

    this.isForegroundActive = false;

    // 1. Genuine native Android connectedDevice service stop
    if (WSGForegroundService && typeof WSGForegroundService.stopService === 'function') {
      try {
        await WSGForegroundService.stopService();
        logger.info('BLE_FG', 'Native connectedDevice foreground service stopped');
      } catch (nativeErr: any) {
        logger.warn('BLE_FG', `Native foreground service stop error: ${nativeErr?.message}`);
      }
    }

    // 2. Fallback via expo-notifications dismiss
    try {
      const Notifications = require('expo-notifications');
      await Notifications.dismissNotificationAsync(BleForegroundServiceClass.NOTIFICATION_ID);
      logger.info('BLE_FG', 'Foreground persistent notification dismissed');
    } catch (e: any) {
      logger.warn('BLE_FG', `Could not dismiss foreground notification: ${e?.message}`);
    }
  }
}

export const BleForegroundService = new BleForegroundServiceClass();


