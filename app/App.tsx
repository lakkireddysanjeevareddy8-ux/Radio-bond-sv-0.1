import React, { useEffect } from 'react';
import { Platform, DeviceEventEmitter } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { AppNavigator } from './src/navigation/AppNavigator';
import { EmergencyScreen } from './src/screens/EmergencyScreen';
import { DeviceErrorBanner } from './src/components/DeviceErrorBanner';
import { ErrorBoundary } from './src/components/ErrorBoundary';
import { setupGlobalErrorHandlers } from './src/utils/setupGlobalErrorHandlers';
import { logger } from './src/utils/logger';
import { deviceService } from './src/services/DeviceCommunicationService';
import { useAppStore } from './src/store/useAppStore';
import { useDeviceStore } from './src/store/useDeviceStore';
import { useConnectionStore } from './src/store/useConnectionStore';
import { useContactStore } from './src/store/useContactStore';
import { EmergencySoundService } from './src/services/EmergencySoundService';
import { EmergencyPushService } from './src/services/EmergencyPushService';
import { BluetoothService } from './src/services/bluetoothService';

// Initialize global crash & unhandled promise rejection tracking
setupGlobalErrorHandlers();

// Configure foreground notification behavior on native platforms
if (Platform.OS !== 'web') {
  try {
    const Notifications = require('expo-notifications');
    Notifications.setNotificationHandler({
      handleNotification: async (notif: any) => {
        const isEmergency =
          notif?.request?.content?.data?.type === 'WSG01_EMERGENCY' ||
          notif?.request?.content?.categoryIdentifier === 'emergency';
        return {
          shouldShowAlert: true,
          shouldPlaySound: isEmergency,
          shouldSetBadge: true,
          priority: Notifications.AndroidNotificationPriority.MAX,
        };
      },
    });
  } catch (e) {
    console.warn('[App] Notification handler init note:', e);
  }
}

export default function App() {
  const {
    initializeSupabase,
    deviceConfig,
    isSimulatorMode,
    setTelemetry,
    setActiveEmergency,
    setIsOnline,
    setVoicePrompt,
  } = useAppStore();

  useEffect(() => {
    initializeSupabase();
    useDeviceStore.getState().initDeviceStore?.();
    useContactStore.getState().initContactStore?.();

    // Initialize high-importance Android emergency channel and permissions
    EmergencySoundService.initEmergencyChannel();
    EmergencyPushService.setOnEmergencyReceived((event) => {
      setActiveEmergency(event);
    });
    try {
      const { PendingEmergencyQueueService } = require('./src/services/PendingEmergencyQueueService');
      const { PendingAckQueueService } = require('./src/services/PendingAckQueueService');
      Promise.resolve(PendingEmergencyQueueService?.flushPending?.())
        .then(() => PendingAckQueueService?.flushPending?.())
        .catch?.(() => {});
    } catch {}

    // Ensure active BLE Event Characteristic monitoring is running
    const activeBle = BluetoothService.getActiveSession();
    if (activeBle) {
      BluetoothService.startDeviceEventMonitoring(activeBle);
    }

    // Native notification listeners for foreground delivery, background taps, and cold starts
    let notifSub: any;
    let responseSub: any;

    if (Platform.OS !== 'web') {
      try {
        const Notifications = require('expo-notifications');

        // 1. Foreground notification delivery listener
        notifSub = Notifications.addNotificationReceivedListener((notification: any) => {
          const data = notification?.request?.content?.data;
          if (data && (data.type === 'WSG01_EMERGENCY' || data.type === 'EMERGENCY')) {
            EmergencyPushService.handleIncomingPush(data);
          }
        });

        // 2. Notification response / action button listener (background, lockscreen, or foreground)
        responseSub = Notifications.addNotificationResponseReceivedListener(async (response: any) => {
          const actionIdentifier = response?.actionIdentifier;
          const data = response?.notification?.request?.content?.data;
          const eventId = data?.eventId || data?.id;
          const deviceId = data?.deviceId;

          if (actionIdentifier === 'ACKNOWLEDGE') {
            console.log('[App] Emergency acknowledged directly from notification action:', eventId);
            if (eventId) {
              await deviceService.acknowledgeEmergency(eventId, deviceId).catch((err: any) => {
                console.warn('[App] Acknowledge from notification error:', err);
              });
            }
            EmergencySoundService.stopAll();
            return;
          }

          // Tapped notification body or 'VIEW_EMERGENCY' action:
          if (data && (data.type === 'WSG01_EMERGENCY' || data.type === 'EMERGENCY')) {
            EmergencyPushService.handleIncomingPush(data);
          }
        });

        // 3. Cold start from notification tap (app opened from killed state)
        Notifications.getLastNotificationResponseAsync()
          .then((lastResponse: any) => {
            const data = lastResponse?.notification?.request?.content?.data;
            if (data && (data.type === 'WSG01_EMERGENCY' || data.type === 'EMERGENCY')) {
              EmergencyPushService.handleIncomingPush(data);
            }
          })
          .catch(() => {});

        // 4. Native Android service event sync (avoiding competing notification handlers)
        if (Platform.OS === 'android' && DeviceEventEmitter && typeof DeviceEventEmitter.addListener === 'function') {
          const nativeEmgSub = DeviceEventEmitter.addListener('wsgNativeEmergencyReceived', (payload: any) => {
            if (!payload?.eventId) return;
            if (!EmergencyPushService.isEventAlreadyProcessed(payload.eventId)) {
              EmergencyPushService.markEventProcessed(payload.eventId);
              const nativeEmergency = {
                id: payload.eventId,
                eventId: payload.eventId,
                deviceId: payload.deviceId || 'WSG-01',
                deviceName: payload.deviceName || 'Washroom Safety Guardian',
                type: 'EMERGENCY' as const,
                eventType: 'EMERGENCY' as const,
                trigger: payload.trigger || 'BLE_FALL_EMERGENCY',
                severity: 'CRITICAL' as const,
                timestamp: new Date().toISOString(),
                status: 'ACTIVE' as const,
                isTestAlert: Boolean(payload.isTest),
                metadata: { room: payload.location || 'Washroom' },
              };
              try {
                require('./src/services/PendingEmergencyQueueService').PendingEmergencyQueueService
                  ?.recordAndSyncEmergency?.(nativeEmergency)?.catch?.(() => {});
              } catch {}
              setActiveEmergency(nativeEmergency);
            }
          });
          const nativeAckSub = DeviceEventEmitter.addListener('wsgNativeAckResult', () => {
            try {
              require('./src/services/PendingAckQueueService').PendingAckQueueService?.flushPending?.().catch?.(() => {});
            } catch {}
          });
          const origNotifSub = notifSub;
          notifSub = {
            remove: () => {
              origNotifSub?.remove?.();
              nativeEmgSub?.remove?.();
              nativeAckSub?.remove?.();
            },
          };
        }
      } catch (nativeErr) {
        console.warn('[App] Native notification listener setup note:', nativeErr);
      }
    }

    return () => {
      if (notifSub && typeof notifSub.remove === 'function') notifSub.remove();
      if (responseSub && typeof responseSub.remove === 'function') responseSub.remove();
    };
  }, []);

  const connectedDevice = useConnectionStore((s) => s.connectedDevice);
  const activeDeviceId = useDeviceStore((s) => s.activeDeviceId);

  useEffect(() => {
    let voicePromptTimer: any = null;
    if (deviceConfig) {
      deviceService.setCallbacks(
        (telemetry) => {
          setTelemetry(telemetry);
        },
        (event) => {
          setActiveEmergency(event);
        },
        (status) => {
          setIsOnline(status === 'CONNECTED');
        },
        (message) => {
          setVoicePrompt(message);
          if (voicePromptTimer) clearTimeout(voicePromptTimer);
          // Auto clear voice prompt after 5 seconds
          voicePromptTimer = setTimeout(() => setVoicePrompt(null), 5000);
        },
        () => {
          // Emergency resolved / person left
          setActiveEmergency(null);
        }
      );

      if (isSimulatorMode) {
        deviceService.connectToDemoDevice(deviceConfig);
      } else {
        const realTargetId =
          connectedDevice?.id ||
          activeDeviceId ||
          (deviceConfig.deviceId !== 'WSG-000001' ? deviceConfig.deviceId : null);

        if (realTargetId) {
          console.log(`[Supabase Realtime] Subscribing to real hardware device: ${realTargetId}`);
          deviceService.connectToSupabaseDevice(realTargetId);
        }
      }
    }

    return () => {
      if (voicePromptTimer) clearTimeout(voicePromptTimer);
      deviceService.disconnect();
    };
  }, [deviceConfig?.deviceId, connectedDevice?.id, activeDeviceId, isSimulatorMode]);

  return (
    <ErrorBoundary>
      <StatusBar style="auto" />
      <AppNavigator />
      <DeviceErrorBanner />
      <EmergencyScreen />
    </ErrorBoundary>
  );
}
