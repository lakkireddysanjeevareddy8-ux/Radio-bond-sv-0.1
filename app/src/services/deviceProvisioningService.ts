import { ConnectedBleSession, BluetoothService } from './bluetoothService';
import { useAppStore } from '../store/useAppStore';
import { parseBleMessage, BleProtocol } from './protocol';
import { logger } from '../utils/logger';
import { SecureTokenStorage } from '../utils/secureTokenStorage';

export interface ProvisioningCredentials {
  ssid: string;
  password?: string;
  customDeviceName?: string;
  room?: string;
  useSaved?: boolean;
  isOpen?: boolean;
}

export interface ProvisioningResult {
  success: boolean;
  ipAddress: string;
  deviceId: string;
  model: string;
  rssi?: number;
  ssid?: string;
  message?: string;
}

export type ProvisioningStatusListener = (
  step: 'PREPARING' | 'SENDING_CREDENTIALS' | 'CONNECTING_ROUTER' | 'OBTAINING_IP' | 'SUCCESS' | 'FAILED',
  details?: string
) => void;

export class DeviceProvisioningService {
  private static inFlightProvisionDevices: Set<string> = new Set();

  /**
   * Verifies whether Supabase backend is reachable over the Internet.
   * Keeps Cloud status distinct from Wi-Fi status.
   */
  public static async checkCloudConnectivity(timeoutMs: number = 3500): Promise<boolean> {
    try {
      const supabaseUrl = (process.env.EXPO_PUBLIC_SUPABASE_URL || '').trim();
      const supabaseKey = (process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '').trim();
      if (!supabaseUrl || !supabaseKey) {
        return false;
      }
      const controller = new AbortController();
      const tid = setTimeout(() => controller.abort(), timeoutMs);
      const resp = await fetch(`${supabaseUrl.replace(/\/$/, '')}/rest/v1/`, {
        method: 'GET',
        headers: {
          apikey: supabaseKey,
          Authorization: `Bearer ${supabaseKey}`,
        },
        signal: controller.signal,
      });
      clearTimeout(tid);
      return resp.status < 500;
    } catch {
      return false;
    }
  }

  /**
   * Reads real-time Wi-Fi status from the physical ESP32 status characteristic.
   * Differentiates CONNECTED, DISCONNECTED, CONNECTING, FAILED.
   */
  public static async queryCurrentDeviceWifiStatus(
    session: ConnectedBleSession | null | undefined
  ): Promise<'CONNECTED' | 'DISCONNECTED' | 'CONNECTING' | 'FAILED'> {
    if (!session?.statusChar) return 'DISCONNECTED';
    try {
      const val = await session.statusChar.readValue();
      if (val && val.length > 0) {
        const msg = parseBleMessage(val);
        if (msg.kind === 'wifi_status') {
          const parsed = msg.data;
          if (
            parsed.status === 'CONNECTED' ||
            parsed.state === 'WIFI_CONNECTED'
          ) {
            return 'CONNECTED';
          }
          if (parsed.status === 'CONNECTING' || parsed.state === 'WIFI_CONNECTING') {
            return 'CONNECTING';
          }
          if (
            parsed.status === 'AUTH_FAILED' ||
            parsed.status === 'TIMEOUT' ||
            parsed.status === 'WIFI_TIMEOUT' ||
            parsed.status === 'NO_SSID' ||
            parsed.state === 'WIFI_FAILED'
          ) {
            return 'FAILED';
          }
          return 'DISCONNECTED';
        }
      }
    } catch (e) {
      console.warn('[Provisioning] Error reading current status:', e);
    }
    return 'DISCONNECTED';
  }

  /**
   * Determines effective Wi-Fi state with __DEV__ simulation guard.
   */
  public static getEffectiveWifiStatus(
    realStatus: 'CONNECTED' | 'DISCONNECTED' | 'CONNECTING' | 'FAILED'
  ): 'CONNECTED' | 'DISCONNECTED' | 'CONNECTING' | 'FAILED' {
    // Strictly report genuine physical hardware status - never simulate
    return realStatus;
  }

  /**
   * Transmits Wi-Fi credentials to the ESP32 over the established BLE GATT connection.
   * Never transmits or logs credentials to external servers.
   */
  public static async provisionEsp32(
    session: ConnectedBleSession | null | undefined,
    creds: ProvisioningCredentials,
    onProgress?: ProvisioningStatusListener
  ): Promise<ProvisioningResult> {
    if (!creds.ssid.trim()) {
      throw new Error('Please specify a valid 2.4GHz Wi-Fi network SSID.');
    }

    if (!session || !session.provisionChar) {
      throw new Error(
        'Device provisioning requires an active Bluetooth BLE connection to WSG-01. Please pair and connect to the gadget via Bluetooth first.'
      );
    }

    const deviceKey = session.device.id;
    try {
      const { ConnectionManager } = require('./ConnectionManager');
      const ctrlCheck = ConnectionManager.canCurrentUserControlDevice(deviceKey);
      if (!ctrlCheck.allowed) {
        throw new Error(ctrlCheck.reason || 'Only the verified device owner can configure Wi-Fi.');
      }
    } catch (permErr: any) {
      if (permErr?.message?.includes('Caregiver') || permErr?.message?.includes('owner')) {
        throw permErr;
      }
    }

    if (this.inFlightProvisionDevices.has(deviceKey)) {
      throw new Error('Wi-Fi provisioning is already in progress for this device. Please wait for it to finish.');
    }
    this.inFlightProvisionDevices.add(deviceKey);

    try {
      onProgress?.('PREPARING', 'Preparing network credentials for WSG-01...');

      let storedToken = (await SecureTokenStorage.getDeviceToken(session.device.id, [session.device.name, creds.customDeviceName])) || undefined;

    // If pairing token not yet cached, attempt to retrieve it from active pairing window via GET_STATUS
    if (!storedToken && session.provisionChar) {
      try {
        const tokenPromise = new Promise<string | null>((resolve) => {
          let timer: any = null;
          const unsub = BluetoothService.addNotificationListener((resp) => {
            if (resp?.token && typeof resp.token === 'string') {
              clearTimeout(timer);
              unsub();
              resolve(resp.token.trim());
            }
          });
          timer = setTimeout(() => {
            unsub();
            resolve(null);
          }, 2500);
        });

        await BluetoothService.sendCommand(session, { cmd: 'GET_STATUS' });
        const retrieved = await tokenPromise;
        if (retrieved) {
          storedToken = retrieved;
          const aliases = [session.device.name, creds.customDeviceName, 'WSG-000001', 'WSG001'].filter((x): x is string => Boolean(x));
          await SecureTokenStorage.saveDeviceToken(session.device.id, retrieved, aliases);
        }
      } catch (err) {}
    }

    const cmdObj = {
      cmd: 'PROV_WIFI',
      ssid: creds.ssid.trim(),
      ...(creds.useSaved ? { use_saved: true } : { pass: creds.password || '' }),
      ...(creds.isOpen ? { open: true } : {}),
      ...(storedToken ? { token: storedToken } : {}),
      name: creds.customDeviceName?.trim() || session.device.name,
      room: creds.room || 'Washroom',
      ts: Date.now(),
    };

    const payloadBytes = new TextEncoder().encode(JSON.stringify(cmdObj)).length;
    const maxBytes = BluetoothService.getNegotiatedPayloadLimit(session);
    if (payloadBytes > maxBytes) {
      throw new Error(
        `Wi-Fi provisioning payload (${payloadBytes} bytes) exceeds BLE limit (${maxBytes} bytes). Please shorten the custom device or room name.`
      );
    }

    logger.info('PROVISIONING', 'Starting WSG-01 Wi-Fi provisioning', {
      deviceId: session.device.id,
      deviceName: session.device.name,
      ssid: creds.ssid.trim(),
      payloadBytes,
      provisionChar: session.provisionChar.uuid,
      statusChar: session.statusChar?.uuid,
    });

    onProgress?.('SENDING_CREDENTIALS', 'Writing network credentials to ESP32 provisioning characteristic...');

    try {
      await BluetoothService.sendCommand(session, cmdObj);
      logger.info('PROVISIONING', 'PROV_WIFI write completed successfully');
    } catch (writeErr: any) {
      logger.error('PROVISIONING', 'PROV_WIFI write failed', logger.serializeError(writeErr));
      try {
        require('./ConnectionManager').ConnectionManager?.recordWifiFailure?.(writeErr?.message || 'GATT write rejected');
      } catch {}
      throw new Error(`Failed to write credentials to device: ${writeErr.message || 'GATT write rejected'}`);
    }

    onProgress?.('CONNECTING_ROUTER', `ESP32 is attempting connection to "${creds.ssid}"...`);

    // Poll status characteristic and listen for real IP assignment
    let assignedIp = '';
    let assignedRssi: number | undefined;
    let assignedSsid: string | undefined;
    const maxPollAttempts = 20; // 20 attempts * 1200ms = 24 seconds for router DHCP

    // Notification listener via BluetoothService helper
    let monitorError: string | null = null;
    const unsubscribeNotifications = BluetoothService.addNotificationListener((resp) => {
      if (!resp) return;
      const status = String(resp.status || '').toUpperCase();
      const state = String(resp.state || '').toUpperCase();

      const isConnected =
        status === 'CONNECTED' ||
        state === 'WIFI_CONNECTED' ||
        status === 'WIFI_CONNECTED';

      if (isConnected && resp.ip && resp.ip !== '0.0.0.0') {
        assignedIp = resp.ip;
        if (typeof resp.rssi === 'number') assignedRssi = resp.rssi;
        if (resp.ssid) assignedSsid = resp.ssid;
        logger.info('PROVISIONING', `Hardware reported Wi-Fi connected via notification: ${assignedIp}`, {
          ip: assignedIp,
          ssid: assignedSsid,
          rssi: assignedRssi,
        });
      } else if (
        status === 'ERROR' &&
        (resp.error === 'UNAUTHORIZED' || resp.error === 'AUTH_FAILED')
      ) {
        // Firmware rejected command due to missing or invalid device pairing token
        SecureTokenStorage.removeDeviceToken(session.device.id, [session.device.name]).catch(() => {});
        monitorError = resp.message || 'Valid device pairing token required. Please restart the ESP32 within 5 minutes to pair.';
      } else if (status === 'AUTH_FAILED') {
        if (resp.error === 'UNAUTHORIZED' || (resp.message && resp.message.toLowerCase().includes('token'))) {
          SecureTokenStorage.removeDeviceToken(session.device.id, [session.device.name]).catch(() => {});
          monitorError = resp.message || 'Valid device pairing token required. Please restart the ESP32 within 5 minutes to pair.';
        } else {
          monitorError = 'Incorrect Wi-Fi password';
        }
      } else if (status === 'NO_SSID' || status === 'SSID_NOT_FOUND') {
        monitorError = 'Network not found (make sure it is 2.4 GHz)';
      } else if (status === 'WIFI_TIMEOUT' || status === 'TIMEOUT') {
        monitorError = 'Wi-Fi connection timed out';
      } else if (status === 'FAILED' || state === 'WIFI_FAILED') {
        monitorError = resp.error || 'Wi-Fi connection failed';
      }
    });

    try {
      for (let i = 0; i < maxPollAttempts; i++) {
        if (assignedIp) break;
        if (monitorError) throw new Error(monitorError);

        await new Promise((r) => setTimeout(r, 1200));
        onProgress?.('OBTAINING_IP', `Awaiting DHCP IP address assignment (${i + 1}/${maxPollAttempts})...`);

        if (monitorError) throw new Error(monitorError);

        if (session.statusChar && typeof session.statusChar.readValue === 'function') {
          try {
            const val = await session.statusChar.readValue();
            if (val && val.length > 0) {
              const msg = parseBleMessage(val);
              if (msg.kind === 'wifi_status') {
                const resp = msg.data;
                const status = String(resp.status || '').toUpperCase();
                const state = String(resp.state || '').toUpperCase();

                const isConnected =
                  status === 'CONNECTED' ||
                  state === 'WIFI_CONNECTED';

                if (isConnected && resp.ip && resp.ip !== '0.0.0.0') {
                  assignedIp = resp.ip;
                  if (resp.ssid) assignedSsid = resp.ssid;
                  console.log('[Provisioning] Hardware reported Wi-Fi connected via readValue:', assignedIp);
                  break;
                } else if (status === 'AUTH_FAILED') {
                  throw new Error('Incorrect Wi-Fi password');
                } else if (status === 'NO_SSID' || status === 'SSID_NOT_FOUND') {
                  throw new Error('Network not found (make sure it is 2.4 GHz)');
                } else if (status === 'WIFI_TIMEOUT' || status === 'TIMEOUT') {
                  throw new Error('Connection timed out');
                } else if (status === 'FAILED' || state === 'WIFI_FAILED') {
                  throw new Error(status || 'Wi-Fi connection failed');
                }
              }
            }
          } catch (e: any) {
            if (
              e.message &&
              (e.message.includes('Incorrect Wi-Fi password') ||
                e.message.includes('Network not found') ||
                e.message.includes('timed out') ||
                e.message.includes('failed'))
            ) {
              throw e;
            }
          }
        }
      }
    } finally {
      unsubscribeNotifications();
    }

    // STRICT CHECK: ESP32 must have confirmed real connection
    if (!assignedIp || assignedIp === '0.0.0.0') {
      const msg = `Wi-Fi connection timed out: The ESP32 hardware did not confirm router connection to "${creds.ssid}". Ensure the router is 2.4GHz and credentials are correct.`;
      try {
        require('./ConnectionManager').ConnectionManager?.recordWifiFailure?.(msg);
      } catch {}
      throw new Error(msg);
    }

    try {
      require('./ConnectionManager').ConnectionManager?.recordWifiFailure?.(null);
    } catch {}
    onProgress?.('SUCCESS', `Connected to Wi-Fi successfully! IP: ${assignedIp}`);

    // Verify Event Characteristic notification listener remains active after Wi-Fi provisioning
    if (session) {
      BluetoothService.startDeviceEventMonitoring(session);
    }

    return {
      success: true,
      ipAddress: assignedIp,
      deviceId: session.device.id,
      model: session.device.product.model,
      rssi: assignedRssi,
      ssid: assignedSsid || creds.ssid,
    };
    } catch (err: any) {
      try {
        require('./ConnectionManager').ConnectionManager?.recordWifiFailure?.(err?.message || 'Provisioning failed');
      } catch {}
      throw err;
    } finally {
      this.inFlightProvisionDevices.delete(deviceKey);
    }
  }

  /**
   * Forgets the currently saved Wi-Fi network on the ESP32.
   * Completely clears credentials from ESP32 NVS securely.
   */
  public static async forgetWifi(
    session: ConnectedBleSession | null | undefined
  ): Promise<boolean> {
    if (!session || !session.provisionChar) {
      throw new Error('Bluetooth connection required to forget saved network.');
    }

    const { ConnectionManager } = require('./ConnectionManager');
    const ctrlCheck = ConnectionManager.canCurrentUserControlDevice(session.device.id);
    if (!ctrlCheck.allowed) {
      throw new Error(ctrlCheck.reason || 'Only the verified device owner can forget saved Wi-Fi networks.');
    }

    let storedToken = (await SecureTokenStorage.getDeviceToken(session.device.id, [session.device.name])) || undefined;

    await BluetoothService.sendCommand(session, {
      cmd: 'FORGET_WIFI',
      ...(storedToken ? { token: storedToken } : {}),
      ts: Date.now(),
    });

    logger.info('PROVISIONING', 'Sent FORGET_WIFI command to ESP32');
    return true;
  }
}
