jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: { id: 'usr-p6-1', email: 'owner@wsg.test', user_metadata: { full_name: 'Owner' } } }, error: null })),
      getSession: jest.fn(async () => ({ data: { session: { access_token: 'jwt-p6', expires_at: 9999999999 } }, error: null })),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
      signOut: jest.fn(async () => ({ error: null })),
    },
    rpc: jest.fn(async () => ({ data: { success: true }, error: null })),
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      in: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      upsert: jest.fn().mockResolvedValue({ error: null }),
      insert: jest.fn().mockResolvedValue({ error: null }),
      update: jest.fn().mockReturnThis(),
      maybeSingle: jest.fn().mockResolvedValue({ data: { id: '11111111-1111-4111-8111-111111111111' }, error: null }),
    })),
  },
}));

declare const __dirname: string;
const fs = require('fs');
const path = require('path');
import { NativeModules, Platform } from 'react-native';
import { PendingAckQueueService } from '../PendingAckQueueService';
import { MonitoringReadinessService } from '../MonitoringReadinessService';
import { EmergencyPushService } from '../EmergencyPushService';
import { EmergencySoundService } from '../EmergencySoundService';
import { PermissionService } from '../PermissionService';
import { ConnectionManager } from '../ConnectionManager';
import { useAppStore } from '../../store/useAppStore';
import { supabase } from '../supabaseClient';

const { applyWSGManifestMods, registerWSGForegroundPackage } = require('../../../plugins/withWSGForegroundService');

describe('Phase 6: Native Android Background, Lock-Screen Alert, Offline Ack & Readiness', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    EmergencyPushService.clearDeduplicationCache();
    EmergencySoundService.stopAll();
    ConnectionManager.resetForTesting();
    useAppStore.setState({
      user: { id: 'usr-p6-1', email: 'owner@wsg.test' } as any,
      supabaseStatus: 'CONNECTED',
      bluetoothStatus: 'CONNECTED',
      esp32CloudStatus: 'CONNECTED',
      isOnline: true,
    });
    (Platform as any).OS = 'android';
  });

  test('1. PendingAckQueueService distinguishes offline PENDING_SYNC vs SYNCED vs AUTH_EXPIRED vs UNAUTHORIZED_FORBIDDEN', async () => {
    await PendingAckQueueService.clearForUser('usr-p6-1');

    // Simulate transient offline failure on backend RPC
    (supabase.auth.getUser as jest.Mock).mockResolvedValue({
      data: { user: { id: 'usr-p6-1', email: 'owner@wsg.test' } },
      error: null,
    });
    (supabase.rpc as jest.Mock).mockRejectedValueOnce(new Error('Network request failed'));

    const offlineRes = await PendingAckQueueService.submitOrQueueAck(
      '11111111-1111-4111-8111-111111111111',
      'WSG-01-A',
      'responding'
    );
    expect(offlineRes.syncStatus).toBe('PENDING_SYNC');

    const queued = await PendingAckQueueService.getQueue('usr-p6-1');
    expect(queued.length).toBe(1);
    expect(queued[0].syncStatus).toBe('PENDING_SYNC');

    // Now network returns -> flushPending succeeds cleanly and empties queue
    (supabase.rpc as jest.Mock).mockResolvedValueOnce({ data: { success: true }, error: null });
    const flushed = await PendingAckQueueService.flushPending('usr-p6-1');
    expect(flushed.syncedCount).toBe(1);
    expect(flushed.remainingCount).toBe(0);

    // Revoked caregiver (SQLSTATE 42501) -> UNAUTHORIZED_FORBIDDEN and MUST NOT remain queued for retries
    (supabase.rpc as jest.Mock).mockResolvedValueOnce({
      data: null,
      error: { code: '42501', message: 'FORBIDDEN: Only device owners or responder-role caregivers can acknowledge emergencies' },
    });
    const forbiddenRes = await PendingAckQueueService.submitOrQueueAck(
      '22222222-2222-4222-8222-222222222222',
      'WSG-01-A',
      'responding'
    );
    expect(forbiddenRes.syncStatus).toBe('UNAUTHORIZED_FORBIDDEN');
    expect((await PendingAckQueueService.getQueue('usr-p6-1')).length).toBe(0);

    // Expired session -> AUTH_EXPIRED cleanly
    (supabase.auth.getUser as jest.Mock).mockResolvedValueOnce({ data: { user: null }, error: { message: 'JWT expired' } });
    useAppStore.setState({ user: null });
    const expiredRes = await PendingAckQueueService.submitOrQueueAck(
      '33333333-3333-4333-8333-333333333333',
      'WSG-01-A',
      'responding'
    );
    expect(expiredRes.syncStatus).toBe('AUTH_EXPIRED');
  });

  test('2. MonitoringReadinessService NEVER reports READY when a mandatory check fails and reports DEGRADED when optional FSI/battery restricted', async () => {
    jest.spyOn(PermissionService, 'checkNotificationPermission').mockResolvedValue('granted');
    jest.spyOn(PermissionService, 'checkBluetoothPermission').mockResolvedValue('granted');
    jest.spyOn(EmergencyPushService, 'getPushReadinessSummary').mockResolvedValue({
      permissionStatus: 'granted',
      hasExpoToken: true,
      registeredTokenPrefix: 'ExponentPushToken[P6...',
    });
    jest.spyOn(ConnectionManager, 'getDiagnostics').mockReturnValue({
      bleState: 'connected',
      gadgetWifiState: 'connected',
      gadgetCloudState: 'connected',
      phoneInternetState: 'connected',
      monitoringReadiness: 'ready',
      lastBleSuccessAt: Date.now(),
      lastCloudHeartbeatAt: Date.now(),
      bleRssi: -55,
      reconnectAttempts: 0,
      lastCommandRttMs: 32,
      lastWifiFailureReason: null,
      firmwareVersion: null,
      protocolVersion: 1,
      protocolCompatible: true,
    });

    const RN = require('react-native');
    if (!RN.NativeModules) RN.NativeModules = {};
    RN.NativeModules.WSGForegroundService = {
      getReadinessMetrics: jest.fn(async () => ({
        serviceRunning: true,
        nativeBleState: 'STANDBY',
        emergencyChannelImportance: 5,
        emergencyChannelBlocked: false,
        canUseFullScreenIntent: false, // Android 14+ restricted optional permission
        ignoringBatteryOptimizations: false,
        lastRecoveryReason: 'boot_completed',
      })),
    };

    // Optional capabilities restricted -> MUST be DEGRADED, NOT READY
    const degraded = await MonitoringReadinessService.evaluateReadiness();
    expect(degraded.overallStatus).toBe('DEGRADED');
    expect(degraded.forceStopNote).toMatch(/force-stopping/i);

    // Mandatory capability failing (e.g. FGS not running or channel blocked) -> MUST be NOT_READY
    RN.NativeModules.WSGForegroundService.getReadinessMetrics.mockResolvedValueOnce({
      serviceRunning: false,
      emergencyChannelImportance: 0,
      emergencyChannelBlocked: true,
      canUseFullScreenIntent: true,
      ignoringBatteryOptimizations: true,
    });
    const notReady = await MonitoringReadinessService.evaluateReadiness();
    expect(notReady.overallStatus).toBe('NOT_READY');

    // All 9 passing -> READY
    RN.NativeModules.WSGForegroundService.getReadinessMetrics.mockResolvedValueOnce({
      serviceRunning: true,
      nativeBleState: 'CONNECTED',
      emergencyChannelImportance: 4,
      emergencyChannelBlocked: false,
      canUseFullScreenIntent: true,
      ignoringBatteryOptimizations: true,
    });
    const ready = await MonitoringReadinessService.evaluateReadiness();
    expect(ready.overallStatus).toBe('READY');
    expect(ready.readyCount).toBe(9);
  });

  test('3. EmergencyPushService rejects resolved/expired events, deduplicates BLE+cloud, and syncs native dedup marker', () => {
    const dispatchSpy = jest.spyOn(EmergencySoundService, 'dispatchEmergencyNotification').mockImplementation(() => {});
    const markNative = jest.fn(async () => true);
    const RN = require('react-native');
    if (!RN.NativeModules) RN.NativeModules = {};
    RN.NativeModules.WSGForegroundService = { markEventProcessedNative: markNative };

    // Resolved status MUST be ignored
    const closedAccepted = EmergencyPushService.handleIncomingPush({
      type: 'WSG01_EMERGENCY',
      eventId: 'evt-closed-1',
      status: 'resolved',
      timestamp: new Date().toISOString(),
    });
    expect(closedAccepted).toBe(false);
    expect(markNative).toHaveBeenCalledWith('evt-closed-1', true);

    // Expired > 30m push MUST be rejected
    const expiredAccepted = EmergencyPushService.handleIncomingPush({
      type: 'WSG01_EMERGENCY',
      eventId: 'evt-expired-1',
      status: 'active',
      timestamp: new Date(Date.now() - 45 * 60 * 1000).toISOString(),
    });
    expect(expiredAccepted).toBe(false);

    // Fresh active push succeeds ONCE and deduplicates second arrival
    const first = EmergencyPushService.handleIncomingPush({
      type: 'WSG01_EMERGENCY',
      eventId: 'evt-live-1',
      status: 'active',
      deviceId: 'WSG-P6',
      timestamp: new Date().toISOString(),
    });
    const dup = EmergencyPushService.handleIncomingPush({
      type: 'WSG01_EMERGENCY',
      eventId: 'evt-live-1',
      status: 'active',
      deviceId: 'WSG-P6',
      timestamp: new Date().toISOString(),
    });
    expect(first).toBe(true);
    expect(dup).toBe(false);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    expect(markNative).toHaveBeenCalledWith('evt-live-1', false);
  });

  test('4. Expo Config Plugin idempotently declares connectedDevice service, receivers, activities & Kotlin classes contain no service_role secrets', () => {
    const baseManifest: any = {
      'uses-permission': [],
      application: [
        {
          activity: [{ $: { 'android:name': '.MainActivity' } }],
        },
      ],
    };

    const once = applyWSGManifestMods(JSON.parse(JSON.stringify(baseManifest)));
    const twice = applyWSGManifestMods(JSON.parse(JSON.stringify(once)));
    expect(twice).toEqual(once);

    const appNode = twice.application[0];
    expect(appNode.service.some((s: any) => s.$['android:foregroundServiceType'] === 'connectedDevice')).toBe(true);
    expect(appNode.receiver.some((r: any) => r.$['android:name'] === '.WSGBootReceiver')).toBe(true);
    expect(appNode.receiver.some((r: any) => r.$['android:name'] === '.WSGNotificationActionReceiver')).toBe(true);
    const bootActions = appNode.receiver
      .find((r: any) => r.$['android:name'] === '.WSGBootReceiver')
      ['intent-filter'][0].action.map((a: any) => a.$['android:name']);
    expect(bootActions).toContain('android.intent.action.MY_PACKAGE_REPLACED');
    expect(bootActions).toContain('android.bluetooth.adapter.action.STATE_CHANGED');

    expect(registerWSGForegroundPackage('package com.sanjuamazing.app\nPackageList(this).packages.apply {\n}\n', 'kt')).toContain('add(WSGForegroundPackage())');

    const nativeDir = path.resolve(__dirname, '../../native-android');
    const ktFiles = fs.readdirSync(nativeDir).filter((f: string) => f.endsWith('.kt'));
    expect(ktFiles.length).toBeGreaterThanOrEqual(8);
    for (const f of ktFiles) {
      const content = fs.readFileSync(path.join(nativeDir, f), 'utf8');
      const codeOnly = content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(codeOnly.toLowerCase()).not.toContain('service_role');
      expect(content).not.toContain('sb_secret_');
    }
  });
});
