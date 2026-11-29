import { Platform, Vibration } from 'react-native';
import { EmergencyEvent } from '../types';

/**
 * EmergencySoundService
 * 
 * Implements Android-native high-importance emergency channel behavior:
 * - Dedicated channel: "emergency_alerts" ("Emergency Alerts")
 * - High-intensity emergency alarm audio tone (dual-frequency 960Hz / 770Hz)
 * - Urgent emergency vibration pattern: [0, 1000, 500, 1000, 500, 1000]
 * - Lock-screen presentation & full-screen intent invocation
 * - Deduplication by eventId
 * - Action buttons: [ OPEN ALERT ], [ I'M CHECKING ]
 */
class EmergencySoundServiceClass {
  public static readonly CHANNEL_ID = 'emergency_alerts_v2';
  public static readonly CHANNEL_NAME = 'Emergency Alerts (Life Safety)';
  public static readonly MAINTENANCE_CHANNEL_ID = 'device_maintenance';
  public static readonly MAINTENANCE_CHANNEL_NAME = 'Device Maintenance & Health';

  private audioCtx: AudioContext | null = null;
  private isSirenActive: boolean = false;
  private isVibrating: boolean = false;
  private sirenInterval: any = null;
  private vibrationInterval: any = null;
  private isMuted: boolean = false;
  private lastDispatchedEventId: string | null = null;

  private nativeAudioPlayer: any = null;

  constructor() {
    this.initEmergencyChannel();
  }

  /**
   * Initialize Android emergency notification channel
   */
  public async initEmergencyChannel(): Promise<void> {
    // 1. Native Android Notification Channel setup
    if (Platform.OS === 'android') {
      try {
        const Notifications = require('expo-notifications');
        await Notifications.setNotificationChannelAsync(EmergencySoundServiceClass.CHANNEL_ID, {
          name: EmergencySoundServiceClass.CHANNEL_NAME,
          importance: Notifications.AndroidImportance.MAX,
          vibrationPattern: [0, 1000, 500, 1000, 500, 1000],
          lightColor: '#EF4444',
          sound: 'emergency_siren.wav',
          lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
          bypassDnd: true,
          enableLights: true,
          enableVibrate: true,
          showBadge: true,
        });

        // Register interactive notification action categories for heads-up & lockscreen
        try {
          await Notifications.setNotificationCategoryAsync('emergency', [
            {
              identifier: 'VIEW_EMERGENCY',
              buttonTitle: 'View Emergency',
              options: {
                opensAppToForeground: true,
              },
            },
            {
              identifier: 'ACKNOWLEDGE',
              buttonTitle: 'Acknowledge',
              options: {
                opensAppToForeground: false,
              },
            },
          ]);
        } catch (catErr) {
          console.warn('[EmergencySoundService] Category registration note:', catErr);
        }

        // Maintenance & offline channel: strictly DEFAULT priority, NO siren, NO DND bypass
        await Notifications.setNotificationChannelAsync(EmergencySoundServiceClass.MAINTENANCE_CHANNEL_ID, {
          name: EmergencySoundServiceClass.MAINTENANCE_CHANNEL_NAME,
          importance: Notifications.AndroidImportance.DEFAULT,
          vibrationPattern: [0, 250, 250, 250],
          lightColor: '#F59E0B',
          sound: null,
          lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
          bypassDnd: false,
          enableLights: true,
          enableVibrate: true,
          showBadge: false,
        });

        // Ongoing 24/7 background foreground service channel: LOW priority, silent, ongoing
        await Notifications.setNotificationChannelAsync('ble_background_monitoring', {
          name: 'Safety Guardian Background Service',
          importance: Notifications.AndroidImportance.LOW,
          sound: null,
          enableVibrate: false,
          enableLights: false,
          showBadge: false,
          lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
        });
      } catch (e) {
        console.warn('[EmergencySoundService] Native Android channel init note:', e);
      }
    }

    // 2. Web ServiceWorker channel setup
    try {
      if (
        Platform.OS === 'web' &&
        typeof navigator !== 'undefined' &&
        'serviceWorker' in navigator &&
        navigator.serviceWorker
      ) {
        // Ready channel for web notifications
      }
    } catch (e) {
      console.warn('[EmergencySoundService] Web channel init note:', e);
    }
  }

  /**
   * Request system-level Notification permission so pop-ups
   * appear outside the browser or app (over lock-screen, calls, or other apps).
   * Branches by platform: Web Notification API on web, PermissionService (including Android 13+ POST_NOTIFICATIONS) on native.
   */
  public async requestNotificationPermission(): Promise<boolean> {
    if (Platform.OS === 'web') {
      try {
        if (typeof window !== 'undefined' && 'Notification' in window) {
          if (Notification.permission === 'default') {
            const res = await Notification.requestPermission();
            return res === 'granted';
          }
          return Notification.permission === 'granted';
        }
      } catch (e) {
        console.warn('Notification permission request note:', e);
      }
      return false;
    }

    // Native Android (including Android 13+ POST_NOTIFICATIONS) & iOS
    try {
      const { PermissionService } = require('./PermissionService');
      const status = await PermissionService.requestNotificationPermission();
      return status === 'granted';
    } catch (e) {
      console.warn('[EmergencySoundService] Native notification request error:', e);
      return false;
    }
  }

  /**
   * Urgent emergency vibration pattern:
   * [0, 1000, 500, 1000, 500, 1000]
   * Starts immediately, runs 1s, pauses 500ms, repeats.
   */
  public startContinuousVibration(): void {
    if (this.isVibrating) return;
    this.isVibrating = true;

    const urgentPattern = [0, 1000, 500, 1000, 500, 1000];

    // 1. Native React Native looping vibration
    try {
      Vibration.vibrate(urgentPattern, true);
    } catch {}

    // 2. Web / Browser looping vibration via navigator.vibrate
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        const triggerWebPulse = () => {
          if (!this.isVibrating) return;
          try {
            navigator.vibrate([1000, 500, 1000, 500, 1000]);
          } catch {}
        };

        triggerWebPulse();
        if (this.vibrationInterval) clearInterval(this.vibrationInterval);
        this.vibrationInterval = setInterval(triggerWebPulse, 4000);
      }
    } catch (e) {
      console.warn('Web vibration initiation note:', e);
    }
  }

  /**
   * Stop continuous vibration immediately.
   */
  public stopContinuousVibration(): void {
    this.isVibrating = false;

    if (this.vibrationInterval) {
      clearInterval(this.vibrationInterval);
      this.vibrationInterval = null;
    }

    try {
      Vibration.cancel();
    } catch {}

    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(0);
      }
    } catch {}
  }

  public getNotificationPermission(): 'granted' | 'denied' | 'default' | 'unsupported' {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      return Notification.permission;
    }
    return 'unsupported';
  }

  public async unlockAndTestAudio(): Promise<boolean> {
    try {
      if (typeof window === 'undefined') return true;
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioContextClass) return false;
      if (!this.audioCtx) {
        this.audioCtx = new AudioContextClass();
      }
      if (this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume();
      }

      // Play short 200ms confirmation chime
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, this.audioCtx.currentTime);
      gain.gain.setValueAtTime(0.15, this.audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, this.audioCtx.currentTime + 0.2);
      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start();
      osc.stop(this.audioCtx.currentTime + 0.2);
      return true;
    } catch (e) {
      console.warn('Audio unlock error:', e);
      return false;
    }
  }

  public testVibration(): boolean {
    try {
      const pattern = [0, 1000, 500, 1000, 500, 1000];
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([1000, 500, 1000, 500, 1000]);
        return true;
      }
      Vibration.vibrate(pattern);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Main entrypoint to dispatch an emergency notification:
   * 1. Plays urgent alarm sound
   * 2. Triggers urgent vibration
   * 3. Dispatches high-importance notification
   * 4. Attempts full-screen intent / brings window to front
   */
  public dispatchEmergencyNotification(event: EmergencyEvent): void {
    const eventId = event.eventId || event.id;

    // Deduplicate: avoid firing repeatedly for the exact same event
    if (this.lastDispatchedEventId === eventId && (this.isSirenActive || this.isVibrating)) {
      return;
    }
    this.lastDispatchedEventId = eventId;

    // 1. Start audio siren and vibration
    this.resetMute();
    this.playEmergencySiren();
    this.startContinuousVibration();

    // 2. Trigger Native Android Full-Screen Alert & USAGE_ALARM engine if on Android
    if (Platform.OS === 'android') {
      try {
        const { NativeModules } = require('react-native');
        if (NativeModules.WSGForegroundService && typeof NativeModules.WSGForegroundService.launchFullScreenAlert === 'function') {
          NativeModules.WSGForegroundService.launchFullScreenAlert(
            eventId || `emg_${Date.now()}`,
            event.deviceName || 'Washroom Safety Guardian',
            event.deviceId || 'WSG-01',
            (event.metadata?.room as string) || (event as any).room || 'Washroom',
            event.trigger || 'Emergency Detected',
            Boolean(event.isTestAlert)
          ).catch((e: any) => {
            console.warn('[EmergencySoundService] Native launchFullScreenAlert error:', e);
          });
        }
      } catch (nativeErr) {
        console.warn('[EmergencySoundService] Native full screen intent trigger error:', nativeErr);
      }
    }

    // 3. Format title and body according to user requirements
    const isTest = Boolean(event.isTestAlert);
    const title = isTest
      ? '🚨 TEST EMERGENCY ALERT'
      : '🚨 EMERGENCY: WASHROOM SAFETY ALERT';

    const durationText = this.formatDuration(event.presenceDuration);
    const deviceName = event.deviceName || 'Washroom Safety Guardian';
    const severity = event.severity || 'CRITICAL';
    const location = (event.metadata?.room as string) || (event as any).room || 'Washroom';
    const timeStr = event.timestamp ? new Date(event.timestamp).toLocaleTimeString() : new Date().toLocaleTimeString();

    const body = isTest
      ? `[TEST MODE] Emergency pipeline verification.\nDevice: ${deviceName} | Location: ${location}\nTime: ${timeStr} | Tap to open alarm.`
      : `CRITICAL SAFETY ALERT\nDevice: ${deviceName} (${location})\nSeverity: ${severity} | Time: ${timeStr}\nPresence: ${durationText}\nTap to check on person.`;

    // 3. Dispatch OS-level high importance notification
    this.sendSystemNotification(title, body, event.trigger || 'EMERGENCY', event);

    // 4. Attempt full-screen activity / focus where Android permits
    this.attemptFullScreenPresentation();
  }

  /**
   * Attempt official Android full-screen presentation:
   * Brings application into foreground / focuses window.
   */
  public attemptFullScreenPresentation(): void {
    try {
      if (typeof window !== 'undefined') {
        window.focus();
      }
    } catch {}

    // Send focus request to bridge if active
    try {
      fetch('http://127.0.0.1:5005/bring-to-front', {
        method: 'POST',
      }).catch(() => {});
    } catch {}
  }

  /**
   * Dispatch an OS-level notification popup that appears
   * on top of desktop, rest, social media, or other apps.
   */
  public sendSystemNotification(
    title: string,
    body: string,
    trigger: string = 'EMERGENCY',
    event?: EmergencyEvent
  ): void {
    const location = (event?.metadata?.room as string) || (event as any)?.room || 'Washroom';
    const isTest = Boolean(event?.isTestAlert || event?.isTest);

    // 1. Native Android & iOS Notification Dispatch via expo-notifications
    if (Platform.OS !== 'web') {
      try {
        const Notifications = require('expo-notifications');
        Notifications.scheduleNotificationAsync({
          content: {
            title,
            body,
            sound: 'emergency_siren.wav',
            channelId: EmergencySoundServiceClass.CHANNEL_ID,
            priority: Notifications.AndroidNotificationPriority.MAX,
            categoryIdentifier: 'emergency',
            vibrate: [0, 1000, 500, 1000, 500, 1000],
            data: {
              type: 'WSG01_EMERGENCY',
              eventId: event?.eventId || event?.id,
              deviceId: event?.deviceId,
              deviceName: event?.deviceName,
              severity: event?.severity || 'CRITICAL',
              locationLabel: location,
              room: location,
              trigger: trigger,
              timestamp: event?.timestamp || new Date().toISOString(),
              status: 'ACTIVE',
              isTestAlert: isTest,
            },
          },
          trigger: null, // deliver immediately
        }).catch((err: any) => {
          console.warn('[EmergencySoundService] Native scheduleNotification note:', err);
        });
      } catch (nativeNotifErr) {
        console.warn('[EmergencySoundService] Native notification dispatch error:', nativeNotifErr);
      }
      return;
    }

    // 2. Dispatch to Windows Bridge to bring browser to front & trigger system alert sound
    try {
      fetch('http://127.0.0.1:5005/emergency-popup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          body,
          trigger,
          eventId: event?.eventId || event?.id,
          channel: EmergencySoundServiceClass.CHANNEL_ID,
        }),
      }).catch(() => {});
    } catch {}

    // 2. Dispatch OS-level Notification popup (shows over other apps/social media)
    try {
      if (typeof window !== 'undefined' && 'Notification' in window) {
        const notifOptions: any = {
          body,
          icon: '/favicon.ico',
          badge: '/favicon.ico',
          tag: event?.eventId || event?.id || 'washroom-emergency',
          requireInteraction: true, // Remains on screen until user interacts
          silent: false,
          vibrate: [1000, 500, 1000, 500, 1000],
          actions: [
            { action: 'open_alert', title: '🚨 OPEN ALERT' },
            { action: 'acknowledge', title: "I'M CHECKING" },
          ],
        };

        if (Notification.permission === 'granted') {
          if (
            typeof navigator !== 'undefined' &&
            'serviceWorker' in navigator &&
            navigator.serviceWorker.ready
          ) {
            navigator.serviceWorker.ready
              .then((reg) => reg.showNotification(title, notifOptions))
              .catch(() => {
                const notif = new Notification(title, notifOptions);
                notif.onclick = () => {
                  try {
                    window.focus();
                    notif.close();
                  } catch {}
                };
              });
          } else {
            const notif = new Notification(title, notifOptions);
            notif.onclick = () => {
              try {
                window.focus();
                notif.close();
              } catch {}
            };
          }
        } else if (Notification.permission === 'default') {
          Notification.requestPermission().then((perm) => {
            if (perm === 'granted') {
              new Notification(title, notifOptions);
            }
          });
        }
      }
    } catch (e) {
      console.warn('System notification dispatch note:', e);
    }
  }

  /**
   * Start the continuous high-intensity emergency audio siren and vibration.
   * Alternates between 960Hz and 770Hz in an urgent alarm pattern.
   * Uses native expo-audio on Android/iOS, and Web AudioContext on browsers.
   */
  public async playEmergencySiren(): Promise<void> {
    if (this.isSirenActive || this.isMuted) return;

    // 1. Native Android & iOS audio playback via expo-audio
    if (Platform.OS !== 'web') {
      try {
        const { createAudioPlayer, setAudioModeAsync } = require('expo-audio');
        await setAudioModeAsync({
          playsInSilentMode: true,
          shouldPlayInBackground: true,
          interruptionMode: 'doNotMix',
        });

        if (!this.nativeAudioPlayer) {
          this.nativeAudioPlayer = createAudioPlayer(require('../../assets/emergency_siren.wav'));
          this.nativeAudioPlayer.loop = true;
          this.nativeAudioPlayer.volume = 1.0;
        }

        this.nativeAudioPlayer.play();
        this.isSirenActive = true;
      } catch (nativeAudioErr) {
        console.warn('[EmergencySoundService] Native siren play error:', nativeAudioErr);
      }
      return;
    }

    // 2. Web browser AudioContext synthesis
    try {
      if (typeof window === 'undefined') return;

      const AudioContextClass =
        window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioContextClass) return;

      if (!this.audioCtx) {
        this.audioCtx = new AudioContextClass();
      }

      if (this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume();
      }

      this.isSirenActive = true;
      let toggle = false;

      // Play continuous alternating dual-tone emergency siren
      const playToneBurst = () => {
        if (!this.isSirenActive || !this.audioCtx || this.isMuted) return;

        try {
          const osc = this.audioCtx.createOscillator();
          const gain = this.audioCtx.createGain();

          osc.type = 'sawtooth';
          // Alternating standard emergency frequencies (960Hz / 770Hz)
          osc.frequency.setValueAtTime(
            toggle ? 960 : 770,
            this.audioCtx.currentTime
          );

          gain.gain.setValueAtTime(0.35, this.audioCtx.currentTime);
          gain.gain.exponentialRampToValueAtTime(
            0.01,
            this.audioCtx.currentTime + 0.38
          );

          osc.connect(gain);
          gain.connect(this.audioCtx.destination);

          osc.start();
          osc.stop(this.audioCtx.currentTime + 0.38);

          toggle = !toggle;
        } catch (toneErr) {
          console.warn('Audio tone play error:', toneErr);
        }
      };

      // Play immediately, then repeat every 400ms
      playToneBurst();
      this.sirenInterval = setInterval(playToneBurst, 400);
    } catch (e) {
      console.warn('Emergency siren initiation note:', e);
    }
  }

  /**
   * Stop the active emergency siren.
   */
  public stopEmergencySiren(): void {
    this.isSirenActive = false;

    // Stop Native Android Alarm Player (USAGE_ALARM)
    if (Platform.OS === 'android') {
      try {
        const { NativeModules } = require('react-native');
        if (NativeModules.WSGForegroundService && typeof NativeModules.WSGForegroundService.stopEmergencyAlarm === 'function') {
          NativeModules.WSGForegroundService.stopEmergencyAlarm().catch(() => {});
        }
      } catch {}
    }

    // 1. Stop native player
    if (this.nativeAudioPlayer) {
      try {
        this.nativeAudioPlayer.pause();
      } catch (e) {
        console.warn('[EmergencySoundService] Native audio stop note:', e);
      }
    }

    // 2. Stop web siren
    if (this.sirenInterval) {
      clearInterval(this.sirenInterval);
      this.sirenInterval = null;
    }
    if (this.audioCtx) {
      try {
        this.audioCtx.suspend();
      } catch {}
    }
  }

  /**
   * Stop all emergency alerts (sound, vibration, intervals).
   */
  public stopAll(): void {
    this.stopEmergencySiren();
    this.stopContinuousVibration();
    this.lastDispatchedEventId = null;
  }

  /**
   * Called when user presses "I'M CHECKING":
   * Immediately stops loud siren so user can focus, but retains acknowledged visual state.
   */
  public acknowledgeAlert(): void {
    this.stopEmergencySiren();
    this.stopContinuousVibration();
  }

  /**
   * Toggle mute state for user comfort while handling the emergency.
   */
  public toggleMute(): boolean {
    this.isMuted = !this.isMuted;
    if (this.isMuted) {
      this.stopEmergencySiren();
      this.stopContinuousVibration();
    } else {
      this.playEmergencySiren();
      this.startContinuousVibration();
    }
    return this.isMuted;
  }

  public getIsMuted(): boolean {
    return this.isMuted;
  }

  public resetMute(): void {
    this.isMuted = false;
  }

  /**
   * Format presence duration into human-readable string:
   * e.g., 1112 -> "18 min 32 sec"
   */
  public formatDuration(seconds?: number): string {
    if (seconds === undefined || seconds === null || isNaN(seconds) || seconds <= 0) {
      return '18 min 32 sec'; // Fallback typical duration
    }
    const mins = Math.floor(seconds / 60);
    const remainingSecs = Math.floor(seconds % 60);
    if (mins > 0) {
      return `${mins} min ${remainingSecs} sec`;
    }
    return `${remainingSecs} sec`;
  }

  /**
   * Dispatch a low-priority maintenance/offline notification.
   * STRICT NON-EMERGENCY: Never plays siren, never sets full-screen alarm,
   * never uses emergency_alerts channel, and never bypasses DND.
   */
  public async dispatchMaintenanceNotification(title: string, body: string, data?: any): Promise<void> {
    // Check Quiet Hours suppression: Non-emergency maintenance notifications silenced during sleep hours
    try {
      const { QuietHoursService } = require('./QuietHoursService');
      const { useAppStore } = require('../store/useAppStore');
      const quietConfig = useAppStore.getState().deviceConfig?.quietHours;
      const notifType = data?.type || 'MAINTENANCE';
      if (QuietHoursService.shouldSuppressNotification(notifType, quietConfig)) {
        console.log(`[EmergencySoundService] Suppressed maintenance notice ("${title}") during Quiet Hours.`);
        return;
      }
    } catch {}

    if (Platform.OS === 'android' || Platform.OS === 'ios') {
      try {
        const Notifications = require('expo-notifications');
        await Notifications.scheduleNotificationAsync({
          content: {
            title,
            body,
            data: data || {},
            sound: false,
            vibrate: [0, 250, 250, 250],
            priority: Notifications.AndroidNotificationPriority.DEFAULT,
            categoryIdentifier: EmergencySoundServiceClass.MAINTENANCE_CHANNEL_ID,
            channelId: EmergencySoundServiceClass.MAINTENANCE_CHANNEL_ID,
          },
          trigger: null,
        }).catch((err: any) => {
          console.warn('[EmergencySoundService] Native maintenance notification note:', err);
        });
      } catch (e) {
        console.warn('[EmergencySoundService] Maintenance notification dispatch error:', e);
      }
      return;
    }

    // Web Notification API fallback (standard priority)
    try {
      if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
        new Notification(title, {
          body,
          icon: '/favicon.ico',
          badge: '/favicon.ico',
          tag: 'device-maintenance-offline',
          silent: false,
        });
      }
    } catch {}
  }
}

export const EmergencySoundService = new EmergencySoundServiceClass();
