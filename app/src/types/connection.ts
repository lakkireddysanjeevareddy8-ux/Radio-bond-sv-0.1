export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error' | 'reconnecting' | 'checking';

export type ConnectionManagerState =
  | 'UNKNOWN'
  | 'CHECKING'
  | 'IDLE'
  | 'SCANNING'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'RECONNECTING'
  | 'DISCONNECTED'
  | 'FAILED'
  | 'BLUETOOTH_OFF';

export interface ConnectedDeviceInfo {
  id: string;
  name: string;
  connectionType: 'BLE' | 'WIFI';
  model?: string;
  room?: string;
  rssi?: number;
  batteryLevel?: number;
  firmwareVersion?: string;
  ipAddress?: string;
  ssid?: string;
  rawDevice?: any;
  isEarbuds?: boolean;
  logicalDeviceId?: string; // e.g. "WSG-000001" (distinct from BLE MAC)
  macAddress?: string;      // Physical Bluetooth MAC address
  isVerified?: boolean;     // True only after verified active handshake
  lastVerifiedAt?: number;  // Timestamp of last active handshake / telemetry
}

export type ConnectionManagerListener = (
  state: ConnectionManagerState,
  reason: string
) => void;

export type ConnectivitySubState =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'degraded'
  | 'unknown';

export type MonitoringReadiness = 'ready' | 'degraded' | 'offline' | 'unknown';

export interface ConnectivityDiagnosticsSnapshot {
  bleState: ConnectivitySubState;
  gadgetWifiState: ConnectivitySubState;
  gadgetCloudState: ConnectivitySubState;
  phoneInternetState: 'connected' | 'disconnected' | 'unknown';
  monitoringReadiness: MonitoringReadiness;
  lastBleSuccessAt: number | null;
  lastCloudHeartbeatAt: number | null;
  bleRssi: number | null;
  reconnectAttempts: number;
  lastCommandRttMs: number | null;
  lastWifiFailureReason: string | null;
  firmwareVersion: string | null;
  protocolVersion: number | null;
  protocolCompatible: boolean | null;
}
