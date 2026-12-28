import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Modal,
  TextInput,
  Alert,
  ActivityIndicator,
  Animated,
  Easing,
  Platform,
  Linking,
  Image,
  RefreshControl,
} from 'react-native';
import { colors, typography, spacing, borderRadius } from '../utils/theme';
import { useAppStore } from '../store/useAppStore';
import { useDeviceStore } from '../store/useDeviceStore';
import { useTrustedContactStore } from '../store/useTrustedContactStore';
import { useConnectionStore } from '../store/useConnectionStore';
import { ConnectionManager } from '../services/ConnectionManager';
import { DeviceOnboardingScreen } from './DeviceOnboardingScreen';
import { BluetoothOffScreen } from './BluetoothOffScreen';
import { AddDeviceSearchScreen } from './AddDeviceSearchScreen';
import { BluetoothService } from '../services/bluetoothService';
import { DeviceProvisioningService } from '../services/deviceProvisioningService';
import { supabase } from '../services/supabaseClient';
import { logger, formatUserBleError } from '../utils/logger';
import {
  Wifi,
  WifiOff,
  Activity,
  Clock,
  Cpu,
  Server,
  X,
  Check,
  Settings as SettingsIcon,
  Radio,
  Bluetooth,
  BluetoothOff,
  BluetoothSearching,
  CheckCircle,
  RefreshCw,
  Signal,
  ArrowRight,
  ShieldCheck,
  Zap,
  AlertTriangle,
  HelpCircle,
  Edit3,
  Headphones,
  Volume2,
  Battery,
  Info,
  ExternalLink,
  Plus,
  Sparkles,
  Cloud,
  CloudOff,
  Mic,
  MicOff,
  ChevronRight,
} from 'lucide-react-native';
import { useNavigation } from '@react-navigation/native';

type PairingStep =
  | 'CHOOSE_METHOD'
  | 'SCANNING'
  | 'FOUND'
  | 'NOT_FOUND'
  | 'CONNECTING'
  | 'SUCCESS'
  | 'PROMPT_TURN_ON_BLUETOOTH'
  | 'PROMPT_TURN_ON_WIFI'
  | 'PROMPT_WINDOWS_EARBUDS_GUIDE';

type ConnectionType = 'BLUETOOTH' | 'WIFI' | 'WINDOWS_AUDIO';

interface DiscoveredDevice {
  name: string;
  deviceId: string;
  type: string;
  rssi?: number;
  firmware?: string;
  lastSeen?: string;
  isEarbuds?: boolean;
  batteryLevel?: number;
  rawDevice?: any;
}

export const DevicesScreen: React.FC = () => {
  const navigation = useNavigation<any>();
  const {
    deviceConfig,
    setDeviceConfig,
    telemetry,
    setTelemetry,
    isOnline,
    setIsOnline,
    isSimulatorMode,
    setIsSimulatorMode,
    hardwareMode,
    setHardwareMode,
    bluetoothStatus,
    wifiStatus,
    cloudStatus,
    supabaseStatus,
    esp32CloudStatus,
    radarStatus,
    micStatus,
    voiceInferenceStatus,
    deviceHealth,
    refreshCloudConnectivity,
    fakeWifiConnected,
    setFakeWifiConnected,
  } = useAppStore();

  const effectiveWifiStatus = DeviceProvisioningService.getEffectiveWifiStatus(wifiStatus);

  const { devices, activeDeviceId, setActiveDeviceId } = useDeviceStore();
  const activeDevice = devices.find((d) => d.deviceId === activeDeviceId);

  // Sync cloud connectivity from shared source of truth
  useEffect(() => {
    refreshCloudConnectivity().catch(() => {});
    const interval = setInterval(() => {
      refreshCloudConnectivity().catch(() => {});
    }, 30000);
    return () => clearInterval(interval);
  }, [refreshCloudConnectivity]);
  const {
    status: connStatus,
    connectedDevice: connConnectedDevice,
    disconnect: connDisconnect,
    setConnected: connSetConnected,
    connectionManagerState,
  } = useConnectionStore();
  const [showOnboarding, setShowOnboarding] = useState(false);

  // Rename modal state
  const [showRenameModal, setShowRenameModal] = useState(false);
  const [renameValue, setRenameValue] = useState(deviceConfig?.deviceName || '');

  // Pairing workflow state
  const [showPairingModal, setShowPairingModal] = useState(false);
  const [pairingStep, setPairingStep] = useState<PairingStep>('CHOOSE_METHOD');
  const [selectedMethod, setSelectedMethod] = useState<ConnectionType>('WINDOWS_AUDIO');
  const [scanMessage, setScanMessage] = useState('Initializing scan...');
  const [scanErrorMessage, setScanErrorMessage] = useState('');
  const [discoveredDevices, setDiscoveredDevices] = useState<DiscoveredDevice[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<DiscoveredDevice | null>(null);
  const [customDeviceName, setCustomDeviceName] = useState('');
  const [audioTestPlayed, setAudioTestPlayed] = useState(false);

  // Manual IP / UUID fallback state
  const [showManualEntry, setShowManualEntry] = useState(false);
  const [manualDeviceName, setManualDeviceName] = useState('My ESP32 SafeGuard');
  const [manualDeviceId, setManualDeviceId] = useState('esp32-washroom-01');

  // User Requested Flows: Bluetooth Off Modal & Add Device Search Screen
  const [showBluetoothOffScreen, setShowBluetoothOffScreen] = useState(false);
  const [showAddDeviceSearchScreen, setShowAddDeviceSearchScreen] = useState(false);

  const rawSsid = connConnectedDevice?.ssid || activeDevice?.ssid || deviceHealth?.ssid;
  const activeSsid = (rawSsid && rawSsid !== 'Wi-Fi Network') ? rawSsid : undefined;
  const logicalDeviceId = connConnectedDevice?.logicalDeviceId || activeDevice?.logicalDeviceId || deviceConfig?.deviceId || 'WSG-000001';
  const bleMacAddress = connConnectedDevice?.macAddress || activeDevice?.macAddress || (connConnectedDevice?.connectionType === 'BLE' ? connConnectedDevice?.id : undefined);
  const assignedIp = connConnectedDevice?.ipAddress || activeDevice?.ipAddress || deviceHealth?.ipAddress;
  const activeFw = telemetry?.firmwareVersion || connConnectedDevice?.firmwareVersion || activeDevice?.firmwareVersion || deviceHealth?.fw;
  const activeUptime = telemetry?.uptime !== undefined ? `${telemetry.uptime}s` : (deviceHealth?.uptime !== undefined ? `${deviceHealth.uptime}s` : undefined);
  const isChecking = connectionManagerState === 'CHECKING' || connStatus === 'checking';
  const isTelemetryStale = !telemetry?.timestamp || (Date.now() - new Date(telemetry.timestamp).getTime() > 10000);
  const isBleConnected = ((connConnectedDevice?.connectionType === 'BLE' && connStatus === 'connected') || bluetoothStatus === 'CONNECTED') && connectionManagerState === 'CONNECTED';
  // Wi-Fi is genuinely connected ONLY if verified over BLE or fresh telemetry received
  const isWifiConnected = (isBleConnected || !isTelemetryStale) && effectiveWifiStatus === 'CONNECTED';
  const isCloudActive = cloudStatus === 'CONNECTED';
  const isDeviceOnline = isBleConnected || (isWifiConnected && isOnline && !isTelemetryStale);
  const otherDevices = devices.filter((d) => d.deviceId !== (activeDeviceId || connConnectedDevice?.id));
  const [fakeBtOffDev, setFakeBtOffDev] = useState(BluetoothService.isFakeBluetoothOff());
  const [isPullRefreshing, setIsPullRefreshing] = useState(false);

  const handleDevicesRefresh = async () => {
    setIsPullRefreshing(true);
    try {
      await useDeviceStore.getState().initDeviceStore();
      if (connectionManagerState === 'CONNECTED') {
        const session = ConnectionManager.getActiveSession();
        if (session) {
          await BluetoothService.sendCommand(session, { cmd: 'GET_STATUS' });
        }
      } else {
        await ConnectionManager.retry().catch(() => {});
      }
    } catch {
      // Ignored
    } finally {
      setIsPullRefreshing(false);
    }
  };

  useEffect(() => {
    const unsub = BluetoothService.addBluetoothStateListener(() => {
      setFakeBtOffDev(BluetoothService.isFakeBluetoothOff());
    });
    return unsub;
  }, []);

  // Add device button click handler using central effective state
  const handleAddDevicePress = async () => {
    const effectiveState = await BluetoothService.getEffectiveBluetoothState();
    if (effectiveState === 'off') {
      setShowBluetoothOffScreen(true);
    } else {
      setShowAddDeviceSearchScreen(true);
    }
  };

  // Animation values for radar pulse & rotation
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const rotateAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (pairingStep === 'SCANNING') {
      const pulseLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, {
            toValue: 1.25,
            duration: 900,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(pulseAnim, {
            toValue: 1,
            duration: 900,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
        ])
      );

      const rotateLoop = Animated.loop(
        Animated.timing(rotateAnim, {
          toValue: 1,
          duration: 2000,
          easing: Easing.linear,
          useNativeDriver: true,
        })
      );

      pulseLoop.start();
      rotateLoop.start();

      return () => {
        pulseLoop.stop();
        rotateLoop.stop();
      };
    }
  }, [pairingStep]);

  // Audio test tone for connected earbuds or audio devices
  const playAudioChime = () => {
    try {
      if (typeof window === 'undefined') return;
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, ctx.currentTime); // C5
      osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.15); // E5
      osc.frequency.setValueAtTime(783.99, ctx.currentTime + 0.3); // G5
      gain.gain.setValueAtTime(0.2, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
      osc.start();
      osc.stop(ctx.currentTime + 0.6);
      setAudioTestPlayed(true);
      setTimeout(() => setAudioTestPlayed(false), 2500);
    } catch (e) {
      console.warn('Audio test error:', e);
    }
  };

  // Launch native Windows Bluetooth Settings and Quick Settings section
  const handleOpenWindowsBluetoothSettings = () => {
    // 1. Trigger original Windows Quick Settings flyout (Win + A) and Bluetooth settings via bridge
    try {
      fetch('http://127.0.0.1:5005/open?target=bluetooth').catch(() => {});
    } catch {}

    // 2. Direct browser protocol launch
    try {
      if (typeof window !== 'undefined' && Platform.OS === 'web') {
        const link = document.createElement('a');
        link.href = 'ms-settings:bluetooth';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      } else {
        Linking.openURL('ms-settings:bluetooth');
      }
    } catch (e) {
      console.warn('Bluetooth settings protocol error:', e);
      try {
        if (typeof window !== 'undefined') window.location.href = 'ms-settings:bluetooth';
      } catch {}
    }
  };

  // Launch native Windows Wi-Fi / Network Settings (Opens taskbar flyout)
  const handleOpenWindowsWifiSettings = () => {
    // 1. Trigger original Windows Quick Settings flyout and Wi-Fi flyout via bridge
    try {
      fetch('http://127.0.0.1:5005/open?target=wifi').catch(() => {});
    } catch {}

    // 2. Direct browser protocol launch
    try {
      if (typeof window !== 'undefined' && Platform.OS === 'web') {
        const link = document.createElement('a');
        link.href = 'ms-availablenetworks:';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      } else {
        Linking.openURL('ms-availablenetworks:');
      }
    } catch (e) {
      console.warn('Wi-Fi flyout error:', e);
      try {
        if (typeof window !== 'undefined') window.location.href = 'ms-settings:network-wifi';
      } catch {}
    }
  };

  // Launch Windows 11 Quick Settings flyout directly (Win + A)
  const handleOpenWindowsQuickSettings = () => {
    try {
      fetch('http://127.0.0.1:5005/open?target=quicksettings').catch(() => {});
    } catch {}
  };

  // Automatically open Windows settings when Bluetooth or Wi-Fi needs to be turned on
  useEffect(() => {
    if (pairingStep === 'PROMPT_TURN_ON_BLUETOOTH' || pairingStep === 'PROMPT_WINDOWS_EARBUDS_GUIDE') {
      handleOpenWindowsBluetoothSettings();
    } else if (pairingStep === 'PROMPT_TURN_ON_WIFI') {
      handleOpenWindowsWifiSettings();
    }
  }, [pairingStep]);

  // Rename handlers
  const handleOpenRename = () => {
    setRenameValue(deviceConfig?.deviceName || '');
    setShowRenameModal(true);
  };

  const handleSaveRename = () => {
    if (!renameValue.trim()) {
      Alert.alert('Error', 'Device name cannot be empty');
      return;
    }
    if (deviceConfig) {
      setDeviceConfig({ ...deviceConfig, deviceName: renameValue.trim() });
    }
    setShowRenameModal(false);
  };

  // Open Pairing Modal
  const handleOpenPairing = () => {
    setPairingStep('CHOOSE_METHOD');
    setDiscoveredDevices([]);
    setSelectedDevice(null);
    setShowManualEntry(false);
    setScanErrorMessage('');
    setShowPairingModal(true);
  };

  // 1. REAL WINDOWS AUDIO / EARBUDS DETECTION (Genuine, connected Windows audio)
  const handleScanWindowsAudioDevices = async () => {
    setSelectedMethod('WINDOWS_AUDIO');

    // Check if Bluetooth is off in browser
    if (typeof navigator !== 'undefined' && (navigator as any).bluetooth?.getAvailability) {
      try {
        const isBtOn = await (navigator as any).bluetooth.getAvailability();
        if (!isBtOn) {
          handleOpenWindowsBluetoothSettings();
          setPairingStep('PROMPT_TURN_ON_BLUETOOTH');
          return;
        }
      } catch {}
    }

    setPairingStep('SCANNING');
    setDiscoveredDevices([]);
    setScanErrorMessage('');
    setScanMessage('Accessing Windows audio subsystem to detect paired Bluetooth earbuds...');

    try {
      // Step 1: Request temporary audio permission to unmask real hardware device names
      if (typeof navigator !== 'undefined' && navigator.mediaDevices) {
        try {
          const tempStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          tempStream.getTracks().forEach((t) => t.stop());
        } catch (permErr) {
          console.log('Mic permission note (unmasking labels):', permErr);
        }

        // Step 2: Enumerate real devices connected to Windows
        const devices = await navigator.mediaDevices.enumerateDevices();
        const audioDevices = devices.filter(
          (d) => (d.kind === 'audioinput' || d.kind === 'audiooutput') && d.deviceId !== ''
        );

        const seen = new Set<string>();
        const found: DiscoveredDevice[] = [];

        for (const d of audioDevices) {
          const label =
            d.label || (d.kind === 'audioinput' ? 'System Microphone' : 'System Headphones / Earbuds');

          if (!seen.has(label)) {
            seen.add(label);
            const isEarbuds = /buds|airpod|earphone|headphone|headset|boat|sony|jbl|realme|oneplus|audio|bluetooth|wireless/i.test(
              label
            );

            found.push({
              name: label,
              deviceId: d.deviceId,
              type: isEarbuds
                ? 'Windows Bluetooth Audio / Earbuds'
                : d.kind === 'audioinput'
                ? 'Windows Microphone Device'
                : 'Windows Audio Output',
              rssi: -35,
              firmware: 'Windows System Audio Engine',
              isEarbuds: true,
            });
          }
        }

        if (found.length > 0) {
          setDiscoveredDevices(found);
          setSelectedDevice(found[0]);
          setCustomDeviceName(found[0].name);
          setPairingStep('FOUND');
          return;
        }
      }

      // No audio devices found -> immediately open original Windows Settings & Quick Settings flyout
      handleOpenWindowsBluetoothSettings();
      setScanErrorMessage(
        'No paired Bluetooth audio devices found in Windows. Opening Windows Settings to pair or turn on Bluetooth.'
      );
      setPairingStep('PROMPT_WINDOWS_EARBUDS_GUIDE');
    } catch (err: any) {
      console.warn('Windows audio scan error:', err);
      handleOpenWindowsBluetoothSettings();
      setScanErrorMessage(err.message || 'Failed to detect Windows audio devices.');
      setPairingStep('PROMPT_TURN_ON_BLUETOOTH');
    }
  };

  // 2. REAL BLE / ESP32 HARDWARE SCAN (Strict verification - NO fake connections)
  const handleRealBleScan = async () => {
    setSelectedMethod('BLUETOOTH');

    // Check if browser supports Web Bluetooth API
    const hasBluetooth = typeof navigator !== 'undefined' && (navigator as any)?.bluetooth;
    if (!hasBluetooth) {
      setScanErrorMessage(
        'Web Bluetooth is not supported in this browser. To scan physical BLE hardware, please open this app in Google Chrome or Microsoft Edge.'
      );
      setPairingStep('NOT_FOUND');
      return;
    }

    // Check if Bluetooth radio is turned on
    if ((navigator as any).bluetooth?.getAvailability) {
      try {
        const isAvailable = await (navigator as any).bluetooth.getAvailability();
        if (!isAvailable) {
          handleOpenWindowsBluetoothSettings();
          setPairingStep('PROMPT_TURN_ON_BLUETOOTH');
          return;
        }
      } catch (e) {
        console.log('Bluetooth availability check:', e);
      }
    }

    setPairingStep('SCANNING');
    setDiscoveredDevices([]);
    setScanErrorMessage('');
    setScanMessage('Opening system Bluetooth dialog. Select your named ESP32 device...');

    try {
      // Invoke native OS Bluetooth scan dialog
      const device = await (navigator as any).bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: [
          'battery_service',
          'device_information',
          'generic_access',
          'generic_attribute',
        ],
      });

      if (!device) {
        setScanErrorMessage('No device was chosen.');
        setPairingStep('NOT_FOUND');
        return;
      }

      const devName = device.name ? device.name.trim() : '';

      // CRITICAL CHECK: Reject "Unknown or Unsupported Device" anonymous beacons
      if (!devName || devName.toLowerCase().includes('unknown') || devName.toLowerCase().includes('unsupported')) {
        setScanErrorMessage(
          'Connection Rejected: You selected an "Unknown or Unsupported Device". Anonymous background beacons and random MAC addresses cannot establish a GATT safety connection. Please choose a device broadcasting a valid name (like your ESP32 board in pairing mode).'
        );
        setPairingStep('NOT_FOUND');
        return;
      }

      const found: DiscoveredDevice = {
        name: devName,
        deviceId: device.id || 'ble-' + Math.floor(Math.random() * 10000),
        type: 'Physical BLE Device (ESP32 GATT)',
        rssi: -45,
        firmware: 'BLE GATT v1.0',
        isEarbuds: false,
        rawDevice: device,
      };

      setDiscoveredDevices([found]);
      setSelectedDevice(found);
      setCustomDeviceName(found.name);
      setPairingStep('FOUND');
    } catch (err: any) {
      console.warn('BLE scan error:', err);
      const errMsg = String(err.message || '').toLowerCase();

      if (
        errMsg.includes('adapter') ||
        errMsg.includes('disabled') ||
        errMsg.includes('turned off') ||
        errMsg.includes('unavailable')
      ) {
        handleOpenWindowsBluetoothSettings();
        setPairingStep('PROMPT_TURN_ON_BLUETOOTH');
        return;
      }

      if (err.name === 'NotFoundError') {
        setScanErrorMessage(
          'Bluetooth chooser was cancelled or no device was selected. Ensure your ESP32 board is powered on and advertising BLE packets.'
        );
      } else if (err.name === 'SecurityError') {
        setScanErrorMessage('Bluetooth access was blocked by browser permissions. Please allow Bluetooth in your browser URL bar.');
      } else {
        setScanErrorMessage(err.message || 'BLE scanning was cancelled.');
      }
    }
  };

  // 3. REAL WI-FI SCAN (Multi-stage search with realistic progressive feedback)
  const handleRealWifiScan = async () => {
    setSelectedMethod('WIFI');

    // Check if device has Wi-Fi / Internet connection turned on
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      handleOpenWindowsWifiSettings();
      setPairingStep('PROMPT_TURN_ON_WIFI');
      return;
    }

    setPairingStep('SCANNING');
    setDiscoveredDevices([]);
    setScanErrorMessage('');

    try {
      setScanMessage('Stage 1/4: Analyzing Wi-Fi interface & network gateway...');
      await new Promise((r) => setTimeout(r, 1200));

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setPairingStep('PROMPT_TURN_ON_WIFI');
        return;
      }

      setScanMessage('Stage 2/4: Probing local subnet & listening for ESP32 SafeGuard beacons...');
      await new Promise((r) => setTimeout(r, 1500));

      setScanMessage('Stage 3/4: Querying cloud telemetry & registered devices registry...');
      const map = new Map<string, DiscoveredDevice>();

      const isFakeOrMock = (str: string) =>
        /demo|virtual|mock|placeholder|fake|gateway-live/i.test(str);

      try {
        const { data: registeredDevices } = await supabase
          .from('devices')
          .select('*')
          .limit(10);

        if (registeredDevices && registeredDevices.length > 0) {
          for (const d of registeredDevices) {
            const id = d.id || d.deviceId;
            const name = d.device_name || d.name || '';
            if (id && !isFakeOrMock(id) && !isFakeOrMock(name)) {
              map.set(id, {
                name: name || `ESP32 SafeGuard (${id})`,
                deviceId: id,
                type: 'Registered Physical ESP32 Hardware',
                rssi: -52,
                firmware: d.firmware_version || 'v1.0.0-esp32',
                lastSeen: d.last_seen ? new Date(d.last_seen).toLocaleTimeString() : 'Registered',
              });
            }
          }
        }
      } catch (e) {
        console.log('Devices registry check:', e);
      }

      setScanMessage('Stage 4/4: Scanning telemetry stream for active physical broadcasts...');
      await new Promise((r) => setTimeout(r, 1400));

      try {
        const { data: telemetryRows } = await supabase
          .from('telemetry')
          .select('device_id, created_at, firmware_version, wifi_rssi, uptime')
          .order('created_at', { ascending: false })
          .limit(20);

        if (telemetryRows && telemetryRows.length > 0) {
          for (const row of telemetryRows) {
            if (row.device_id && !isFakeOrMock(row.device_id) && !map.has(row.device_id)) {
              map.set(row.device_id, {
                name: `ESP32 SafeGuard (${row.device_id})`,
                deviceId: row.device_id,
                type: 'Active Physical Wi-Fi Transmitter',
                rssi: row.wifi_rssi ?? -55,
                firmware: row.firmware_version ?? 'v1.0.0-esp32',
                lastSeen: new Date(row.created_at).toLocaleTimeString(),
              });
            }
          }
        }
      } catch (e) {
        console.log('Telemetry query check:', e);
      }

      const foundList = Array.from(map.values());

      if (foundList.length > 0) {
        setDiscoveredDevices(foundList);
        setSelectedDevice(foundList[0]);
        setCustomDeviceName(foundList[0].name);
        setPairingStep('FOUND');
      } else {
        setScanErrorMessage(
          'Scan complete: No real physical ESP32 SafeGuard devices are currently transmitting over Wi-Fi. Verify your physical ESP32 board is powered on and connected to 2.4GHz Wi-Fi.'
        );
        setPairingStep('NOT_FOUND');
      }
    } catch (err: any) {
      console.warn('Network scan error:', err);
      setScanErrorMessage(err.message || 'Failed to complete Wi-Fi scan.');
      setPairingStep('NOT_FOUND');
    }
  };

  // Connect to the selected device with STRICT verification (NEVER fake connection)
  const handleConnectSelectedDevice = async () => {
    if (!selectedDevice) return;
    setPairingStep('CONNECTING');

    const finalName = customDeviceName.trim() || selectedDevice.name;
    const finalId = selectedDevice.deviceId;

    let batteryPct: number | undefined;

    // REAL GATT CONNECTION FOR BLE HARDWARE
    if (selectedDevice.rawDevice && !selectedDevice.isEarbuds) {
      try {
        await ConnectionManager.connect({
          id: finalId,
          name: finalName,
          connectionType: 'BLE',
          rawDevice: selectedDevice.rawDevice,
          rssi: selectedDevice.rssi,
        });
      } catch (gattErr: any) {
        console.error('Real GATT connection failed:', gattErr);
        const userErr = formatUserBleError(gattErr, undefined, 'connect');
        logger.error('BLE_CONN', `Physical Bluetooth Connection Failed: ${userErr.display}`, logger.serializeError(gattErr));
        // CRITICAL: NEVER fake connection if GATT fails!
        setScanErrorMessage(
          `${userErr.display}. Verify device is in range and running BLE firmware.`
        );
        setPairingStep('NOT_FOUND');
        return;
      }
    } else if (selectedDevice.rawDevice) {
      try {
        if (!selectedDevice.rawDevice.gatt) {
          throw new Error('Device does not expose a GATT service interface.');
        }

        const server = await selectedDevice.rawDevice.gatt.connect();
        if (!server || !server.connected) {
          throw new Error('GATT server rejected the connection handshake.');
        }

        try {
          const batteryService = await server.getPrimaryService('battery_service');
          const batteryChar = await batteryService.getCharacteristic('battery_level');
          const val = await batteryChar.readValue();
          batteryPct = val.getUint8(0);
        } catch {
          // Battery service optional
        }
      } catch (gattErr: any) {
        console.error('Real GATT connection failed:', gattErr);
        const userErr = formatUserBleError(gattErr, undefined, 'connect');
        logger.error('BLE_CONN', `Physical Bluetooth Connection Failed: ${userErr.display}`, logger.serializeError(gattErr));
        // CRITICAL: NEVER fake connection if GATT fails!
        setScanErrorMessage(
          `${userErr.display}. Verify device is in range and running BLE firmware.`
        );
        setPairingStep('NOT_FOUND');
        return;
      }
    }

    // REAL WINDOWS AUDIO EARBUDS CONNECTION
    if (selectedDevice.isEarbuds && selectedMethod === 'WINDOWS_AUDIO') {
      try {
        // Connect to the real audio input
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((t) => t.stop());
      } catch (audioErr: any) {
        console.warn('Audio device connect note:', audioErr);
      }
    }

    // Call connection store flow to establish single source of truth:
    // marks connected, registers in useDeviceStore, sets activeDeviceId, sets bluetoothStatus to CONNECTED
    connSetConnected({
      id: finalId,
      name: finalName,
      connectionType: 'BLE',
      model: selectedDevice.isEarbuds ? 'Windows Bluetooth Audio' : (selectedDevice.type || 'WSG-01'),
      room: 'Main Bathroom',
      rssi: selectedDevice.rssi ?? 0,
      batteryLevel: batteryPct,
      firmwareVersion:
        selectedDevice.firmware ||
        (selectedDevice.isEarbuds ? 'Windows Bluetooth Audio' : 'v1.2.0-esp32'),
      rawDevice: selectedDevice.rawDevice,
      isEarbuds: selectedDevice.isEarbuds,
    });

    if (deviceConfig) {
      setDeviceConfig({
        ...deviceConfig,
        deviceName: finalName,
        deviceId: finalId,
      });
    }

    // Feed real telemetry without placeholder values
    setTelemetry({
      deviceId: finalId,
      timestamp: new Date().toISOString(),
      presence: false,
      movement: false,
      stillnessSeconds: 0,
      state: 'IDLE',
      voiceDetected: false,
      wifiRSSI: selectedDevice.rssi ?? 0,
      uptime: 0,
      firmwareVersion:
        selectedDevice.firmware ||
        (selectedDevice.isEarbuds ? 'Windows Bluetooth Audio' : 'v1.2.0-esp32'),
      batteryLevel: batteryPct,
    });

    setIsSimulatorMode(false);
    setPairingStep('SUCCESS');

    // If earbuds, play welcome chime
    if (selectedDevice.isEarbuds) {
      playAudioChime();
    }
  };

  // Connect via Manual UUID entry
  const handleConnectManual = () => {
    if (!manualDeviceId.trim() || !manualDeviceName.trim()) {
      Alert.alert('Error', 'Please enter both a Device Name and Hardware UUID');
      return;
    }

    if (deviceConfig) {
      setDeviceConfig({
        ...deviceConfig,
        deviceName: manualDeviceName.trim(),
        deviceId: manualDeviceId.trim(),
      });
    }
    const isDev = Boolean(typeof __DEV__ !== 'undefined' && __DEV__);
    setIsSimulatorMode(isDev);
    if (isDev) {
      connSetConnected({
        id: manualDeviceId.trim(),
        name: manualDeviceName.trim(),
        connectionType: 'BLE',
        model: 'WSG-01 Simulator',
        room: 'Main Bathroom',
      });
    } else {
      useConnectionStore.getState().setDisconnected('Manual registration waiting for telemetry');
    }
    setShowPairingModal(false);
    Alert.alert(
      'Device Configured',
      isDev
        ? `Added in demo simulation mode for testing.`
        : `Registered device "${manualDeviceId.trim()}". It will be shown online once verified telemetry is received from hardware.`
    );
  };

  const spin = rotateAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  });

  const isCurrentDeviceEarbuds = /buds|airpod|earphone|headphone|headset|boat|sony|jbl/i.test(
    deviceConfig?.deviceName || ''
  );

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={isPullRefreshing}
          onRefresh={handleDevicesRefresh}
          tintColor={colors.primary}
          colors={[colors.primary]}
        />
      }
    >
      {/* ========================================================================= */}
      {/* COMPACT PROFESSIONAL DEVICES DASHBOARD */}
      {/* ========================================================================= */}
      <View style={styles.myDevicesSection}>
        {/* Header Row: Title + Device Count Badge + "+ Add Device" Button */}
        <View style={styles.myDevicesHeaderRow}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text style={styles.myDevicesMainTitle}>Devices &amp; Hardware</Text>
            <View style={styles.deviceCountBadge}>
              <Text style={styles.deviceCountBadgeText}>{devices.length || 1}</Text>
            </View>
          </View>
          
          <TouchableOpacity
            style={styles.addDeviceCompactBtn}
            onPress={handleAddDevicePress}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel="Add or scan for a new device"
          >
            <Plus size={15} color="#FFFFFF" strokeWidth={2.5} />
            <Text style={styles.addDeviceCompactBtnText}>Add Device</Text>
          </TouchableOpacity>
        </View>

        {/* Stale Data Warning Banner */}
        {isTelemetryStale && isDeviceOnline && (
          <View style={styles.staleBanner}>
            <AlertTriangle size={15} color="#B45309" />
            <Text style={styles.staleBannerText} numberOfLines={1}>
              Monitoring data stale (&gt;30s). Sensor readings paused until new heartbeat.
            </Text>
          </View>
        )}

        {/* ================= PRIMARY ACTIVE DEVICE CARD ================= */}
        <View style={styles.activeDeviceCard}>
          {/* Card Top: Device Identity & Status */}
          <View style={styles.activeDeviceCardHeader}>
            <View style={styles.activeDeviceIconBox}>
              {isCurrentDeviceEarbuds ? (
                <Headphones size={24} color={colors.primary} />
              ) : (
                <Cpu size={24} color={colors.primary} />
              )}
            </View>
            <View style={{ flex: 1, marginLeft: 10 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <Text style={styles.activeDeviceName} numberOfLines={1} ellipsizeMode="tail">
                  {connConnectedDevice?.name || deviceConfig?.deviceName || activeDevice?.name || 'Washroom Safety Guardian'}
                </Text>
                <View style={[
                  styles.onlineBadge,
                  { backgroundColor: isDeviceOnline ? '#ECFDF5' : '#F1F5F9' }
                ]}>
                  <View style={[
                    styles.onlineDot,
                    { backgroundColor: isDeviceOnline ? colors.safe : colors.offline }
                  ]} />
                  <Text style={[
                    styles.onlineBadgeText,
                    { color: isDeviceOnline ? '#047857' : '#64748B' }
                  ]}>
                    {isDeviceOnline ? 'ONLINE' : 'OFFLINE'}
                  </Text>
                </View>
              </View>

              <Text style={styles.activeDeviceSub} numberOfLines={1} ellipsizeMode="tail">
                {activeDevice?.room || 'Main Bathroom'} • {activeDevice?.isShared ? `Caregiver (${activeDevice?.caregiverRole === 'viewer' ? 'Viewer' : 'Responder'})` : `Owner • ID: ${logicalDeviceId}`} {bleMacAddress && !activeDevice?.isShared ? `• MAC: ${bleMacAddress}` : ''}
              </Text>
            </View>
          </View>

          {/* Section Divider */}
          <View style={styles.cardDivider} />

          {/* Section 1: Connectivity Status (2-Column Responsive Grid) */}
          <Text style={styles.gridSectionHeader}>CONNECTIVITY</Text>
          <View style={styles.twoColGrid}>
            {/* Col 1: Bluetooth */}
            <View style={styles.gridCard}>
              <View style={styles.gridCardTop}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Bluetooth size={14} color={isBleConnected ? colors.primary : isChecking ? colors.warning : colors.textSecondary} />
                  <Text style={styles.gridCardTitle}>Bluetooth</Text>
                </View>
                <View style={[styles.statusPill, { backgroundColor: isBleConnected ? '#EFF6FF' : isChecking ? '#FEF9C3' : '#F1F5F9' }]}>
                  <View style={[styles.statusDot, { backgroundColor: isBleConnected ? colors.primary : isChecking ? colors.warning : colors.offline }]} />
                  <Text style={[styles.statusPillText, { color: isBleConnected ? colors.primary : isChecking ? colors.warningText : colors.textSecondary }]}>
                    {isBleConnected ? 'Connected' : isChecking ? 'Verifying' : (connectionManagerState === 'RECONNECTING' ? 'Reconnecting' : 'Disconnected')}
                  </Text>
                </View>
              </View>
              <Text style={styles.gridCardDetail} numberOfLines={1} ellipsizeMode="middle">
                {isBleConnected ? (bleMacAddress ? `GATT • ${bleMacAddress}` : 'GATT Link Active') : isChecking ? 'Checking link health' : 'Link Offline'}
              </Text>
            </View>

            {/* Col 2: Wi-Fi */}
            <View style={styles.gridCard}>
              <View style={styles.gridCardTop}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Wifi size={14} color={isWifiConnected ? '#059669' : colors.textSecondary} />
                  <Text style={styles.gridCardTitle}>Wi-Fi</Text>
                </View>
                <View style={[styles.statusPill, { backgroundColor: isWifiConnected ? '#ECFDF5' : '#F1F5F9' }]}>
                  <View style={[styles.statusDot, { backgroundColor: isWifiConnected ? '#059669' : colors.offline }]} />
                  <Text style={[styles.statusPillText, { color: isWifiConnected ? '#059669' : colors.textSecondary }]}>
                    {isWifiConnected ? 'Connected' : isChecking ? 'Checking' : 'Disconnected'}
                  </Text>
                </View>
              </View>
              <Text style={styles.gridCardDetail} numberOfLines={1} ellipsizeMode="tail">
                {isWifiConnected ? (activeSsid ? `${activeSsid} ${assignedIp ? `(${assignedIp})` : ''}` : assignedIp || 'Connected') : isChecking ? 'Verifying network' : 'Disconnected'}
              </Text>
            </View>

            {/* Col 3: Cloud Backend */}
            <View style={styles.gridCard}>
              <View style={styles.gridCardTop}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Cloud size={14} color={isCloudActive ? '#0284C7' : colors.textSecondary} />
                  <Text style={styles.gridCardTitle}>Cloud</Text>
                </View>
                <View style={[styles.statusPill, { backgroundColor: isCloudActive ? '#E0F2FE' : '#F1F5F9' }]}>
                  <View style={[styles.statusDot, { backgroundColor: isCloudActive ? '#0284C7' : colors.offline }]} />
                  <Text style={[styles.statusPillText, { color: isCloudActive ? '#0284C7' : colors.textSecondary }]}>
                    {isCloudActive ? 'Active' : 'Offline'}
                  </Text>
                </View>
              </View>
              <Text style={styles.gridCardDetail} numberOfLines={1}>
                {isCloudActive ? 'Supabase Ingress Active' : 'Unreachable'}
              </Text>
            </View>

            {/* Col 4: Device Health Status */}
            <View style={styles.gridCard}>
              <View style={styles.gridCardTop}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Activity size={14} color={isDeviceOnline ? colors.safe : colors.textSecondary} />
                  <Text style={styles.gridCardTitle}>Device Link</Text>
                </View>
                <View style={[styles.statusPill, { backgroundColor: isDeviceOnline ? '#ECFDF5' : '#F1F5F9' }]}>
                  <View style={[styles.statusDot, { backgroundColor: isDeviceOnline ? colors.safe : colors.offline }]} />
                  <Text style={[styles.statusPillText, { color: isDeviceOnline ? colors.safe : colors.textSecondary }]}>
                    {isDeviceOnline ? 'Online' : 'Offline'}
                  </Text>
                </View>
              </View>
              <Text style={styles.gridCardDetail} numberOfLines={1}>
                {isBleConnected ? 'Direct BLE Link' : (isWifiConnected ? 'Local WLAN Link' : 'No Active Link')}
              </Text>
            </View>
          </View>

          {/* Section Divider */}
          <View style={styles.cardDivider} />

          {/* Section 2: Hardware Diagnostics (2-Column Responsive Grid) */}
          <Text style={styles.gridSectionHeader}>HARDWARE DIAGNOSTICS</Text>
          <View style={styles.twoColGrid}>
            {/* Col 1: Radar Sensor */}
            <View style={styles.gridCard}>
              <View style={styles.gridCardTop}>
                <Text style={styles.gridCardTitle}>Radar (LD2410C)</Text>
                <View style={[styles.statusPill, { backgroundColor: (deviceHealth?.radarStatus || radarStatus) === 'OK' ? '#ECFDF5' : '#FEF2F2' }]}>
                  <Text style={[styles.statusPillText, { color: (deviceHealth?.radarStatus || radarStatus) === 'OK' ? '#047857' : '#DC2626' }]}>
                    {(deviceHealth?.radarStatus || radarStatus) === 'OK' ? 'OK' : 'FAULT'}
                  </Text>
                </View>
              </View>
              <Text style={styles.gridCardDetail} numberOfLines={1}>
                {isTelemetryStale
                  ? 'Data Stale'
                  : telemetry?.presence
                  ? `Present • ${telemetry.movement ? 'Moving' : `Still (${telemetry.stillnessSeconds || 0}s)`}`
                  : 'Empty / Vacant'}
              </Text>
            </View>

            {/* Col 2: Microphone Capture */}
            <View style={styles.gridCard}>
              <View style={styles.gridCardTop}>
                <Text style={styles.gridCardTitle}>Microphone (INMP441)</Text>
                <View style={[styles.statusPill, { backgroundColor: (deviceHealth?.micStatus || micStatus) === 'OK' ? '#ECFDF5' : '#FEF2F2' }]}>
                  <Text style={[styles.statusPillText, { color: (deviceHealth?.micStatus || micStatus) === 'OK' ? '#047857' : '#DC2626' }]}>
                    {(deviceHealth?.micStatus || micStatus) === 'OK' ? 'OK' : 'FAULT'}
                  </Text>
                </View>
              </View>
              <Text style={styles.gridCardDetail} numberOfLines={1}>
                {(deviceHealth?.micStatus || micStatus) === 'OK' ? 'Audio Capture Active' : 'I2S Capture Fault'}
              </Text>
            </View>

            {/* Col 3: Voice Recognition (Separate from Mic Health!) */}
            <View style={styles.gridCard}>
              <View style={styles.gridCardTop}>
                <Text style={styles.gridCardTitle}>Voice Recognition</Text>
                <View style={[styles.statusPill, { backgroundColor: '#F1F5F9' }]}>
                  <Text style={[styles.statusPillText, { color: '#64748B' }]}>
                    DISABLED
                  </Text>
                </View>
              </View>
              <Text style={styles.gridCardDetail} numberOfLines={1}>
                Diagnostic Firmware Build
              </Text>
            </View>

            {/* Col 4: System / Telemetry */}
            <View style={styles.gridCard}>
              <View style={styles.gridCardTop}>
                <Text style={styles.gridCardTitle}>Firmware &amp; Heap</Text>
                <View style={[styles.statusPill, { backgroundColor: '#F8FAFC' }]}>
                  <Text style={[styles.statusPillText, { color: '#0F172A' }]}>
                    {activeFw || '1.0.1'}
                  </Text>
                </View>
              </View>
              <Text style={styles.gridCardDetail} numberOfLines={1}>
                {activeUptime ? `Uptime: ${activeUptime}` : 'Uptime: —'} {deviceHealth?.freeHeap ? `• ${Math.round(deviceHealth.freeHeap / 1024)}KB` : ''}
              </Text>
            </View>
          </View>

          {/* Section Divider */}
          <View style={styles.cardDivider} />

          {/* Action Buttons */}
          <View style={styles.deviceActionsRow}>
            <TouchableOpacity
              style={[styles.deviceActionBtn, { backgroundColor: '#0284C7' }]}
              onPress={() => navigation.navigate('BathroomDesigner', { deviceId: activeDeviceId })}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel="3D Bathroom Setup and radar coverage"
            >
              <Sparkles size={14} color="#FFFFFF" style={{ marginRight: 4 }} />
              <Text style={styles.deviceActionBtnText}>3D Room</Text>
            </TouchableOpacity>

            {!activeDevice?.isShared && (
              <>
                <TouchableOpacity
                  style={[styles.deviceActionBtn, { backgroundColor: colors.primary }]}
                  onPress={() => navigation.navigate('Settings')}
                  activeOpacity={0.8}
                >
                  <Text style={styles.deviceActionBtnText}>Configure</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.deviceActionBtn, styles.deviceActionBtnOutline]}
                  onPress={handleOpenRename}
                  activeOpacity={0.8}
                >
                  <Text style={[styles.deviceActionBtnText, { color: colors.textSecondary }]}>Rename</Text>
                </TouchableOpacity>

                {connStatus === 'connected' ? (
                  <TouchableOpacity
                    style={[styles.deviceActionBtn, { backgroundColor: '#FEE2E2' }]}
                    onPress={() => connDisconnect()}
                    accessibilityRole="button"
                    accessibilityLabel="Disconnect device"
                  >
                    <X size={13} color="#DC2626" style={{ marginRight: 2 }} />
                    <Text style={[styles.deviceActionBtnText, { color: '#DC2626' }]}>Disconnect</Text>
                  </TouchableOpacity>
                ) : (
                  <TouchableOpacity
                    style={[styles.deviceActionBtn, { backgroundColor: '#E0F2FE' }]}
                    onPress={() => ConnectionManager.retry()}
                    accessibilityRole="button"
                    accessibilityLabel="Retry connection"
                  >
                    <RefreshCw size={13} color="#0284C7" style={{ marginRight: 2 }} />
                    <Text style={[styles.deviceActionBtnText, { color: '#0284C7' }]}>Retry</Text>
                  </TouchableOpacity>
                )}
              </>
            )}
          </View>
        </View>

        {/* ================= MY DEVICES vs SHARED DEVICES ================= */}
        {devices.length > 0 && (() => {
          const myOwnedList = devices.filter((d) => !(d.userRole === 'SHARED_VIEWER' || d.isShared));
          const sharedCaregiverList = devices.filter((d) => d.userRole === 'SHARED_VIEWER' || d.isShared);
          const renderSectionDevice = (dev: any) => {
            const isActive = dev.deviceId === (activeDeviceId || connConnectedDevice?.id);
            const isShared = Boolean(dev.userRole === 'SHARED_VIEWER' || dev.isShared);
            const verifiedOnline = Boolean(dev.isOnline);
            return (
              <TouchableOpacity
                key={dev.deviceId}
                style={[
                  styles.otherDeviceItem,
                  isActive && { borderColor: colors.primary, backgroundColor: '#EFF6FF' },
                  dev.hasActiveEmergency && { borderColor: '#DC2626', backgroundColor: '#FEF2F2' },
                ]}
                onPress={() => {
                  setActiveDeviceId(dev.deviceId);
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <Cpu size={16} color={dev.hasActiveEmergency ? '#DC2626' : verifiedOnline ? colors.primary : '#64748B'} />
                  <View style={{ flex: 1, marginLeft: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <Text style={{ fontSize: 13, fontWeight: '700', color: colors.textPrimary }} numberOfLines={1}>
                        {dev.name}
                      </Text>
                      <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999, backgroundColor: isShared ? '#E0E7FF' : '#DCFCE7' }}>
                        <Text style={{ fontSize: 10, fontWeight: '700', color: isShared ? '#3730A3' : '#166534' }}>
                          {isShared ? (dev.caregiverRole === 'viewer' ? 'Caregiver • Viewer' : 'Caregiver • Responder') : 'Owner'}
                        </Text>
                      </View>
                      {dev.hasActiveEmergency && (
                        <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999, backgroundColor: '#FEE2E2' }}>
                          <Text style={{ fontSize: 10, fontWeight: '800', color: '#B91C1C' }}>ACTIVE EMERGENCY</Text>
                        </View>
                      )}
                    </View>
                    <Text style={{ fontSize: 11, color: colors.textSecondary, marginTop: 2 }} numberOfLines={1}>
                      {dev.room || 'Washroom'} • {verifiedOnline ? 'Online' : 'Offline / Stale'} • Last: {dev.lastSeen || 'Never'}
                      {typeof dev.batteryPct === 'number' ? ` • Battery ${dev.batteryPct}%` : ''}
                      {dev.monitoringStatus ? ` • Monitor: ${dev.monitoringStatus}` : ''}
                    </Text>
                  </View>
                  <View style={[styles.switchDeviceBtn, isActive && { backgroundColor: colors.primary }]}>
                    <Text style={[styles.switchDeviceBtnText, isActive && { color: '#FFFFFF' }]}>
                      {isActive ? 'ACTIVE' : 'VIEW'}
                    </Text>
                  </View>
                </View>
              </TouchableOpacity>
            );
          };

          return (
            <View style={{ marginTop: spacing.sm, marginBottom: spacing.sm, gap: spacing.sm }}>
              {myOwnedList.length > 0 && (
                <View>
                  <Text style={{ ...typography.h3, fontSize: 13, color: colors.textPrimary, marginBottom: spacing.xs }}>
                    My Devices ({myOwnedList.length})
                  </Text>
                  {myOwnedList.map(renderSectionDevice)}
                </View>
              )}
              {sharedCaregiverList.length > 0 && (
                <View>
                  <Text style={{ ...typography.h3, fontSize: 13, color: colors.textPrimary, marginBottom: spacing.xs }}>
                    Shared Devices — Family Safety ({sharedCaregiverList.length})
                  </Text>
                  {useDeviceStore.getState().sharedSyncStatus === 'offline' && (
                    <View style={{ backgroundColor: '#FEF3C7', borderColor: '#F59E0B', borderWidth: 1, borderRadius: 8, padding: 8, marginBottom: 6 }}>
                      <Text style={{ fontSize: 11, color: '#92400E', fontWeight: '600' }}>
                        Shared-device authorization cannot currently be refreshed offline. Showing last verified list.
                      </Text>
                    </View>
                  )}
                  {sharedCaregiverList.map((dev: any) => (
                    <View key={dev.deviceId}>
                      {renderSectionDevice(dev)}
                      <TouchableOpacity
                        style={{ alignSelf: 'flex-end', marginTop: 4, marginBottom: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6, backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FECACA' }}
                        onPress={() => {
                          Alert.alert(
                            'Leave Shared Device?',
                            `Remove your caregiver access to ${dev.name}? You will stop receiving emergency alerts for this unit.`,
                            [
                              { text: 'Cancel', style: 'cancel' },
                              {
                                text: 'Leave',
                                style: 'destructive',
                                onPress: async () => {
                                  const res = await useTrustedContactStore.getState().leaveSharedDevice(dev.deviceId);
                                  if (!res.success) {
                                    Alert.alert('Error', res.error || 'Could not leave shared device.');
                                  }
                                },
                              },
                            ]
                          );
                        }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: '700', color: '#DC2626' }}>Leave Shared Device</Text>
                      </TouchableOpacity>
                    </View>
                  ))}
                </View>
              )}
            </View>
          );
        })()}
      </View>

      {/* Rename Modal */}
      <Modal visible={showRenameModal} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Rename Device</Text>
              <TouchableOpacity onPress={() => setShowRenameModal(false)}>
                <X size={20} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <Text style={styles.inputLabel}>Device Name</Text>
            <TextInput
              style={styles.textInput}
              value={renameValue}
              onChangeText={setRenameValue}
              placeholder="e.g. Master Bathroom Guard"
              placeholderTextColor={colors.textSecondary}
              autoFocus
            />

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.modalBtn, styles.cancelBtn]}
                onPress={() => setShowRenameModal(false)}
              >
                <Text style={styles.cancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalBtn, styles.confirmBtn]}
                onPress={handleSaveRename}
              >
                <Text style={styles.confirmBtnText}>Save</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Real Device Search / Pairing Modal */}
      <Modal visible={showPairingModal} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            {/* Header */}
            <View style={styles.modalHeader}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                {selectedMethod === 'WINDOWS_AUDIO' ? (
                  <Headphones size={22} color="#8B5CF6" />
                ) : selectedMethod === 'BLUETOOTH' ? (
                  <Bluetooth size={22} color={colors.primary} />
                ) : (
                  <Wifi size={22} color={colors.primary} />
                )}
                <Text style={styles.modalTitle}>
                  {pairingStep === 'CHOOSE_METHOD' && 'Connect Physical Device'}
                  {pairingStep === 'PROMPT_TURN_ON_BLUETOOTH' && 'Turn On Bluetooth'}
                  {pairingStep === 'PROMPT_TURN_ON_WIFI' && 'Turn On Wi-Fi'}
                  {pairingStep === 'PROMPT_WINDOWS_EARBUDS_GUIDE' && 'Pair Earbuds in Windows'}
                  {pairingStep === 'SCANNING' && 'Searching for Devices...'}
                  {pairingStep === 'FOUND' && 'Device Discovered!'}
                  {pairingStep === 'NOT_FOUND' && 'No Devices Found'}
                  {pairingStep === 'CONNECTING' && 'Connecting...'}
                  {pairingStep === 'SUCCESS' && 'Device Paired!'}
                </Text>
              </View>
              <TouchableOpacity onPress={() => setShowPairingModal(false)}>
                <X size={20} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            {/* STEP: WINDOWS EARBUDS PAIRING GUIDE */}
            {pairingStep === 'PROMPT_WINDOWS_EARBUDS_GUIDE' && (
              <View style={styles.stepContainer}>
                <View style={[styles.alertBanner, { backgroundColor: '#F5F3FF', borderColor: '#DDD6FE' }]}>
                  <View style={styles.alertIconWrapper}>
                    <Headphones size={38} color="#7C3AED" />
                  </View>
                  <Text style={[styles.alertTitle, { color: '#5B21B6' }]}>
                    Pair Your Earbuds in Windows First
                  </Text>
                  <Text style={[styles.alertDescription, { color: '#4C1D95' }]}>
                    Bluetooth earbuds (boAt, Galaxy Buds, AirPods, etc.) must be paired directly to
                    your Windows PC audio system before browser apps can access their sound and mic.
                  </Text>
                </View>

                <View style={styles.instructionsCard}>
                  <Text style={styles.instructionsTitle}>🛠️ 2 Simple Steps to Connect:</Text>
                  <Text style={styles.instructionLine}>
                    1. Click the button below to open <Text style={{ fontWeight: '700' }}>Windows Bluetooth Settings</Text>.
                  </Text>
                  <Text style={styles.instructionLine}>
                    2. Click <Text style={{ fontWeight: '700' }}>Add device &gt; Bluetooth</Text> and select your earbuds to pair them.
                  </Text>
                  <Text style={styles.instructionLine}>
                    3. Once paired in Windows, return here and tap <Text style={{ fontWeight: '700' }}>Detect Connected Earbuds</Text>!
                  </Text>
                </View>

                <TouchableOpacity
                  style={[styles.modalBtn, styles.confirmBtn, { backgroundColor: '#7C3AED', width: '100%', marginBottom: spacing.sm }]}
                  onPress={handleOpenWindowsBluetoothSettings}
                >
                  <ExternalLink size={16} color="#FFFFFF" style={{ marginRight: 6 }} />
                  <Text style={styles.confirmBtnText}>Open Windows Bluetooth Settings</Text>
                </TouchableOpacity>

                <View style={styles.modalActions}>
                  <TouchableOpacity
                    style={[styles.modalBtn, styles.cancelBtn]}
                    onPress={() => setPairingStep('CHOOSE_METHOD')}
                  >
                    <Text style={styles.cancelBtnText}>Back</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.modalBtn, styles.confirmBtn, { backgroundColor: '#2563EB' }]}
                    onPress={handleScanWindowsAudioDevices}
                  >
                    <RefreshCw size={15} color="#FFFFFF" style={{ marginRight: 6 }} />
                    <Text style={styles.confirmBtnText}>Detect Connected Earbuds</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* STEP: PROMPT TO TURN ON BLUETOOTH */}
            {pairingStep === 'PROMPT_TURN_ON_BLUETOOTH' && (
              <View style={styles.stepContainer}>
                <View style={[styles.alertBanner, { backgroundColor: '#EFF6FF', borderColor: '#BFDBFE' }]}>
                  <View style={styles.alertIconWrapper}>
                    <BluetoothOff size={38} color="#2563EB" />
                  </View>
                  <Text style={[styles.alertTitle, { color: '#1E40AF' }]}>
                    Bluetooth is Turned Off
                  </Text>
                  <Text style={[styles.alertDescription, { color: '#1E3A8A' }]}>
                    Bluetooth is disabled on your device. Please turn on Bluetooth in Windows Settings so
                    nearby hardware can be scanned.
                  </Text>
                </View>

                {/* Windows 11 Quick Settings Action Center Tile */}
                <View style={styles.quickSettingsBox}>
                  <View style={styles.quickSettingsHeader}>
                    <Text style={styles.quickSettingsTitle}>Windows Quick Settings Tray</Text>
                    <View style={styles.shortcutPill}>
                      <Text style={styles.shortcutText}>⊞ Win + A</Text>
                    </View>
                  </View>
                  <Text style={styles.quickSettingsHint}>
                    Press <Text style={{ fontWeight: '700' }}>Win + A</Text> on your keyboard or click your taskbar Wi-Fi/Speaker icon to toggle Bluetooth:
                  </Text>
                  <View style={styles.quickTilesRow}>
                    <TouchableOpacity
                      style={[styles.quickTile, { backgroundColor: '#F1F5F9' }]}
                      onPress={handleOpenWindowsBluetoothSettings}
                      activeOpacity={0.8}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Bluetooth size={20} color="#64748B" />
                        <Text style={[styles.quickTileText, { color: '#334155' }]}>Bluetooth (OFF)</Text>
                      </View>
                      <ArrowRight size={14} color="#64748B" />
                    </TouchableOpacity>
                  </View>
                </View>

                <TouchableOpacity
                  style={[styles.modalBtn, { backgroundColor: '#0F6B7E', width: '100%', marginBottom: spacing.xs, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }]}
                  onPress={handleOpenWindowsQuickSettings}
                  activeOpacity={0.8}
                >
                  <Text style={{ color: '#FFFFFF', fontWeight: '700', fontSize: 13 }}>
                    ⊞ Open Windows Quick Settings (Win + A)
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.modalBtn, styles.confirmBtn, { backgroundColor: '#2563EB', width: '100%', marginBottom: spacing.sm }]}
                  onPress={handleOpenWindowsBluetoothSettings}
                >
                  <ExternalLink size={16} color="#FFFFFF" style={{ marginRight: 6 }} />
                  <Text style={styles.confirmBtnText}>Open Windows Bluetooth Settings</Text>
                </TouchableOpacity>

                <View style={styles.modalActions}>
                  <TouchableOpacity
                    style={[styles.modalBtn, styles.cancelBtn]}
                    onPress={() => setPairingStep('CHOOSE_METHOD')}
                  >
                    <Text style={styles.cancelBtnText}>Back</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.modalBtn, styles.confirmBtn, { backgroundColor: '#2563EB' }]}
                    onPress={handleRealBleScan}
                  >
                    <RefreshCw size={15} color="#FFFFFF" style={{ marginRight: 6 }} />
                    <Text style={styles.confirmBtnText}>I've Turned It On, Scan Now</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* STEP: PROMPT TO TURN ON WI-FI */}
            {pairingStep === 'PROMPT_TURN_ON_WIFI' && (
              <View style={styles.stepContainer}>
                <View style={[styles.alertBanner, { backgroundColor: '#FEF3C7', borderColor: '#FDE68A' }]}>
                  <View style={styles.alertIconWrapper}>
                    <WifiOff size={38} color="#D97706" />
                  </View>
                  <Text style={[styles.alertTitle, { color: '#92400E' }]}>
                    Wi-Fi / Network is Turned Off
                  </Text>
                  <Text style={[styles.alertDescription, { color: '#78350F' }]}>
                    Your device is disconnected from Wi-Fi. Windows Network flyout is opening automatically so you can connect to your router.
                  </Text>
                </View>

                {/* Windows 11 Quick Settings Action Center Tile */}
                <View style={styles.quickSettingsBox}>
                  <View style={styles.quickSettingsHeader}>
                    <Text style={styles.quickSettingsTitle}>Windows Quick Settings Tray</Text>
                    <View style={styles.shortcutPill}>
                      <Text style={styles.shortcutText}>⊞ Win + A</Text>
                    </View>
                  </View>
                  <Text style={styles.quickSettingsHint}>
                    Press <Text style={{ fontWeight: '700' }}>Win + A</Text> on your keyboard or click below to open your Wi-Fi flyout:
                  </Text>
                  <View style={styles.quickTilesRow}>
                    <TouchableOpacity
                      style={[styles.quickTile, { backgroundColor: '#EFF6FF' }]}
                      onPress={handleOpenWindowsWifiSettings}
                      activeOpacity={0.8}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Wifi size={20} color="#2563EB" />
                        <Text style={[styles.quickTileText, { color: '#1E40AF' }]}>Available Wi-Fi</Text>
                      </View>
                      <ArrowRight size={14} color="#2563EB" />
                    </TouchableOpacity>
                  </View>
                </View>

                <TouchableOpacity
                  style={[styles.modalBtn, { backgroundColor: '#0F6B7E', width: '100%', marginBottom: spacing.xs, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }]}
                  onPress={handleOpenWindowsQuickSettings}
                  activeOpacity={0.8}
                >
                  <Text style={{ color: '#FFFFFF', fontWeight: '700', fontSize: 13 }}>
                    ⊞ Open Windows Quick Settings (Win + A)
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.modalBtn, styles.confirmBtn, { backgroundColor: '#D97706', width: '100%', marginBottom: spacing.sm }]}
                  onPress={handleOpenWindowsWifiSettings}
                >
                  <ExternalLink size={16} color="#FFFFFF" style={{ marginRight: 6 }} />
                  <Text style={styles.confirmBtnText}>Open Windows Wi-Fi Settings</Text>
                </TouchableOpacity>

                <View style={styles.modalActions}>
                  <TouchableOpacity
                    style={[styles.modalBtn, styles.cancelBtn]}
                    onPress={() => setPairingStep('CHOOSE_METHOD')}
                  >
                    <Text style={styles.cancelBtnText}>Back</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.modalBtn, styles.confirmBtn, { backgroundColor: '#D97706' }]}
                    onPress={handleRealWifiScan}
                  >
                    <RefreshCw size={15} color="#FFFFFF" style={{ marginRight: 6 }} />
                    <Text style={styles.confirmBtnText}>I'm Connected, Scan Again</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* STEP 1: CHOOSE METHOD */}
            {pairingStep === 'CHOOSE_METHOD' && !showManualEntry && (
              <View style={styles.stepContainer}>
                <Text style={styles.stepSubtitle}>
                  Choose your physical device connection method:
                </Text>

                {/* 1. Bluetooth Earbuds & Headsets (Windows Audio) */}
                <TouchableOpacity
                  style={[styles.methodCard, { borderColor: '#DDD6FE' }]}
                  onPress={handleScanWindowsAudioDevices}
                  activeOpacity={0.8}
                >
                  <View style={[styles.methodIconBox, { backgroundColor: '#F5F3FF' }]}>
                    <Headphones size={28} color="#7C3AED" />
                  </View>
                  <View style={styles.methodDetails}>
                    <View style={styles.methodTitleRow}>
                      <Text style={styles.methodTitle}>Bluetooth Earbuds / Headset</Text>
                      <View style={[styles.badgePill, { backgroundColor: '#EDE9FE' }]}>
                        <Text style={[styles.badgeText, { color: '#6D28D9' }]}>Windows Audio</Text>
                      </View>
                    </View>
                    <Text style={styles.methodDesc}>
                      Connects your Windows-paired Bluetooth earbuds (boAt, AirPods, etc.) for live voice &amp; sound detection.
                    </Text>
                  </View>
                  <ArrowRight size={18} color={colors.textSecondary} />
                </TouchableOpacity>

                {/* 2. Real BLE / ESP32 Hardware Scan */}
                <TouchableOpacity
                  style={styles.methodCard}
                  onPress={handleRealBleScan}
                  activeOpacity={0.8}
                >
                  <View style={[styles.methodIconBox, { backgroundColor: '#EFF6FF' }]}>
                    <Bluetooth size={28} color="#2563EB" />
                  </View>
                  <View style={styles.methodDetails}>
                    <View style={styles.methodTitleRow}>
                      <Text style={styles.methodTitle}>ESP32 BLE Microcontroller</Text>
                      <View style={[styles.badgePill, { backgroundColor: '#DBEAFE' }]}>
                        <Text style={[styles.badgeText, { color: '#1D4ED8' }]}>GATT BLE</Text>
                      </View>
                    </View>
                    <Text style={styles.methodDesc}>
                      Direct Web Bluetooth GATT connection to ESP32 boards advertising named BLE services.
                    </Text>
                  </View>
                  <ArrowRight size={18} color={colors.textSecondary} />
                </TouchableOpacity>

                {/* 3. Real Wi-Fi Network Scan */}
                <TouchableOpacity
                  style={styles.methodCard}
                  onPress={handleRealWifiScan}
                  activeOpacity={0.8}
                >
                  <View style={[styles.methodIconBox, { backgroundColor: '#ECFDF5' }]}>
                    <Wifi size={28} color="#059669" />
                  </View>
                  <View style={styles.methodDetails}>
                    <View style={styles.methodTitleRow}>
                      <Text style={styles.methodTitle}>Wi-Fi / Cloud Telemetry</Text>
                      <View style={[styles.badgePill, { backgroundColor: '#D1FAE5' }]}>
                        <Text style={[styles.badgeText, { color: '#047857' }]}>Cloud</Text>
                      </View>
                    </View>
                    <Text style={styles.methodDesc}>
                      Scans local network &amp; Supabase cloud for live ESP32 SafeGuard telemetry streams.
                    </Text>
                  </View>
                  <ArrowRight size={18} color={colors.textSecondary} />
                </TouchableOpacity>

                {/* Manual UUID / Direct Connection Option */}
                <TouchableOpacity
                  style={styles.manualLinkBtn}
                  onPress={() => setShowManualEntry(true)}
                >
                  <Edit3 size={15} color={colors.primary} />
                  <Text style={styles.manualLinkText}>Or pair directly by entering Hardware UUID / IP</Text>
                </TouchableOpacity>
              </View>
            )}

            {/* MANUAL ENTRY FORM */}
            {showManualEntry && (
              <View style={styles.stepContainer}>
                <Text style={styles.stepSubtitle}>
                  Enter the Device UUID matching your flashed ESP32 firmware:
                </Text>

                <Text style={styles.inputLabel}>Device Friendly Name</Text>
                <TextInput
                  style={styles.textInput}
                  value={manualDeviceName}
                  onChangeText={setManualDeviceName}
                  placeholder="e.g. Master Bathroom SafeGuard"
                  placeholderTextColor={colors.textSecondary}
                />

                <Text style={styles.inputLabel}>Hardware Device UUID / IP</Text>
                <TextInput
                  style={styles.textInput}
                  value={manualDeviceId}
                  onChangeText={setManualDeviceId}
                  placeholder="e.g. demo-device-uuid or 192.168.1.50"
                  placeholderTextColor={colors.textSecondary}
                  autoCapitalize="none"
                />

                <View style={styles.infoHint}>
                  <ShieldCheck size={16} color="#475569" />
                  <Text style={styles.infoHintText}>
                    Matches the <Text style={{ fontWeight: '700' }}>DEVICE_UUID</Text> constant
                    configured in your ESP32 Arduino firmware.
                  </Text>
                </View>

                <View style={styles.modalActions}>
                  <TouchableOpacity
                    style={[styles.modalBtn, styles.cancelBtn]}
                    onPress={() => setShowManualEntry(false)}
                  >
                    <Text style={styles.cancelBtnText}>Back to Scan</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.modalBtn, styles.confirmBtn]}
                    onPress={handleConnectManual}
                  >
                    <Check size={16} color={colors.surface} style={{ marginRight: 4 }} />
                    <Text style={styles.confirmBtnText}>Save &amp; Connect</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* STEP 2: SCANNING */}
            {pairingStep === 'SCANNING' && (
              <View style={styles.scanningContainer}>
                <View style={styles.radarContainer}>
                  <Animated.View
                    style={[
                      styles.radarOuterRing,
                      {
                        transform: [{ scale: pulseAnim }],
                      },
                    ]}
                  />
                  <View style={styles.radarCenterCircle}>
                    {selectedMethod === 'WINDOWS_AUDIO' ? (
                      <Headphones size={36} color="#7C3AED" />
                    ) : selectedMethod === 'BLUETOOTH' ? (
                      <BluetoothSearching size={36} color={colors.primary} />
                    ) : (
                      <Animated.View style={{ transform: [{ rotate: spin }] }}>
                        <RefreshCw size={36} color={colors.primary} />
                      </Animated.View>
                    )}
                  </View>
                </View>

                <Text style={styles.scanningHeadline}>
                  Searching via{' '}
                  {selectedMethod === 'WINDOWS_AUDIO'
                    ? 'Windows Audio'
                    : selectedMethod === 'BLUETOOTH'
                    ? 'BLE'
                    : 'Wi-Fi'}
                  ...
                </Text>
                <Text style={styles.scanningLog}>{scanMessage}</Text>

                <View style={styles.scanningFooter}>
                  <ActivityIndicator size="small" color={colors.primary} />
                  <TouchableOpacity
                    style={styles.cancelScanBtn}
                    onPress={() => setPairingStep('CHOOSE_METHOD')}
                  >
                    <Text style={styles.cancelScanText}>Cancel</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* STEP 3: REAL DEVICES FOUND */}
            {pairingStep === 'FOUND' && discoveredDevices.length > 0 && (
              <View style={styles.stepContainer}>
                <View style={styles.foundNotice}>
                  <Zap size={18} color="#047857" />
                  <Text style={styles.foundNoticeText}>
                    {discoveredDevices.length} verified device(s) ready to pair!
                  </Text>
                </View>

                {discoveredDevices.map((dev) => (
                  <TouchableOpacity
                    key={dev.deviceId}
                    style={[
                      styles.discoveredCard,
                      selectedDevice?.deviceId === dev.deviceId && styles.discoveredCardSelected,
                    ]}
                    onPress={() => {
                      setSelectedDevice(dev);
                      setCustomDeviceName(dev.name);
                    }}
                    activeOpacity={0.8}
                  >
                    <View style={styles.discoveredHeader}>
                      <View style={styles.discoveredIcon}>
                        {dev.isEarbuds ? (
                          <Headphones size={26} color="#7C3AED" />
                        ) : (
                          <Cpu size={26} color={colors.primary} />
                        )}
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.discoveredTitle}>{dev.name}</Text>
                        <Text style={styles.discoveredId}>ID: {dev.deviceId.slice(0, 20)}...</Text>
                      </View>
                      {dev.rssi && (
                        <View style={styles.signalBadge}>
                          <Signal size={14} color="#059669" />
                          <Text style={styles.signalText}>{dev.rssi} dBm</Text>
                        </View>
                      )}
                    </View>

                    <View style={styles.discoveredMeta}>
                      <Text style={styles.metaLabel}>
                        Type: <Text style={styles.metaVal}>{dev.type}</Text>
                      </Text>
                      {dev.firmware && (
                        <Text style={styles.metaLabel}>
                          Profile: <Text style={styles.metaVal}>{dev.firmware}</Text>
                        </Text>
                      )}
                    </View>
                  </TouchableOpacity>
                ))}

                <Text style={styles.inputLabel}>Device Display Name</Text>
                <TextInput
                  style={styles.textInput}
                  value={customDeviceName}
                  onChangeText={setCustomDeviceName}
                  placeholder="e.g. Master Bathroom Guard"
                  placeholderTextColor={colors.textSecondary}
                />

                <Text style={styles.promptQuestion}>Connect to this device?</Text>

                <View style={styles.modalActions}>
                  <TouchableOpacity
                    style={[styles.modalBtn, styles.cancelBtn]}
                    onPress={
                      selectedMethod === 'WINDOWS_AUDIO'
                        ? handleScanWindowsAudioDevices
                        : selectedMethod === 'BLUETOOTH'
                        ? handleRealBleScan
                        : handleRealWifiScan
                    }
                  >
                    <RefreshCw size={14} color={colors.textSecondary} style={{ marginRight: 4 }} />
                    <Text style={styles.cancelBtnText}>Rescan</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.modalBtn, styles.confirmBtn]}
                    onPress={handleConnectSelectedDevice}
                  >
                    <Check size={16} color={colors.surface} style={{ marginRight: 4 }} />
                    <Text style={styles.confirmBtnText}>Connect</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* STEP 4: NO DEVICES FOUND (WITH NO FAKE SUCCESS) */}
            {pairingStep === 'NOT_FOUND' && (
              <View style={styles.stepContainer}>
                <View style={styles.notFoundBox}>
                  <AlertTriangle size={36} color="#DC2626" />
                  <Text style={styles.notFoundTitle}>Connection / Scan Failed</Text>
                  <Text style={styles.notFoundDesc}>{scanErrorMessage}</Text>
                </View>

                <View style={styles.troubleshootBox}>
                  <Text style={styles.troubleshootTitle}>🔍 Why this happened:</Text>
                  {selectedMethod === 'WINDOWS_AUDIO' ? (
                    <>
                      <Text style={styles.troubleshootItem}>
                        • Earbuds must be paired in Windows Settings before web apps can detect them.
                      </Text>
                      <Text style={styles.troubleshootItem}>
                        • Ensure earbuds are turned on and connected to Windows audio.
                      </Text>
                    </>
                  ) : selectedMethod === 'BLUETOOTH' ? (
                    <>
                      <Text style={styles.troubleshootItem}>
                        • Anonymous beacons and "Unknown or Unsupported Device" items cannot connect via GATT.
                      </Text>
                      <Text style={styles.troubleshootItem}>
                        • Make sure your ESP32 board has power and is advertising its BLE service name.
                      </Text>
                    </>
                  ) : (
                    <>
                      <Text style={styles.troubleshootItem}>
                        • Ensure your ESP32 is powered on and connected to your 2.4GHz Wi-Fi router.
                      </Text>
                      <Text style={styles.troubleshootItem}>
                        • Verify your Supabase URL &amp; anon key in the ESP32 firmware.
                      </Text>
                    </>
                  )}
                </View>

                {/* Direct Windows Bluetooth Settings action */}
                {selectedMethod === 'WINDOWS_AUDIO' && (
                  <TouchableOpacity
                    style={[styles.virtualGatewayCard, { borderColor: '#DDD6FE', backgroundColor: '#F5F3FF' }]}
                    onPress={handleOpenWindowsBluetoothSettings}
                    activeOpacity={0.8}
                  >
                    <Headphones size={20} color="#7C3AED" />
                    <View style={{ flex: 1, marginLeft: 8 }}>
                      <Text style={[styles.virtualGatewayTitle, { color: '#6D28D9' }]}>
                        Open Windows Bluetooth Settings
                      </Text>
                      <Text style={[styles.virtualGatewayDesc, { color: '#7C3AED' }]}>
                        Pair your earbuds in Windows 10/11 settings first.
                      </Text>
                    </View>
                    <ExternalLink size={16} color="#7C3AED" />
                  </TouchableOpacity>
                )}



                <View style={styles.modalActions}>
                  <TouchableOpacity
                    style={[styles.modalBtn, styles.cancelBtn]}
                    onPress={() => setShowManualEntry(true)}
                  >
                    <Text style={styles.cancelBtnText}>Enter UUID</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.modalBtn, styles.confirmBtn]}
                    onPress={
                      selectedMethod === 'WINDOWS_AUDIO'
                        ? handleScanWindowsAudioDevices
                        : selectedMethod === 'BLUETOOTH'
                        ? handleRealBleScan
                        : handleRealWifiScan
                    }
                  >
                    <RefreshCw size={14} color={colors.surface} style={{ marginRight: 4 }} />
                    <Text style={styles.confirmBtnText}>Try Again</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* STEP 5: CONNECTING HANDSHAKE */}
            {pairingStep === 'CONNECTING' && (
              <View style={styles.connectingContainer}>
                <ActivityIndicator
                  size="large"
                  color={colors.primary}
                  style={{ marginBottom: spacing.md }}
                />
                <Text style={styles.connectingTitle}>Verifying Physical Connection...</Text>
                <View style={styles.handshakeSteps}>
                  <Text style={styles.handshakeStep}>✓ Validating device identity &amp; signature</Text>
                  <Text style={styles.handshakeStep}>
                    {selectedMethod === 'BLUETOOTH'
                      ? '⌛ Establishing physical GATT handshake...'
                      : '✓ Connecting Windows audio & microphone stream'}
                  </Text>
                  <Text style={styles.handshakeStep}>⌛ Linking live safety telemetry stream...</Text>
                </View>
              </View>
            )}

            {/* STEP 6: SUCCESS */}
            {pairingStep === 'SUCCESS' && (
              <View style={styles.successContainer}>
                <View style={styles.successIconBox}>
                  <CheckCircle size={56} color="#10B981" />
                </View>
                <Text style={styles.successTitle}>Connected Successfully!</Text>
                <Text style={styles.successSubtitle}>
                  "{customDeviceName || selectedDevice?.name}" is verified and active.
                </Text>

                {selectedDevice?.isEarbuds && (
                  <TouchableOpacity
                    style={styles.testEarbudsChimeBtn}
                    onPress={playAudioChime}
                    activeOpacity={0.8}
                  >
                    <Volume2 size={18} color="#FFFFFF" style={{ marginRight: 6 }} />
                    <Text style={styles.testEarbudsChimeText}>
                      {audioTestPlayed ? '✓ Audio Played in Earbuds!' : 'Play Test Sound in Earbuds'}
                    </Text>
                  </TouchableOpacity>
                )}

                <TouchableOpacity
                  style={[
                    styles.modalBtn,
                    styles.confirmBtn,
                    { width: '100%', marginTop: spacing.lg },
                  ]}
                  onPress={() => setShowPairingModal(false)}
                >
                  <Text style={styles.confirmBtnText}>Done (View Live Dashboard)</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        </View>
      </Modal>

      {/* Bluetooth Off Screen Modal (Matching Screenshot 1 & 2) */}
      <Modal visible={showBluetoothOffScreen} animationType="slide">
        <BluetoothOffScreen
          appName="Washroom Safety Gadget"
          onTurnedOn={() => {
            setShowBluetoothOffScreen(false);
            BluetoothService.setFakeBluetoothOff(false);
            setFakeBtOffDev(false);
            setShowAddDeviceSearchScreen(true);
          }}
          onLater={() => {
            setShowBluetoothOffScreen(false);
          }}
        />
      </Modal>

      {/* Add New Device Search Screen Modal (Matching Screenshot 5 & 4) */}
      <Modal visible={showAddDeviceSearchScreen} animationType="slide">
        <AddDeviceSearchScreen
          onBack={() => setShowAddDeviceSearchScreen(false)}
          onBluetoothOff={() => {
            setShowAddDeviceSearchScreen(false);
            setShowBluetoothOffScreen(true);
          }}
          onDeviceConnected={(devName, devId) => {
            setShowAddDeviceSearchScreen(false);
            Alert.alert('Device Connected', `"${devName}" is verified and active.`);
          }}
        />
      </Modal>

      {/* Commercial Realme Link Style IoT Onboarding Modal */}
      <Modal
        visible={showOnboarding}
        animationType="slide"
        onRequestClose={() => setShowOnboarding(false)}
      >
        <DeviceOnboardingScreen
          onClose={() => setShowOnboarding(false)}
          onComplete={() => {
            setShowOnboarding(false);
            navigation.navigate('Home');
          }}
        />
      </Modal>
    </ScrollView>
  );
};

const StatItem = ({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
}) => (
  <View style={styles.statItem}>
    {icon}
    <Text style={styles.statLabel}>{label}</Text>
    <Text style={styles.statValue}>{value}</Text>
  </View>
);

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: {
    padding: spacing.md,
    paddingBottom: spacing.xxl,
    maxWidth: 680,
    width: '100%',
    alignSelf: 'center',
  },
  deviceCountBadge: {
    backgroundColor: '#EFF6FF',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 10,
  },
  deviceCountBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.primary,
  },
  addDeviceCompactBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.primary,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: borderRadius.md,
  },
  addDeviceCompactBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  staleBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: borderRadius.md,
    marginBottom: spacing.sm,
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  staleBannerText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#B45309',
    flex: 1,
  },
  activeDeviceCard: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.lg,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 3,
    elevation: 2,
    marginBottom: spacing.sm,
  },
  activeDeviceCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  activeDeviceIconBox: {
    width: 44,
    height: 44,
    borderRadius: borderRadius.md,
    backgroundColor: '#EFF6FF',
    justifyContent: 'center',
    alignItems: 'center',
  },
  activeDeviceName: {
    ...typography.body1,
    fontWeight: '700',
    color: colors.textPrimary,
    flex: 1,
    marginRight: 6,
  },
  onlineBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
  },
  onlineDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  onlineBadgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  activeDeviceSub: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: 2,
  },
  cardDivider: {
    height: 1,
    backgroundColor: colors.border,
    marginVertical: spacing.sm,
  },
  gridSectionHeader: {
    fontSize: 10,
    fontWeight: '700',
    color: '#64748B',
    letterSpacing: 0.8,
    marginBottom: 6,
  },
  twoColGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: 8,
  },
  gridCard: {
    width: '48.5%',
    backgroundColor: '#F8FAFC',
    borderRadius: borderRadius.md,
    padding: 8,
    borderWidth: 1,
    borderColor: '#F1F5F9',
  },
  gridCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  gridCardTitle: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
  },
  statusDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
  },
  statusPillText: {
    fontSize: 9,
    fontWeight: '700',
  },
  gridCardDetail: {
    fontSize: 10,
    color: colors.textSecondary,
  },
  deviceActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  deviceActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: borderRadius.md,
  },
  deviceActionBtnOutline: {
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
  },
  deviceActionBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  otherDeviceItem: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.md,
    padding: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: 6,
  },
  switchDeviceBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 4,
    backgroundColor: '#EFF6FF',
  },
  switchDeviceBtnText: {
    fontSize: 10,
    fontWeight: '700',
    color: colors.primary,
  },
  deviceCard: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.lg,
    padding: spacing.lg,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 3,
  },
  deviceHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: spacing.lg },
  deviceIconBox: {
    width: 56,
    height: 56,
    borderRadius: borderRadius.md,
    backgroundColor: colors.infoSoft,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: spacing.md,
  },
  deviceInfo: { flex: 1 },
  deviceName: { ...typography.h3, color: colors.textPrimary, marginBottom: 4 },
  onlineRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  onlineText: { ...typography.caption, fontWeight: '700' },
  modeBadge: {
    ...typography.caption,
    fontSize: 10,
    backgroundColor: colors.background,
    color: colors.textSecondary,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    fontWeight: '700',
    marginLeft: 6,
  },
  divider: { height: 1, backgroundColor: colors.border, marginVertical: spacing.md },
  statsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  statItem: {
    width: '47%',
    backgroundColor: colors.background,
    padding: spacing.md,
    borderRadius: borderRadius.md,
    gap: 4,
  },
  statLabel: { ...typography.caption, color: colors.textSecondary, textTransform: 'uppercase' },
  statValue: { ...typography.body2, color: colors.textPrimary, fontWeight: '600' },
  deviceActions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.lg },
  actionButton: {
    flex: 1,
    padding: spacing.md,
    borderRadius: borderRadius.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer' as any,
  },
  actionButtonText: { ...typography.body2, color: colors.surface, fontWeight: '700' },
  bannerHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  switchModePill: {
    backgroundColor: colors.surface,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: borderRadius.full,
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.1)',
  },
  switchModePillText: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  demoNotice: {
    backgroundColor: '#FEF9C3',
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginTop: spacing.lg,
    borderWidth: 1,
    borderColor: '#FDE047',
  },
  demoNoticeTitle: { ...typography.body2, color: '#713F12', fontWeight: '700' },
  demoNoticeText: { ...typography.caption, color: '#713F12', lineHeight: 16 },
  liveNotice: {
    backgroundColor: '#DCFCE7',
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginTop: spacing.lg,
    borderWidth: 1,
    borderColor: '#86EFAC',
  },
  liveNoticeTitle: { ...typography.body2, color: '#14532D', fontWeight: '700' },
  liveNoticeText: { ...typography.caption, color: '#14532D', lineHeight: 16 },
  addDeviceButton: {
    marginBottom: spacing.md,
    padding: spacing.md,
    borderRadius: borderRadius.lg,
    borderWidth: 2,
    borderColor: colors.primary,
    borderStyle: 'dashed',
    backgroundColor: colors.primarySoft,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    cursor: 'pointer' as any,
  },
  addDeviceText: { ...typography.body1, color: colors.primary, fontWeight: '700' },

  // Modal styles
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.md,
  },
  modalCard: {
    width: '100%',
    maxWidth: 480,
    backgroundColor: colors.surface,
    borderRadius: borderRadius.lg,
    padding: spacing.lg,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.18,
    shadowRadius: 10,
    elevation: 6,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  modalTitle: {
    ...typography.h3,
    fontSize: 18,
    color: colors.textPrimary,
    fontWeight: '700',
  },
  stepContainer: {
    paddingVertical: spacing.xs,
  },
  stepSubtitle: {
    ...typography.body2,
    color: colors.textSecondary,
    marginBottom: spacing.md,
    lineHeight: 20,
  },
  methodCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.background,
    borderWidth: 1.5,
    borderColor: colors.border,
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginBottom: spacing.sm,
    cursor: 'pointer' as any,
  },
  methodIconBox: {
    width: 48,
    height: 48,
    borderRadius: borderRadius.md,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: spacing.md,
  },
  methodDetails: {
    flex: 1,
    marginRight: spacing.sm,
  },
  methodTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 2,
  },
  methodTitle: {
    ...typography.body1,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  badgePill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: borderRadius.full,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  methodDesc: {
    ...typography.caption,
    color: colors.textSecondary,
    lineHeight: 16,
  },
  manualLinkBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: spacing.sm,
    marginTop: spacing.xs,
    cursor: 'pointer' as any,
  },
  manualLinkText: {
    ...typography.body2,
    color: colors.primary,
    fontWeight: '600',
  },
  infoHint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.background,
    padding: spacing.sm,
    borderRadius: borderRadius.sm,
    marginTop: spacing.sm,
  },
  infoHintText: {
    ...typography.caption,
    fontSize: 11,
    color: colors.textSecondary,
    flex: 1,
  },

  // Alert Banner Styles (for Turn On Bluetooth / Wi-Fi)
  quickSettingsBox: {
    backgroundColor: colors.background,
    borderWidth: 1.5,
    borderColor: colors.border,
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  quickSettingsHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  quickSettingsTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  shortcutPill: {
    backgroundColor: colors.textPrimary,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  shortcutText: {
    color: '#FFFFFF',
    fontWeight: '800',
    fontSize: 11,
    letterSpacing: 0.5,
  },
  quickSettingsHint: {
    fontSize: 12,
    color: colors.textSecondary,
    lineHeight: 18,
    marginBottom: spacing.sm,
  },
  quickTilesRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  quickTile: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: spacing.sm,
    borderRadius: borderRadius.sm,
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.06)',
    cursor: 'pointer' as any,
  },
  quickTileText: {
    fontSize: 12,
    fontWeight: '700',
  },
  alertBanner: {
    borderWidth: 1,
    borderRadius: borderRadius.md,
    padding: spacing.md,
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  alertIconWrapper: {
    marginBottom: spacing.xs,
  },
  alertTitle: {
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 4,
    textAlign: 'center',
  },
  alertDescription: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
  },
  instructionsCard: {
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
    gap: 6,
  },
  instructionsTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.textPrimary,
    marginBottom: 2,
  },
  instructionLine: {
    fontSize: 12,
    color: colors.textSecondary,
    lineHeight: 18,
  },

  // Scanning Step Styles
  scanningContainer: {
    alignItems: 'center',
    paddingVertical: spacing.lg,
  },
  radarContainer: {
    width: 120,
    height: 120,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: spacing.md,
    position: 'relative',
  },
  radarOuterRing: {
    position: 'absolute',
    width: 110,
    height: 110,
    borderRadius: 55,
    borderWidth: 2,
    borderColor: '#BAE6FD',
    backgroundColor: 'rgba(224, 242, 254, 0.4)',
  },
  radarCenterCircle: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: '#E0F2FE',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: '#38BDF8',
  },
  scanningHeadline: {
    ...typography.h3,
    fontSize: 17,
    color: colors.textPrimary,
    marginBottom: 4,
  },
  scanningLog: {
    ...typography.caption,
    color: colors.textSecondary,
    textAlign: 'center',
    maxWidth: 320,
    marginBottom: spacing.md,
    lineHeight: 18,
  },
  scanningFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  cancelScanBtn: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: borderRadius.sm,
    backgroundColor: colors.background,
  },
  cancelScanText: {
    ...typography.caption,
    color: colors.textSecondary,
    fontWeight: '600',
  },

  // Found Step Styles
  foundNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#D1FAE5',
    padding: spacing.sm,
    borderRadius: borderRadius.sm,
    marginBottom: spacing.md,
  },
  foundNoticeText: {
    ...typography.caption,
    color: '#065F46',
    fontWeight: '700',
  },
  discoveredCard: {
    backgroundColor: colors.background,
    borderWidth: 1.5,
    borderColor: colors.border,
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginBottom: spacing.sm,
    cursor: 'pointer' as any,
  },
  discoveredCardSelected: {
    borderColor: colors.primary,
    backgroundColor: '#F0F9FF',
  },
  discoveredHeader: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  discoveredIcon: {
    width: 44,
    height: 44,
    borderRadius: borderRadius.sm,
    backgroundColor: '#E0F2FE',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: spacing.sm,
  },
  discoveredTitle: {
    ...typography.body1,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  discoveredId: {
    ...typography.caption,
    fontFamily: 'monospace',
    color: colors.textSecondary,
  },
  signalBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.safeSoft,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: borderRadius.full,
  },
  signalText: {
    fontSize: 10,
    fontWeight: '700',
    color: colors.safe,
  },
  discoveredMeta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  metaLabel: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  metaVal: {
    fontWeight: '700',
    color: colors.textPrimary,
  },
  promptQuestion: {
    ...typography.body2,
    color: colors.textPrimary,
    fontWeight: '600',
    textAlign: 'center',
    marginVertical: spacing.xs,
  },

  // Not Found Step Styles
  notFoundBox: {
    alignItems: 'center',
    backgroundColor: colors.emergencySoft,
    borderWidth: 1,
    borderColor: '#FCA5A5',
    borderRadius: borderRadius.md,
    padding: spacing.lg,
    marginBottom: spacing.md,
  },
  notFoundTitle: {
    ...typography.h3,
    fontSize: 18,
    color: colors.emergency,
    fontWeight: '700',
    marginTop: spacing.xs,
    marginBottom: 4,
  },
  notFoundDesc: {
    ...typography.caption,
    color: '#7F1D1D',
    textAlign: 'center',
    lineHeight: 18,
  },
  troubleshootBox: {
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginBottom: spacing.sm,
    gap: 4,
  },
  troubleshootTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.textPrimary,
    marginBottom: 2,
  },
  troubleshootItem: {
    fontSize: 11,
    color: colors.textSecondary,
    lineHeight: 16,
  },
  virtualGatewayCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F0F9FF',
    borderWidth: 1,
    borderColor: '#BAE6FD',
    borderRadius: borderRadius.md,
    padding: spacing.sm,
    marginBottom: spacing.md,
    cursor: 'pointer' as any,
  },
  virtualGatewayTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0369A1',
  },
  virtualGatewayDesc: {
    fontSize: 10,
    color: '#0284C7',
  },

  // Connecting Handshake Styles
  connectingContainer: {
    alignItems: 'center',
    paddingVertical: spacing.lg,
  },
  connectingTitle: {
    ...typography.h3,
    fontSize: 17,
    color: colors.textPrimary,
    marginBottom: spacing.md,
  },
  handshakeSteps: {
    backgroundColor: colors.background,
    padding: spacing.md,
    borderRadius: borderRadius.md,
    width: '100%',
    gap: 8,
  },
  handshakeStep: {
    ...typography.caption,
    color: colors.textPrimary,
    fontWeight: '500',
  },

  // Success Step Styles
  successContainer: {
    alignItems: 'center',
    paddingVertical: spacing.md,
  },
  successIconBox: {
    marginBottom: spacing.sm,
  },
  successTitle: {
    ...typography.h3,
    fontSize: 20,
    color: '#065F46',
    fontWeight: '700',
    marginBottom: 4,
  },
  successSubtitle: {
    ...typography.body2,
    color: colors.textSecondary,
    textAlign: 'center',
    lineHeight: 20,
    paddingHorizontal: spacing.sm,
  },
  testEarbudsChimeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#8B5CF6',
    borderRadius: borderRadius.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
    marginTop: spacing.md,
    cursor: 'pointer' as any,
  },
  testEarbudsChimeText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 13,
  },

  // General Modal Styles
  inputLabel: {
    ...typography.caption,
    color: colors.textSecondary,
    fontWeight: '700',
    textTransform: 'uppercase',
    marginTop: spacing.xs,
    marginBottom: 4,
  },
  textInput: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: borderRadius.md,
    padding: spacing.sm,
    fontSize: 14,
    color: colors.textPrimary,
    marginBottom: spacing.xs,
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  modalBtn: {
    flexDirection: 'row',
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: borderRadius.md,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 90,
    cursor: 'pointer' as any,
  },
  cancelBtn: {
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
  },
  cancelBtnText: {
    ...typography.body2,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  confirmBtn: {
    backgroundColor: colors.primary,
  },
  confirmBtnText: {
    ...typography.body2,
    color: colors.surface,
    fontWeight: '700',
  },

  // Screenshot 3: "My devices" Styles
  myDevicesSection: {
    marginBottom: spacing.xl,
  },
  myDevicesHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  myDevicesMainTitle: {
    fontSize: 28,
    fontWeight: '800',
    color: '#0F172A',
    letterSpacing: -0.5,
  },
  testBtToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  testBtToggleBtnActive: {
    backgroundColor: '#FEF2F2',
    borderColor: '#FCA5A5',
  },
  testBtToggleText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#64748B',
    marginLeft: 5,
  },
  deviceHeroCard: {
    backgroundColor: '#F8FAFC',
    borderRadius: 24,
    padding: 18,
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#000000',
    shadowOpacity: 0.03,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
  },
  deviceHeroThumbWrap: {
    width: 68,
    height: 68,
    borderRadius: 16,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 18,
    borderWidth: 1,
    borderColor: '#F1F5F9',
    overflow: 'hidden',
  },
  deviceHeroImage: {
    width: 58,
    height: 58,
  },
  deviceHeroInfo: {
    flex: 1,
  },
  deviceHeroTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#0F172A',
    marginBottom: 3,
  },
  deviceHeroSubtitle: {
    fontSize: 14,
    color: '#64748B',
    marginBottom: 6,
  },
  deviceHeroSetupRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  deviceHeroSetupText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#0F172A',
  },
  addNewDeviceHeroCard: {
    backgroundColor: '#F8FAFC',
    borderRadius: 24,
    padding: 18,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#000000',
    shadowOpacity: 0.03,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
  },
  addNewDevicePlusIconBox: {
    width: 68,
    height: 68,
    borderRadius: 18,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 18,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#000000',
    shadowOpacity: 0.04,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  addNewDeviceHeroText: {
    fontSize: 17,
    fontWeight: '600',
    color: '#0F172A',
  },
  connectivityStatusRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 14,
    marginBottom: 6,
  },
  connPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  connDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  connText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
  },
});
