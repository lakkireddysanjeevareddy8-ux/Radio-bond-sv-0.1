import { DeviceSimulator } from '../simulator/DeviceSimulator';
import { Telemetry, EmergencyEvent, DeviceConfig, SafetyState, DeviceHealth } from '../types';
import { supabase } from './supabaseClient';
import { useAppStore } from '../store/useAppStore';
import { EmergencyPushService } from './EmergencyPushService';
import { logger } from '../utils/logger';

export type ConnectionStatus = 'CONNECTED' | 'DISCONNECTED' | 'CONNECTING';

export class DeviceCommunicationService {
  private simulator: DeviceSimulator | null = null;
  private channel: any = null;
  private status: ConnectionStatus = 'DISCONNECTED';
  private heartbeatTimer: any = null;
  private lastTelemetryTime: number = 0;
  public static readonly FRESH_HEARTBEAT_MS = 6000; // Fresh <= 6s
  public static readonly STALE_HEARTBEAT_MS = 10000; // Stale 6-10s, Unavailable > 10s

  // Hardware Diagnostics & Heartbeat Watchdog
  private currentDeviceId: string = '';
  private lastHealthHeartbeatTime: number = 0;
  private expectedHeartbeatIntervalMs: number = 45 * 1000; // 45s default (30-60s over Wi-Fi)
  private offlineNotificationDispatched: boolean = false;
  
  private onTelemetryUpdate?: (telemetry: Telemetry) => void;
  private onEmergencyEvent?: (event: EmergencyEvent) => void;
  private onEmergencyResolved?: () => void;
  private onStatusChange?: (status: ConnectionStatus) => void;
  private onVoicePrompt?: (message: string) => void;
  private lastConfig?: DeviceConfig;

  constructor() {}

  public setCallbacks(
    onTelemetryUpdate: (telemetry: Telemetry) => void,
    onEmergencyEvent: (event: EmergencyEvent) => void,
    onStatusChange: (status: ConnectionStatus) => void,
    onVoicePrompt: (message: string) => void,
    onEmergencyResolved?: () => void
  ) {
    this.onTelemetryUpdate = onTelemetryUpdate;
    this.onEmergencyEvent = onEmergencyEvent;
    this.onStatusChange = onStatusChange;
    this.onVoicePrompt = onVoicePrompt;
    this.onEmergencyResolved = onEmergencyResolved;

    if (this.simulator) {
      this.simulator.setCallbacks(
        (telemetry) => this.onTelemetryUpdate?.(telemetry),
        (event) => this.onEmergencyEvent?.(event),
        (message) => this.onVoicePrompt?.(message),
        () => this.onEmergencyResolved?.()
      );
    }
  }

  // Demo Simulator Mode
  public connectToDemoDevice(config: DeviceConfig) {
    if (useAppStore.getState().hardwareMode === 'REAL_HARDWARE') {
      console.warn('[DeviceCommunicationService] connectToDemoDevice blocked: Application is in REAL_HARDWARE mode.');
      return;
    }
    this.stopHeartbeatWatchdog();
    this.lastConfig = config;
    if (this.channel) {
      supabase.removeChannel(this.channel);
      this.channel = null;
    }

    if (!this.simulator) {
      this.simulator = new DeviceSimulator(config);
      this.simulator.setCallbacks(
        (telemetry) => this.onTelemetryUpdate?.(telemetry),
        (event) => this.onEmergencyEvent?.(event),
        (message) => this.onVoicePrompt?.(message),
        () => this.onEmergencyResolved?.()
      );
      this.simulator.start();
    } else {
      this.simulator.start();
    }
    
    this.setStatus('CONNECTED');
  }

  // Live Hardware / Supabase Mode
  public async connectToSupabaseDevice(deviceId: string) {
    this.disconnect();
    this.currentDeviceId = deviceId;
    this.setStatus('CONNECTING');
    this.startHeartbeatWatchdog();

    // 1. Fetch most recent telemetry row (if any)
    try {
      const { data: latestTelemetry } = await supabase
        .from('telemetry')
        .select('*')
        .eq('device_id', deviceId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (latestTelemetry) {
        const rowTime = new Date(latestTelemetry.created_at || latestTelemetry.timestamp).getTime();
        if (Date.now() - rowTime < DeviceCommunicationService.STALE_HEARTBEAT_MS) {
          this.handleSupabaseTelemetry(latestTelemetry);
        } else {
          console.log('[Heartbeat] Stored telemetry is older than 15s. Awaiting live broadcast.');
        }
      }
    } catch (err) {
      console.warn('Initial telemetry fetch skipped:', err);
    }

    // 2. Fetch initial device health diagnostic row
    try {
      const { data: healthRow } = await supabase
        .from('device_health')
        .select('*')
        .eq('device_id', deviceId)
        .maybeSingle();

      if (healthRow) {
        this.handleSupabaseHealth(healthRow, true);
      }
    } catch (healthErr) {
      console.warn('Initial device health fetch skipped:', healthErr);
    }

    // 3. Subscribe to Realtime inserts for telemetry, emergencies, and health
    this.channel = supabase
      .channel(`device-live-${deviceId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'telemetry', filter: `device_id=eq.${deviceId}` },
        (payload) => {
          this.handleSupabaseTelemetry(payload.new);
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'emergencies', filter: `device_id=eq.${deviceId}` },
        (payload) => {
          this.handleSupabaseEmergency(payload.new);
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'emergency_events', filter: `device_id=eq.${deviceId}` },
        (payload) => {
          this.handleSupabaseEmergency(payload.new);
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'device_health', filter: `device_id=eq.${deviceId}` },
        (payload) => {
          this.handleSupabaseHealth(payload.new);
        }
      )
      .subscribe((status) => {
        if (status === 'CLOSED' || status === 'CHANNEL_ERROR') {
          try {
            const { useConnectionStore } = require('../store/useConnectionStore');
            if (useConnectionStore.getState().connectedDevice?.connectionType === 'BLE') {
              return;
            }
          } catch {}
          this.setStatus('DISCONNECTED');
        }
      });
  }

  private startHeartbeatWatchdog() {
    this.stopHeartbeatWatchdog();
    this.heartbeatTimer = setInterval(() => {
      // If BLE connection is active, NEVER flip status to DISCONNECTED based on Supabase telemetry timeout
      try {
        const { useConnectionStore } = require('../store/useConnectionStore');
        const { BluetoothService } = require('./bluetoothService');
        const conn = useConnectionStore.getState();
        const bleSession = BluetoothService.getActiveSession();
        if ((conn.status === 'connected' && conn.connectedDevice?.connectionType === 'BLE') || bleSession) {
          return;
        }
      } catch {}

      // 1. Telemetry staleness watchdog: fresh <= 6s, stale 6-10s, unavailable > 10s
      if (this.lastTelemetryTime > 0) {
        const timeDiff = Date.now() - this.lastTelemetryTime;
        if (timeDiff > DeviceCommunicationService.STALE_HEARTBEAT_MS) {
          if (this.status === 'CONNECTED') {
            console.warn('[DeviceCommunicationService] Telemetry unavailable (>10s), marking offline');
          }
          useAppStore.getState().setIsOnline(false);
          useAppStore.getState().setDeviceNotResponding(true);
        } else if (timeDiff > DeviceCommunicationService.FRESH_HEARTBEAT_MS) {
          if (this.status === 'CONNECTED') {
            console.warn('[DeviceCommunicationService] Telemetry heartbeat delayed (stale: 6-10s)');
          }
        }
      }

      // 2. Self-test Heartbeat staleness (3 missed heartbeats = 3 * expectedHeartbeatIntervalMs)
      const timeoutMs = 3 * this.expectedHeartbeatIntervalMs;
      if (this.lastHealthHeartbeatTime > 0 && Date.now() - this.lastHealthHeartbeatTime > timeoutMs) {
        useAppStore.getState().setIsOnline(false);
        useAppStore.getState().setDeviceNotResponding(true);
        if (!this.offlineNotificationDispatched) {
          try {
            const { useConnectionStore } = require('../store/useConnectionStore');
            const { BluetoothService } = require('./bluetoothService');
            const conn = useConnectionStore.getState();
            const bleSession = BluetoothService.getActiveSession();
            if (conn.status === 'connected' || bleSession) {
              return;
            }
          } catch {}

          this.offlineNotificationDispatched = true;
          const minutesOffline = Math.round((Date.now() - this.lastHealthHeartbeatTime) / 60000);
          EmergencyPushService.dispatchLowPriorityOfflineNotification(
            this.currentDeviceId || 'WSG-000001',
            useAppStore.getState().deviceConfig?.deviceName || 'Washroom Safety Guardian',
            minutesOffline
          );
        }
      } else {
        if (this.lastHealthHeartbeatTime > 0) {
          useAppStore.getState().setDeviceNotResponding(false);
        }
      }
    }, 4000);
  }

  private stopHeartbeatWatchdog() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  public async fetchAuthorizedConnectivitySnapshot(deviceId: string): Promise<any | null> {
    if (!deviceId) return null;
    try {
      if (typeof (supabase as any).rpc === 'function') {
        const { data, error } = await (supabase as any).rpc('get_device_connectivity_snapshot', {
          p_device_id: deviceId,
        });
        if (!error && data && !data.error) {
          const hbMs = data.last_heartbeat_at ? Date.parse(data.last_heartbeat_at) : null;
          try {
            const { ConnectionManager } = require('./ConnectionManager');
            ConnectionManager.recordCloudHeartbeat?.(
              hbMs && Number.isFinite(hbMs) ? hbMs : null,
              data.cloud_state
            );
          } catch {}
          return data;
        }
      }
    } catch (err) {
      console.warn('[DeviceCommunicationService] Connectivity snapshot RPC note:', err);
    }
    return null;
  }

  private handleSupabaseHealth(row: any, fromInitialFetch = false) {
    if (!row) return;
    if (row.heartbeat_interval_sec) {
      this.expectedHeartbeatIntervalMs = Number(row.heartbeat_interval_sec) * 1000;
    } else if (row.heartbeat_interval_min) {
      this.expectedHeartbeatIntervalMs = Number(row.heartbeat_interval_min) * 60 * 1000;
    }

    const rawSeen = row.last_seen_at || row.updated_at || null;
    const omitsTimestampFields = !('last_seen_at' in row) && !('updated_at' in row);
    const parsedSeenMs = rawSeen ? Date.parse(rawSeen) : (!fromInitialFetch && omitsTimestampFields ? Date.now() : NaN);
    const hasValidTs = Number.isFinite(parsedSeenMs) && parsedSeenMs > 0;
    const ageMs = hasValidTs ? Math.max(0, Date.now() - parsedSeenMs) : Number.POSITIVE_INFINITY;
    const offlineThresholdMs = Math.max(300_000, 3 * this.expectedHeartbeatIntervalMs);
    const isFresh = hasValidTs && ageMs <= 90_000;
    const isDegraded = hasValidTs && ageMs > 90_000 && ageMs <= offlineThresholdMs;

    let hasActiveBle = false;
    try {
      const { useConnectionStore } = require('../store/useConnectionStore');
      const { BluetoothService } = require('./bluetoothService');
      const conn = useConnectionStore.getState();
      hasActiveBle = (conn.status === 'connected' && conn.connectedDevice?.connectionType === 'BLE') || Boolean(BluetoothService.getActiveSession());
    } catch {}

    if (hasValidTs) {
      this.lastHealthHeartbeatTime = parsedSeenMs;
    }

    try {
      const { ConnectionManager } = require('./ConnectionManager');
      if (!hasValidTs) {
        ConnectionManager.recordCloudHeartbeat?.(null, 'unknown');
      } else if (isFresh) {
        ConnectionManager.recordCloudHeartbeat?.(parsedSeenMs, 'connected');
      } else if (isDegraded) {
        ConnectionManager.recordCloudHeartbeat?.(parsedSeenMs, 'degraded');
      } else {
        ConnectionManager.recordCloudHeartbeat?.(parsedSeenMs, 'disconnected');
      }
    } catch {}

    if (isFresh || isDegraded) {
      this.offlineNotificationDispatched = false;
      useAppStore.getState().setIsOnline(true);
      useAppStore.getState().setEsp32CloudStatus('CONNECTED');
      useAppStore.getState().setDeviceNotResponding(false);
    } else {
      useAppStore.getState().setEsp32CloudStatus('DISCONNECTED');
      if (!hasActiveBle) {
        useAppStore.getState().setIsOnline(false);
        if (hasValidTs) {
          useAppStore.getState().setDeviceNotResponding(true);
        }
      }
    }

    const health: DeviceHealth = {
      deviceId: row.device_id || this.currentDeviceId,
      radarStatus: row.radar_status || 'OK',
      micLevel: Number(row.mic_level ?? 0),
      speakerStatus: row.speaker_status || 'OK',
      wifiStatus: (isFresh || isDegraded) ? (row.wifi_status || 'OFFLINE') : 'OFFLINE',
      bleStatus: row.ble_status || 'IDLE',
      powerSource: row.power_source || 'MAINS',
      batteryPct: Number(row.battery_pct ?? 100),
      isCharging: Boolean(row.is_charging),
      rssi: Number(row.rssi ?? -58),
      heartbeatIntervalMin: Number(row.heartbeat_interval_min ?? 10),
      lastSeenAt: rawSeen || '',
      updatedAt: row.updated_at,
    };
    useAppStore.getState().setDeviceHealth(health);
  }

  private handleSupabaseTelemetry(row: any) {
    if (!row) return;
    this.lastTelemetryTime = Date.now();
    this.offlineNotificationDispatched = false;
    const telemetry: Telemetry = {
      deviceId: row.device_id || row.deviceId || 'ESP32-LIVE',
      timestamp: row.created_at || row.timestamp || new Date().toISOString(),
      presence: Boolean(row.presence),
      movement: Boolean(row.movement),
      stillnessSeconds: Number(row.stillness_seconds ?? row.stillnessSeconds ?? 0),
      state: (row.state as SafetyState) || 'IDLE',
      voiceDetected: Boolean(row.voice_detected ?? row.voiceDetected),
      voiceKeyword: row.voice_keyword || row.voiceKeyword,
      voiceConfidence: row.voice_confidence ?? row.voiceConfidence,
      temperature: row.temperature,
      humidity: row.humidity,
      wifiRSSI: row.wifi_rssi ?? row.wifiRSSI ?? -60,
      uptime: row.uptime ?? 0,
      firmwareVersion: row.firmware_version ?? row.firmwareVersion ?? 'v1.0.0-esp32',
      batteryLevel: row.battery_level ?? row.batteryLevel,
    };
    this.onTelemetryUpdate?.(telemetry);
    this.setStatus('CONNECTED');
  }

  private handleSupabaseEmergency(row: any) {
    if (!row) return;
    const eventId = String(row.id || `emg_${Date.now()}`);

    // Deduplicate against push notifications that arrived first
    try {
      if (EmergencyPushService.isEventAlreadyProcessed(eventId)) {
        logger.info('EMERGENCY', `Skipping already-processed Realtime emergency event: ${eventId}`);
        console.log(`[DeviceCommunicationService] Skipping already-processed emergency event: ${eventId}`);
        return;
      }
      EmergencyPushService.markEventProcessed(eventId);
    } catch {}

    const rawStatus = String(row.status || 'active').toLowerCase();
    let normalizedStatus: any = 'active';
    if (rawStatus === 'acknowledged') normalizedStatus = 'acknowledged';
    else if (rawStatus === 'resolved') normalizedStatus = 'resolved';
    else if (rawStatus === 'cancelled') normalizedStatus = 'cancelled';
    else if (rawStatus === 'escalating') normalizedStatus = 'escalating';
    else if (rawStatus === 'detected') normalizedStatus = 'detected';

    const emergency: EmergencyEvent = {
      id: eventId,
      eventId: eventId,
      ownerUserId: row.owner_user_id,
      deviceId: row.device_id || row.deviceId || 'WSG-000001',
      deviceName: row.device_name || row.deviceName || 'Washroom Safety Guardian',
      type: 'EMERGENCY',
      eventType: 'EMERGENCY',
      trigger: row.trigger || (row.source === 'voice_keyword' ? 'VOICE' : 'OTHER'),
      source: row.source || (row.trigger === 'VOICE' ? 'voice_keyword' : 'manual_device_trigger'),
      severity: (row.severity as any) || 'CRITICAL',
      presenceDuration: Number(row.presence_duration ?? 0),
      keyword: row.keyword,
      confidence: row.confidence,
      timestamp: row.detected_at || row.event_time || row.created_at || row.timestamp || new Date().toISOString(),
      detectedAt: row.detected_at,
      status: normalizedStatus,
      acknowledgedAt: row.acknowledged_at,
      resolvedAt: row.resolved_at,
      locationLat: row.location_lat,
      locationLng: row.location_lng,
      locationAccuracy: row.location_accuracy,
      locationShared: Boolean(row.location_shared),
      metadata: row.metadata || {},
    };

    logger.info('EMERGENCY', `Supabase Realtime emergency event: ${eventId}`, {
      eventId,
      status: normalizedStatus,
      severity: emergency.severity,
      trigger: emergency.trigger,
    });
    console.log(`[event] showing emergency UI: ${eventId}`);
    this.onEmergencyEvent?.(emergency);

    // If event is active / detected, start escalation countdown
    if (normalizedStatus === 'active' || normalizedStatus === 'detected') {
      try {
        const { EscalationEngineService } = require('./EscalationEngineService');
        EscalationEngineService.startEscalation(emergency);
      } catch (escErr) {
        console.warn('[DeviceCommunicationService] Escalation engine error:', escErr);
      }
    }
  }

  /**
   * Create an emergency event explicitly (from real BLE event, local trigger, or test)
   */
  public async createEmergencyEvent(params: {
    deviceId: string;
    trigger: string;
    source?: any;
    severity?: 'CRITICAL' | 'WARNING' | 'INFO';
    isTest?: boolean;
    metadata?: Record<string, any>;
  }): Promise<EmergencyEvent> {
    const eventId = `emg_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const user = useAppStore.getState().user;

    const event: EmergencyEvent = {
      id: eventId,
      eventId: eventId,
      ownerUserId: user?.id,
      deviceId: params.deviceId,
      deviceName: useAppStore.getState().deviceConfig?.deviceName || 'Washroom Safety Guardian',
      type: 'EMERGENCY',
      eventType: 'EMERGENCY',
      trigger: params.trigger,
      source: params.source || 'manual_device_trigger',
      severity: params.severity || 'CRITICAL',
      status: 'active',
      timestamp: new Date().toISOString(),
      isTest: params.isTest,
      isTestAlert: params.isTest,
      metadata: params.metadata || {},
    };

    // 1. Dispatch locally
    this.onEmergencyEvent?.(event);

    // 2. Persist to Supabase if connected (separate UUID primary key vs hardware external_event_id)
    try {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(eventId);
      const { error: evErr } = await supabase.from('emergency_events').insert({
        ...(isUuid ? { id: eventId } : {}),
        external_event_id: eventId,
        owner_user_id: user?.id,
        device_id: params.deviceId,
        event_type: params.isTest ? 'test_emergency' : 'emergency',
        severity: (params.severity || 'CRITICAL').toLowerCase(),
        status: 'active',
        trigger: params.trigger,
        is_test: Boolean(params.isTest),
        source: params.isTest ? 'test' : (params.source || 'manual_device_trigger'),
        server_received_at: event.timestamp,
        metadata: params.metadata || {},
      });
      if (evErr) {
        console.warn('[DeviceCommunicationService] emergency_events insert error:', evErr.message);
      }

      // Also insert into legacy emergencies table for compatibility
      const { error: legacyErr } = await supabase.from('emergencies').insert({
        device_id: params.deviceId,
        owner_user_id: user?.id,
        external_event_id: eventId,
        trigger: params.trigger,
        status: 'ACTIVE',
        is_test: Boolean(params.isTest),
      });
      if (legacyErr) {
        console.warn('[DeviceCommunicationService] emergencies insert note:', legacyErr.message);
      }
    } catch (e) {
      console.warn('[DeviceCommunicationService] Could not persist emergency event to Supabase:', e);
    }

    // 3. Start escalation
    try {
      const { EscalationEngineService } = require('./EscalationEngineService');
      EscalationEngineService.startEscalation(event);
    } catch {}

    return event;
  }

  public async acknowledgeEmergencyWithDetails(
    eventId: string,
    deviceId?: string
  ): Promise<{
    ok: boolean;
    syncStatus: 'SYNCED' | 'PENDING_SYNC' | 'AUTH_EXPIRED' | 'UNAUTHORIZED_FORBIDDEN';
    message: string;
  }> {
    try {
      const ok = await this.acknowledgeEmergency(eventId, deviceId);
      if (!ok) {
        return {
          ok: false,
          syncStatus: 'UNAUTHORIZED_FORBIDDEN',
          message: 'Not authorized to acknowledge this device event',
        };
      }
      const { PendingAckQueueService } = require('./PendingAckQueueService');
      const queued = await PendingAckQueueService.getQueue();
      const pendingMatch = queued.find((q: any) => q.eventId === eventId);
      if (pendingMatch) {
        return {
          ok: true,
          syncStatus: pendingMatch.syncStatus,
          message: pendingMatch.lastError || 'Queued offline pending server synchronization',
        };
      }
      return { ok: true, syncStatus: 'SYNCED', message: 'Synchronized with backend' };
    } catch (e: any) {
      return {
        ok: false,
        syncStatus: 'PENDING_SYNC',
        message: e?.message || 'Pending offline synchronization',
      };
    }
  }

  /**
   * STEP 9: Acknowledge emergency (ACTIVE -> ACKNOWLEDGED)
   * Stops escalation countdown immediately.
   */
  public async acknowledgeEmergency(eventId: string, deviceId?: string): Promise<boolean> {
    try {
      const { EscalationEngineService } = require('./EscalationEngineService');
      EscalationEngineService.stopEscalation();

      const { EmergencySoundService } = require('./EmergencySoundService');
      EmergencySoundService.acknowledgeAlert();

      // 1. Send bi-directional acknowledgment to hardware device over BLE
      try {
        const { BluetoothService } = require('./bluetoothService');
        const { BleProtocol } = require('./protocol');
        const { SecureTokenStorage } = require('../utils/secureTokenStorage');
        const targetDevId = deviceId || this.currentDeviceId || 'WSG-000001';
        const token = await SecureTokenStorage.getDeviceToken(targetDevId, [
          this.currentDeviceId,
          'WSG-000001',
          'WSG001',
        ]);
        const ackPayload = BleProtocol.formatAckEmergency(eventId, token || undefined);
        await BluetoothService.sendCommand(null, JSON.parse(ackPayload));
      } catch (bleErr) {
        console.log('[DeviceCommunicationService] BLE ack send note (may be offline/Wi-Fi):', bleErr);
      }

      // 2. Send local HTTP POST to hardware device REST API if reachable
      try {
        const { useConnectionStore } = require('../store/useConnectionStore');
        const connDevice = useConnectionStore.getState().connectedDevice;
        const ip = connDevice?.ipAddress;
        if (ip) {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 2000);
          fetch(`http://${ip}/api/device/ack-emergency`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: eventId, eventId }),
            signal: controller.signal,
          }).catch(() => {}).finally(() => clearTimeout(timer));
        }
      } catch {}

      if (this.simulator) {
        return true;
      }

      // 3. Update Supabase emergency_events using UUID or external_event_id without silent auth failures
      const user = useAppStore.getState().user;
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(eventId);
      if (isUuid && typeof (supabase as any).rpc === 'function') {
        try {
          const actorName =
            user?.user_metadata?.full_name ||
            user?.user_metadata?.name ||
            user?.email?.split('@')[0] ||
            'Family Responder';
          await (supabase as any).rpc('acknowledge_emergency_synchronized', {
            p_event_id: eventId,
            p_action: 'responding',
            p_actor_name: actorName,
          });
        } catch {}
      }
      const evUpdate = supabase
        .from('emergency_events')
        .update({
          status: 'acknowledged',
          acknowledged_at: new Date().toISOString(),
          ...(user?.id ? { acknowledged_by: user.id } : {}),
          updated_at: new Date().toISOString(),
        });
      const { error: evErr } = isUuid
        ? await evUpdate.eq('id', eventId)
        : await evUpdate.eq('external_event_id', eventId);

      if (evErr) {
        console.warn('[DeviceCommunicationService] Backend acknowledge denied/failed:', evErr.message);
        if (user?.id && /row-level security|permission|forbidden|42501/i.test(evErr.message || '')) {
          return false;
        }
        try {
          const { PendingAckQueueService } = require('./PendingAckQueueService');
          await PendingAckQueueService.submitOrQueueAck(eventId, deviceId || this.currentDeviceId || 'WSG-01', 'responding');
        } catch {}
      }

      // 4. Update legacy emergencies
      const numId = Number(eventId);
      const query = supabase.from('emergencies').update({
        status: 'ACKNOWLEDGED',
        acknowledged_at: new Date().toISOString(),
        ...(user?.id ? { acknowledged_by: user.id } : {}),
      });

      if (!isNaN(numId) && Number.isInteger(numId) && numId > 0) {
        await query.eq('id', numId);
      } else if (isUuid) {
        await query.eq('emergency_event_uuid', eventId);
      } else {
        await query.eq('external_event_id', eventId);
      }
      return true;
    } catch (err) {
      console.warn('Backend acknowledge error:', err);
      return false;
    }
  }

  /**
   * Trigger Test Emergency sequence on the device over BLE (authenticated with pairing token).
   * Verifies pairing token, sends TEST_EMERGENCY command, and awaits genuine firmware event.
   */
  public async triggerTestEmergency(): Promise<boolean> {
    const { BluetoothService } = require('./bluetoothService');
    return await BluetoothService.triggerTestEmergency();
  }

  /**
   * Cancel Test Emergency sequence on the device over BLE.
   */
  public async cancelTestEmergency(): Promise<boolean> {
    const { BluetoothService } = require('./bluetoothService');
    return await BluetoothService.cancelTestEmergency();
  }

  /**
   * Cancel emergency (e.g. false alarm).
   * Stops escalation countdown immediately.
   */
  public async cancelEmergency(eventId: string, deviceId?: string): Promise<boolean> {
    try {
      const { EscalationEngineService } = require('./EscalationEngineService');
      EscalationEngineService.stopEscalation();

      const { EmergencySoundService } = require('./EmergencySoundService');
      EmergencySoundService.stopAll();

      // Send cancel to device over BLE
      try {
        const { BluetoothService } = require('./bluetoothService');
        await BluetoothService.cancelTestEmergency();
      } catch (bleErr) {
        console.log('[DeviceCommunicationService] BLE cancelTestEmergency note:', bleErr);
      }
      try {
        const { useConnectionStore } = require('../store/useConnectionStore');
        const connDevice = useConnectionStore.getState().connectedDevice;
        const ip = connDevice?.ipAddress;
        if (ip) {
          fetch(`http://${ip}/api/device/cancel-test`, { method: 'POST' }).catch(() => {});
        }
      } catch {}

      if (this.simulator) {
        this.onEmergencyResolved?.();
        return true;
      }

      try {
        const user = useAppStore.getState().user;
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(eventId);
        const evCancel = supabase
          .from('emergency_events')
          .update({
            status: 'cancelled',
            resolved_at: new Date().toISOString(),
            ...(user?.id ? { resolved_by: user.id } : {}),
            updated_at: new Date().toISOString(),
          });
        const { error: cancelErr } = isUuid
          ? await evCancel.eq('id', eventId)
          : await evCancel.eq('external_event_id', eventId);

        if (cancelErr && /row-level security|permission|forbidden|42501/i.test(cancelErr.message || '')) {
          console.warn('[DeviceCommunicationService] Cancel forbidden:', cancelErr.message);
          return false;
        }
      } catch (supErr) {
        console.log('[DeviceCommunicationService] Supabase cancel note (offline/Bluetooth-only):', supErr);
      }

      const numId = Number(eventId);
      const isUuidLegacy = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(eventId);
      const query = supabase.from('emergencies').update({
        status: 'CANCELLED',
        resolved: true,
        resolved_at: new Date().toISOString(),
      });

      if (!isNaN(numId) && Number.isInteger(numId) && numId > 0) {
        await query.eq('id', numId);
      } else if (isUuidLegacy) {
        await query.eq('emergency_event_uuid', eventId);
      } else {
        await query.eq('external_event_id', eventId);
      }

      this.onEmergencyResolved?.();
      return true;
    } catch (err) {
      console.warn('Backend cancel error:', err);
      return false;
    }
  }

  /**
   * STEP 10: Resolve emergency on backend (ACTIVE / ACKNOWLEDGED -> RESOLVED)
   * Stops escalation countdown immediately.
   */
  public async resolveEmergency(eventId: string, deviceId?: string): Promise<boolean> {
    try {
      const { EscalationEngineService } = require('./EscalationEngineService');
      EscalationEngineService.stopEscalation();

      if (this.simulator) {
        this.onEmergencyResolved?.();
        return true;
      }

      // If test emergency was active, ensure BLE cancellation is sent to device
      try {
        const { BluetoothService } = require('./bluetoothService');
        await BluetoothService.cancelTestEmergency();
      } catch (bleErr) {
        console.log('[DeviceCommunicationService] BLE cancelTestEmergency note:', bleErr);
      }

      // Update emergency_events
      try {
        const user = useAppStore.getState().user;
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(eventId);
        const evResolve = supabase
          .from('emergency_events')
          .update({
            status: 'resolved',
            resolved_at: new Date().toISOString(),
            ...(user?.id ? { resolved_by: user.id } : {}),
            updated_at: new Date().toISOString(),
          });
        const { error: resErr } = isUuid
          ? await evResolve.eq('id', eventId)
          : await evResolve.eq('external_event_id', eventId);

        if (resErr && /row-level security|permission|forbidden|42501/i.test(resErr.message || '')) {
          console.warn('[DeviceCommunicationService] Resolve forbidden:', resErr.message);
          return false;
        }

        const numId = Number(eventId);
        const query = supabase.from('emergencies').update({
          status: 'RESOLVED',
          resolved: true,
          resolved_at: new Date().toISOString(),
        });

        if (!isNaN(numId) && Number.isInteger(numId) && numId > 0) {
          await query.eq('id', numId);
        } else if (isUuid) {
          await query.eq('emergency_event_uuid', eventId);
        } else {
          await query.eq('external_event_id', eventId);
        }
      } catch (supErr) {
        console.log('[DeviceCommunicationService] Supabase resolve note (offline/Bluetooth-only):', supErr);
      }
      this.onEmergencyResolved?.();
      return true;
    } catch (err) {
      console.warn('Backend resolve error:', err);
      return false;
    }
  }

  public disconnect() {
    this.stopHeartbeatWatchdog();
    this.lastTelemetryTime = 0;
    this.lastHealthHeartbeatTime = 0;
    this.offlineNotificationDispatched = false;
    if (this.simulator) {
      this.simulator.stop();
      this.simulator = null;
    }
    if (this.channel) {
      supabase.removeChannel(this.channel);
      this.channel = null;
    }
    this.setStatus('DISCONNECTED');
  }

  private setStatus(status: ConnectionStatus) {
    this.status = status;
    this.onStatusChange?.(status);
  }

  // Ensure simulator is active whenever demo methods are called
  public ensureSimulator() {
    if (useAppStore.getState().hardwareMode === 'REAL_HARDWARE') {
      return;
    }
    if (!this.simulator) {
      const cfg: DeviceConfig = this.lastConfig || {
        deviceId: 'DEMO-DEVICE',
        deviceName: 'Bathroom Safety Device',
        stillnessThreshold: 15,
        responseTimeout: 10,
        voiceDetectionEnabled: true,
        speakerEnabled: true,
        emergencyKeywords: ['HELP', 'EMERGENCY', 'SAVE ME'],
        voiceSensitivity: 'Medium',
        emergencyEscalation: 'VOICE_AND_ALERT',
      };
      this.connectToDemoDevice(cfg);
    }
  }

  // --- Controls for Demo Mode ---
  public demoPersonEnters() { 
    this.ensureSimulator();
    this.simulator?.simulatePersonEnters(); 
  }
  public demoPersonLeaves() { 
    this.ensureSimulator();
    this.simulator?.simulatePersonLeaves(); 
  }
  public demoMovement() { 
    this.ensureSimulator();
    this.simulator?.simulateMovement(); 
  }
  public demoStops() { 
    this.ensureSimulator();
    this.simulator?.simulateStops(); 
  }
  public demoVoiceHelp() { 
    this.ensureSimulator();
    this.simulator?.simulateVoiceHelp(); 
  }
  public demoResponse() { 
    this.ensureSimulator();
    this.simulator?.simulateResponse(); 
  }
  public demoEmergencyButton() { 
    this.ensureSimulator();
    this.simulator?.simulateEmergencyButton(); 
  }
  
  public demoDeviceOffline() {
    this.ensureSimulator();
    this.simulator?.simulateOffline();
    this.setStatus('DISCONNECTED');
  }
  public demoDeviceOnline() {
    this.ensureSimulator();
    this.simulator?.simulateOnline();
    this.setStatus('CONNECTED');
  }
}

export const deviceService = new DeviceCommunicationService();
