package com.sanjuamazing.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.min
import kotlin.random.Random

/**
 * WSGConnectedDeviceService
 *
 * Production Android `connectedDevice` Foreground Service for WSG-01:
 * 1. Maintains persistent life-safety monitoring notification on `ble_background_monitoring`.
 * 2. Performs genuine native BluetoothGatt connection, MTU 247 negotiation, CCCD (0x2902) subscription
 *    on Event Log (beb5483e-...-26aa) & Status (beb5483e-...-26a9) characteristics, and bounded
 *    exponential-backoff reconnection when React Native UI is minimized, removed from recents,
 *    or terminated.
 * 3. Coordinates single-owner BLE handover with JS ConnectionManager (`setJsBleActive`) so native
 *    and JS never hold competing BluetoothGatt handles simultaneously.
 * 4. Deduplicates emergency events across native BLE and cloud push by eventId, skips expired/closed
 *    events, checks Android 14+ `canUseFullScreenIntent()`, and provides notification action fallback.
 */
class WSGConnectedDeviceService : Service() {

    companion object {
        private const val TAG = "WSGConnectedService"

        const val MONITORING_CHANNEL_ID = "ble_background_monitoring"
        const val EMERGENCY_CHANNEL_ID = "emergency_alerts_v2"

        const val NOTIFICATION_ID = 1001
        const val EMERGENCY_NOTIFICATION_BASE_ID = 2000

        val WSG_SERVICE_UUID: UUID = UUID.fromString("4fafc201-1fb5-459e-8fcc-c5c9c331914b")
        val CHAR_STATUS_UUID: UUID = UUID.fromString("beb5483e-36e1-4688-b7f5-ea07361b26a9")
        val CHAR_EVENT_LOG_UUID: UUID = UUID.fromString("beb5483e-36e1-4688-b7f5-ea07361b26aa")
        val CCCD_UUID: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

        const val ACTION_START = "com.sanjuamazing.app.ACTION_START_FG"
        const val ACTION_UPDATE = "com.sanjuamazing.app.ACTION_UPDATE_FG"
        const val ACTION_STOP = "com.sanjuamazing.app.ACTION_STOP_FG"
        const val ACTION_CLEAR_AND_STOP = "com.sanjuamazing.app.ACTION_CLEAR_AND_STOP"
        const val ACTION_JS_BLE_HANDOVER = "com.sanjuamazing.app.ACTION_JS_BLE_HANDOVER"
        const val ACTION_TRIGGER_EMERGENCY = "com.sanjuamazing.app.ACTION_TRIGGER_EMERGENCY"
        const val ACTION_RECOVER_MONITORING = "com.sanjuamazing.app.ACTION_RECOVER_MONITORING"

        const val EXTRA_DEVICE_NAME = "extra_device_name"
        const val EXTRA_DEVICE_ID = "extra_device_id"
        const val EXTRA_STATUS_TEXT = "extra_status_text"
        const val EXTRA_IS_CONNECTED = "extra_is_connected"
        const val EXTRA_JS_BLE_ACTIVE = "extra_js_ble_active"
        const val EXTRA_EVENT_ID = "extra_event_id"
        const val EXTRA_LOCATION = "extra_location"
        const val EXTRA_TRIGGER = "extra_trigger"
        const val EXTRA_IS_TEST = "extra_is_test"
        const val EXTRA_RECOVERY_REASON = "extra_recovery_reason"

        private val running = AtomicBoolean(false)

        fun isServiceRunning(): Boolean = running.get()

        fun notificationIdForEvent(eventId: String): Int {
            val offset = (eventId.hashCode() and 0x7fffffff) % 1000
            return EMERGENCY_NOTIFICATION_BASE_ID + offset
        }

        fun hasConnectedDeviceRuntimePermissions(context: Context): Boolean {
            return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED
            } else {
                ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                    ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
            }
        }

        fun startService(context: Context, deviceName: String, statusText: String) {
            val intent = Intent(context, WSGConnectedDeviceService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_DEVICE_NAME, deviceName)
                putExtra(EXTRA_STATUS_TEXT, statusText)
                putExtra(EXTRA_IS_CONNECTED, true)
            }
            dispatchServiceIntent(context, intent, requireForeground = true)
        }

        fun updateService(context: Context, deviceName: String, statusText: String, isConnected: Boolean) {
            val intent = Intent(context, WSGConnectedDeviceService::class.java).apply {
                action = ACTION_UPDATE
                putExtra(EXTRA_DEVICE_NAME, deviceName)
                putExtra(EXTRA_STATUS_TEXT, statusText)
                putExtra(EXTRA_IS_CONNECTED, isConnected)
            }
            dispatchServiceIntent(context, intent, requireForeground = !isServiceRunning())
        }

        fun setJsBleHandover(context: Context, jsBleActive: Boolean) {
            WSGNativeConfigStore.setJsBleActive(context, jsBleActive)
            if (!isServiceRunning() && !WSGNativeConfigStore.getMonitoringConfig(context).armedEnabled) {
                return
            }
            val intent = Intent(context, WSGConnectedDeviceService::class.java).apply {
                action = ACTION_JS_BLE_HANDOVER
                putExtra(EXTRA_JS_BLE_ACTIVE, jsBleActive)
            }
            dispatchServiceIntent(context, intent, requireForeground = !isServiceRunning())
        }

        fun stopService(context: Context) {
            if (!isServiceRunning()) return
            val intent = Intent(context, WSGConnectedDeviceService::class.java).apply {
                action = ACTION_STOP
            }
            try {
                context.startService(intent)
            } catch (_: Exception) {
            }
        }

        fun clearSessionAndStop(context: Context) {
            WSGNativeConfigStore.clearSessionAndArmedState(context)
            WSGAlarmPlayer.stopAlarm(context)
            if (!isServiceRunning()) return
            val intent = Intent(context, WSGConnectedDeviceService::class.java).apply {
                action = ACTION_CLEAR_AND_STOP
            }
            try {
                context.startService(intent)
            } catch (_: Exception) {
            }
        }

        fun triggerEmergencyAlert(
            context: Context,
            eventId: String,
            deviceName: String,
            deviceId: String,
            location: String,
            trigger: String,
            isTest: Boolean
        ) {
            val intent = Intent(context, WSGConnectedDeviceService::class.java).apply {
                action = ACTION_TRIGGER_EMERGENCY
                putExtra(EXTRA_EVENT_ID, eventId)
                putExtra(EXTRA_DEVICE_NAME, deviceName)
                putExtra(EXTRA_DEVICE_ID, deviceId)
                putExtra(EXTRA_LOCATION, location)
                putExtra(EXTRA_TRIGGER, trigger)
                putExtra(EXTRA_IS_TEST, isTest)
            }
            dispatchServiceIntent(context, intent, requireForeground = true)
        }

        fun recoverMonitoring(context: Context, reason: String) {
            val cfg = WSGNativeConfigStore.getMonitoringConfig(context)
            val auth = WSGNativeConfigStore.getAuthConfig(context)
            if (!cfg.armedEnabled || cfg.deviceAddress.isNullOrBlank() || auth.userId.isNullOrBlank()) {
                return
            }
            if (!hasConnectedDeviceRuntimePermissions(context)) {
                WSGNativeConfigStore.recordRecoveryEvent(context, "${reason}_blocked_permissions")
                return
            }
            WSGNativeConfigStore.recordRecoveryEvent(context, reason)
            val intent = Intent(context, WSGConnectedDeviceService::class.java).apply {
                action = ACTION_RECOVER_MONITORING
                putExtra(EXTRA_RECOVERY_REASON, reason)
                putExtra(EXTRA_DEVICE_NAME, cfg.deviceName)
            }
            dispatchServiceIntent(context, intent, requireForeground = true)
        }

        private fun dispatchServiceIntent(context: Context, intent: Intent, requireForeground: Boolean) {
            try {
                if (requireForeground && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (e: Exception) {
                Log.w(TAG, "Service dispatch skipped/restricted (${e.javaClass.simpleName}): ${e.message}")
            }
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val connectLock = Any()
    private val gattEpoch = AtomicInteger(0)
    private var activeGatt: BluetoothGatt? = null
    private var reconnectAttempt = 0
    private var reconnectRunnable: Runnable? = null
    private var pendingDescriptorQueue: MutableList<BluetoothGattCharacteristic> = mutableListOf()
    private val streamBuffer = ByteArrayOutputStream()

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running.set(true)
        createChannels()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action
        when (action) {
            ACTION_STOP, ACTION_CLEAR_AND_STOP -> {
                if (action == ACTION_CLEAR_AND_STOP) {
                    WSGNativeConfigStore.clearSessionAndArmedState(this)
                    WSGAlarmPlayer.stopAlarm(this)
                }
                cancelReconnect()
                closeNativeGatt("Service stopped")
                stopForegroundCompat()
                running.set(false)
                stopSelf()
                emitStatusUpdate("STOPPED", false)
                return START_NOT_STICKY
            }
            ACTION_TRIGGER_EMERGENCY -> {
                val cfg = WSGNativeConfigStore.getMonitoringConfig(this)
                ensureForegroundStarted(cfg.deviceName, "Emergency alert active", true)
                val eventId = intent.getStringExtra(EXTRA_EVENT_ID) ?: "EVT-${System.currentTimeMillis()}"
                val deviceName = intent.getStringExtra(EXTRA_DEVICE_NAME) ?: cfg.deviceName
                val deviceId = intent.getStringExtra(EXTRA_DEVICE_ID) ?: (cfg.deviceId ?: "WSG-01")
                val location = intent.getStringExtra(EXTRA_LOCATION) ?: cfg.deviceLocation
                val trigger = intent.getStringExtra(EXTRA_TRIGGER) ?: "Emergency Triggered"
                val isTest = intent.getBooleanExtra(EXTRA_IS_TEST, false)

                dispatchEmergencyAlertIfFresh(eventId, deviceName, deviceId, location, trigger, isTest, "native_trigger")
            }
            ACTION_JS_BLE_HANDOVER -> {
                val jsActive = intent.getBooleanExtra(EXTRA_JS_BLE_ACTIVE, false)
                val cfg = WSGNativeConfigStore.getMonitoringConfig(this)
                ensureForegroundStarted(cfg.deviceName, if (jsActive) "Foreground JS BLE active" else "Background Guardian BLE monitoring", true)
                if (jsActive) {
                    cancelReconnect()
                    closeNativeGatt("Handed BLE link to React Native ConnectionManager")
                } else if (cfg.armedEnabled) {
                    scheduleNativeConnectIfEligible(0L, "JS moved to background")
                }
            }
            ACTION_RECOVER_MONITORING -> {
                val cfg = WSGNativeConfigStore.getMonitoringConfig(this)
                val reason = intent.getStringExtra(EXTRA_RECOVERY_REASON) ?: "process_restore"
                ensureForegroundStarted(cfg.deviceName, "Restoring background BLE monitoring ($reason)...", false)
                WSGNativeAckSync.flushPendingAsync(this)
                if (cfg.armedEnabled && !cfg.jsBleActive) {
                    scheduleNativeConnectIfEligible(300L, reason)
                }
            }
            ACTION_START, ACTION_UPDATE -> {
                val cfg = WSGNativeConfigStore.getMonitoringConfig(this)
                val deviceName = intent.getStringExtra(EXTRA_DEVICE_NAME) ?: cfg.deviceName
                val statusText = intent.getStringExtra(EXTRA_STATUS_TEXT) ?: "24/7 safety monitoring active"
                val isConnected = intent.getBooleanExtra(EXTRA_IS_CONNECTED, true)
                ensureForegroundStarted(deviceName, statusText, isConnected)

                if (cfg.armedEnabled && !cfg.jsBleActive) {
                    scheduleNativeConnectIfEligible(500L, "Service started without active JS BLE")
                }
            }
            else -> {
                // System restarted STICKY service after OS low-memory / process kill (null intent)
                val cfg = WSGNativeConfigStore.getMonitoringConfig(this)
                val auth = WSGNativeConfigStore.getAuthConfig(this)
                if (!cfg.armedEnabled || auth.userId.isNullOrBlank()) {
                    stopForegroundCompat()
                    running.set(false)
                    stopSelf()
                    return START_NOT_STICKY
                }
                WSGNativeConfigStore.recordRecoveryEvent(this, "sticky_os_restart")
                WSGNativeConfigStore.setJsBleActive(this, false)
                ensureForegroundStarted(cfg.deviceName, "Background monitoring restored after process termination", false)
                WSGNativeAckSync.flushPendingAsync(this)
                scheduleNativeConnectIfEligible(500L, "OS START_STICKY restart")
            }
        }
        return START_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        super.onTaskRemoved(rootIntent)
        val cfg = WSGNativeConfigStore.getMonitoringConfig(this)
        val auth = WSGNativeConfigStore.getAuthConfig(this)
        if (!cfg.armedEnabled || auth.userId.isNullOrBlank()) return

        WSGNativeConfigStore.setJsBleActive(this, false)
        WSGNativeConfigStore.recordRecoveryEvent(this, "task_removed_from_recents")
        Log.i(TAG, "onTaskRemoved: JS UI removed from recents; activating Native Background BLE Guardian")
        scheduleNativeConnectIfEligible(400L, "App removed from recents")
    }

    override fun onDestroy() {
        running.set(false)
        cancelReconnect()
        closeNativeGatt("Service destroyed")
        super.onDestroy()
    }

    private fun ensureForegroundStarted(deviceName: String, statusText: String, isConnected: Boolean) {
        val notification = buildMonitoringNotification(deviceName, statusText, isConnected)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                if (hasConnectedDeviceRuntimePermissions(this)) {
                    startForeground(
                        NOTIFICATION_ID,
                        notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
                    )
                } else {
                    Log.w(TAG, "connectedDevice FGS skipped: runtime BLUETOOTH/LOCATION permission missing")
                    WSGNativeConfigStore.updateNativeBleTelemetry(this, "PERMISSION_DENIED", "Missing connectedDevice runtime permission")
                    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                    nm?.notify(NOTIFICATION_ID, notification)
                }
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (se: SecurityException) {
            Log.e(TAG, "SecurityException starting connectedDevice foreground service: ${se.message}")
            WSGNativeConfigStore.updateNativeBleTelemetry(this, "PERMISSION_DENIED", se.message)
        }
    }

    private fun stopForegroundCompat() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
    }

    private fun cancelReconnect() {
        reconnectRunnable?.let { mainHandler.removeCallbacks(it) }
        reconnectRunnable = null
    }

    private fun scheduleNativeConnectIfEligible(delayMs: Long, reason: String) {
        cancelReconnect()
        val cfg = WSGNativeConfigStore.getMonitoringConfig(this)
        val auth = WSGNativeConfigStore.getAuthConfig(this)
        if (!cfg.armedEnabled || cfg.jsBleActive || cfg.deviceAddress.isNullOrBlank() || auth.userId.isNullOrBlank()) {
            return
        }
        if (!hasConnectedDeviceRuntimePermissions(this)) {
            WSGNativeConfigStore.updateNativeBleTelemetry(this, "PERMISSION_DENIED", "BLUETOOTH_CONNECT permission required")
            return
        }

        reconnectRunnable = Runnable {
            attemptNativeGattConnect(reason)
        }
        mainHandler.postDelayed(reconnectRunnable!!, delayMs)
    }

    @SuppressLint("MissingPermission")
    private fun attemptNativeGattConnect(reason: String) {
        synchronized(connectLock) {
            val cfg = WSGNativeConfigStore.getMonitoringConfig(this)
            val auth = WSGNativeConfigStore.getAuthConfig(this)
            if (!cfg.armedEnabled || cfg.jsBleActive || cfg.deviceAddress.isNullOrBlank() || auth.userId.isNullOrBlank()) {
                return
            }
            if (!hasConnectedDeviceRuntimePermissions(this)) {
                WSGNativeConfigStore.updateNativeBleTelemetry(this, "PERMISSION_DENIED", "Missing Bluetooth permissions")
                return
            }

            val bluetoothManager = getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
            val adapter = bluetoothManager?.adapter
            if (adapter == null || !adapter.isEnabled) {
                WSGNativeConfigStore.updateNativeBleTelemetry(this, "BLUETOOTH_OFF", "Bluetooth adapter disabled")
                updateMonitoringNotificationUnsafe(cfg.deviceName, "Bluetooth is off — tap or re-enable Bluetooth", false)
                return
            }

            if (activeGatt != null) {
                Log.d(TAG, "Native GATT already active or connecting ($reason)")
                return
            }

            val targetAddress = cfg.deviceAddress
            val remoteDevice: BluetoothDevice = try {
                adapter.getRemoteDevice(targetAddress)
            } catch (e: Exception) {
                WSGNativeConfigStore.updateNativeBleTelemetry(this, "INVALID_ADDRESS", e.message)
                return
            }

            val myEpoch = gattEpoch.incrementAndGet()
            WSGNativeConfigStore.updateNativeBleTelemetry(this, "CONNECTING")
            emitStatusUpdate("CONNECTING", false)
            Log.i(TAG, "Connecting native GATT ($reason) epoch=$myEpoch addr=${targetAddress.takeLast(5)}")

            activeGatt = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                remoteDevice.connectGatt(this, false, createGattCallback(myEpoch), BluetoothDevice.TRANSPORT_LE)
            } else {
                remoteDevice.connectGatt(this, false, createGattCallback(myEpoch))
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun closeNativeGatt(reason: String) {
        synchronized(connectLock) {
            gattEpoch.incrementAndGet()
            pendingDescriptorQueue.clear()
            streamBuffer.reset()
            try {
                activeGatt?.disconnect()
            } catch (_: Exception) {
            }
            try {
                activeGatt?.close()
            } catch (_: Exception) {
            }
            activeGatt = null
            WSGNativeConfigStore.updateNativeBleTelemetry(this, "IDLE")
            Log.d(TAG, "Closed native GATT: $reason")
        }
    }

    private fun createGattCallback(epoch: Int): BluetoothGattCallback {
        return object : BluetoothGattCallback() {
            @SuppressLint("MissingPermission")
            override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
                if (epoch != gattEpoch.get()) {
                    try { gatt.close() } catch (_: Exception) {}
                    return
                }
                val cfg = WSGNativeConfigStore.getMonitoringConfig(this@WSGConnectedDeviceService)
                if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                    reconnectAttempt = 0
                    WSGNativeConfigStore.updateNativeBleTelemetry(this@WSGConnectedDeviceService, "CONNECTED")
                    emitStatusUpdate("CONNECTED", true)
                    updateMonitoringNotificationUnsafe(cfg.deviceName, "Connected natively to ${cfg.deviceName} — 24/7 safety active", true)
                    try {
                        gatt.requestMtu(247)
                    } catch (_: Exception) {
                        gatt.discoverServices()
                    }
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED || status != BluetoothGatt.GATT_SUCCESS) {
                    synchronized(connectLock) {
                        try { gatt.close() } catch (_: Exception) {}
                        if (activeGatt == gatt) activeGatt = null
                    }
                    if (!cfg.armedEnabled || cfg.jsBleActive) {
                        WSGNativeConfigStore.updateNativeBleTelemetry(this@WSGConnectedDeviceService, "IDLE")
                        return
                    }
                    reconnectAttempt += 1
                    val baseDelay = min(60_000L, 2_000L * (1L shl min(reconnectAttempt - 1, 4)))
                    val jitter = Random.nextLong(200L, 900L)
                    val delay = baseDelay + jitter
                    WSGNativeConfigStore.updateNativeBleTelemetry(this@WSGConnectedDeviceService, "RECONNECTING", "GATT status=$status")
                    emitStatusUpdate("RECONNECTING", false)
                    updateMonitoringNotificationUnsafe(cfg.deviceName, "Reconnecting to ${cfg.deviceName} (attempt $reconnectAttempt)...", false)
                    scheduleNativeConnectIfEligible(delay, "GATT disconnect status=$status")
                }
            }

            @SuppressLint("MissingPermission")
            override fun onMtuChanged(gatt: BluetoothGatt, mtu: Int, status: Int) {
                if (epoch != gattEpoch.get()) return
                gatt.discoverServices()
            }

            @SuppressLint("MissingPermission")
            override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
                if (epoch != gattEpoch.get() || status != BluetoothGatt.GATT_SUCCESS) return
                val svc = gatt.getService(WSG_SERVICE_UUID) ?: return
                pendingDescriptorQueue.clear()
                svc.getCharacteristic(CHAR_EVENT_LOG_UUID)?.let { pendingDescriptorQueue.add(it) }
                svc.getCharacteristic(CHAR_STATUS_UUID)?.let { pendingDescriptorQueue.add(it) }
                subscribeNextCharacteristic(gatt)
            }

            override fun onDescriptorWrite(gatt: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) {
                if (epoch != gattEpoch.get()) return
                subscribeNextCharacteristic(gatt)
            }

            override fun onCharacteristicChanged(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray) {
                if (epoch != gattEpoch.get()) return
                handleIncomingNativeBleBytes(value)
            }

            @Suppress("DEPRECATION")
            override fun onCharacteristicChanged(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) return
                if (epoch != gattEpoch.get()) return
                characteristic.value?.let { handleIncomingNativeBleBytes(it) }
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun subscribeNextCharacteristic(gatt: BluetoothGatt) {
        val nextChar = pendingDescriptorQueue.removeFirstOrNull() ?: return
        gatt.setCharacteristicNotification(nextChar, true)
        val cccd = nextChar.getDescriptor(CCCD_UUID) ?: run {
            subscribeNextCharacteristic(gatt)
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            gatt.writeDescriptor(cccd, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE)
        } else {
            @Suppress("DEPRECATION")
            cccd.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
            @Suppress("DEPRECATION")
            gatt.writeDescriptor(cccd)
        }
    }

    private fun handleIncomingNativeBleBytes(bytes: ByteArray) {
        if (bytes.isEmpty()) return
        WSGNativeConfigStore.updateNativeBleTelemetry(this, "CONNECTED")
        try {
            streamBuffer.write(bytes)
            if (streamBuffer.size() > 8192) {
                streamBuffer.reset()
                return
            }
            val raw = streamBuffer.toString("UTF-8")
            val trimmed = raw.trim()
            if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
                // Handle noisy prefix bytes safely if a JSON object exists inside
                val openIdx = trimmed.indexOf('{')
                val closeIdx = trimmed.lastIndexOf('}')
                if (openIdx < 0 || closeIdx <= openIdx) return
            }
            streamBuffer.reset()
            val candidate = if (trimmed.startsWith("{") && trimmed.endsWith("}")) trimmed
            else trimmed.substring(trimmed.indexOf('{'), trimmed.lastIndexOf('}') + 1)

            val doc = JSONObject(candidate)
            val evt = doc.optString("event").uppercase()
            val st = doc.optString("status").uppercase()
            val type = doc.optString("type").uppercase()

            // Reject resolved/cancelled/safe updates and mark event closed locally
            if (st in setOf("RESOLVED", "CANCELLED", "SAFE", "NORMAL", "CLEAR")) {
                val closedId = doc.optString("eventId").takeIf { it.isNotBlank() }
                if (closedId != null) {
                    WSGAlarmPlayer.stopForAcknowledgeOrResolution(this, closedId, markClosed = true)
                    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                    nm?.cancel(notificationIdForEvent(closedId))
                }
                return
            }

            val isEmergency = evt == "EMERGENCY" || evt == "TEST_EMERGENCY" || st == "EMERGENCY" || st == "TEST_EMERGENCY" || type == "EMERGENCY"
            if (!isEmergency) return

            val cfg = WSGNativeConfigStore.getMonitoringConfig(this)
            val eventId = doc.optString("eventId").takeIf { it.isNotBlank() }
                ?: doc.optString("id").takeIf { it.isNotBlank() }
                ?: "ble_${System.currentTimeMillis()}"
            val isTest = evt == "TEST_EMERGENCY" || st == "TEST_EMERGENCY" || doc.optBoolean("isTest", false) || doc.optBoolean("is_test", false)
            val trigger = doc.optString("trigger").takeIf { it.isNotBlank() } ?: if (isTest) "TEST_EMERGENCY" else "BLE_FALL_EMERGENCY"
            val devId = doc.optString("deviceId").takeIf { it.isNotBlank() } ?: (cfg.deviceId ?: "WSG-01")
            val loc = doc.optString("room").takeIf { it.isNotBlank() } ?: cfg.deviceLocation

            dispatchEmergencyAlertIfFresh(eventId, cfg.deviceName, devId, loc, trigger, isTest, "native_ble_background")
        } catch (_: Exception) {
            // Keep incomplete fragment if under cap; discard on severe parse corruption
            if (streamBuffer.size() > 2048) {
                streamBuffer.reset()
            }
        }
    }

    private fun dispatchEmergencyAlertIfFresh(
        eventId: String,
        deviceName: String,
        deviceId: String,
        location: String,
        trigger: String,
        isTest: Boolean,
        sourceChannel: String
    ) {
        if (WSGNativeConfigStore.isEventProcessedOrClosed(this, eventId)) {
            Log.d(TAG, "Deduplicated or closed emergency event ignored: $eventId ($sourceChannel)")
            return
        }
        WSGNativeConfigStore.markEventProcessed(this, eventId)

        // Capture event durably into native outbox so JS termination/reboot or internet loss never drops it
        val cfg = WSGNativeConfigStore.getMonitoringConfig(this)
        val auth = WSGNativeConfigStore.getAuthConfig(this)
        val nowMs = System.currentTimeMillis()
        if (cfg.isOwner && !auth.userId.isNullOrBlank()) {
            WSGNativeConfigStore.enqueuePendingEmergency(
                this,
                WSGNativeConfigStore.PendingEmergencyEntry(
                    eventId = eventId,
                    deviceId = deviceId,
                    deviceName = deviceName,
                    location = location,
                    trigger = trigger,
                    isTest = isTest,
                    userId = auth.userId,
                    detectedAtMs = nowMs,
                    queuedAtMs = nowMs
                )
            )
        }

        WSGForegroundServiceModule.emitEventToJs(
            "wsgNativeEmergencyReceived",
            mapOf(
                "eventId" to eventId,
                "deviceId" to deviceId,
                "deviceName" to deviceName,
                "location" to location,
                "trigger" to trigger,
                "isTest" to isTest,
                "source" to sourceChannel
            )
        )

        dispatchCompliantEmergencyNotification(eventId, deviceName, deviceId, location, trigger, isTest)
    }

    private fun dispatchCompliantEmergencyNotification(
        eventId: String,
        deviceName: String,
        deviceId: String,
        location: String,
        trigger: String,
        isTest: Boolean
    ) {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val alertPrefs = WSGNativeConfigStore.getAlertPreferences(this)
        val notifId = notificationIdForEvent(eventId)
        val displayLocation = if (alertPrefs.lockScreenHideLocation) "Protected Washroom" else location

        val fullScreenIntent = EmergencyAlertActivity.createIntent(
            this,
            eventId,
            deviceName,
            deviceId,
            location,
            trigger,
            System.currentTimeMillis(),
            isTest
        )
        val fullScreenPendingIntent = PendingIntent.getActivity(
            this,
            notifId,
            fullScreenIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val ackIntent = Intent(this, WSGNotificationActionReceiver::class.java).apply {
            action = WSGNotificationActionReceiver.ACTION_ACKNOWLEDGE
            putExtra(WSGNotificationActionReceiver.EXTRA_EVENT_ID, eventId)
            putExtra(WSGNotificationActionReceiver.EXTRA_DEVICE_ID, deviceId)
            putExtra(WSGNotificationActionReceiver.EXTRA_NOTIFICATION_ID, notifId)
        }
        val ackPendingIntent = PendingIntent.getBroadcast(
            this,
            notifId + 10_000,
            ackIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val silenceIntent = Intent(this, WSGNotificationActionReceiver::class.java).apply {
            action = WSGNotificationActionReceiver.ACTION_SILENCE_LOCAL
            putExtra(WSGNotificationActionReceiver.EXTRA_EVENT_ID, eventId)
            putExtra(WSGNotificationActionReceiver.EXTRA_DEVICE_ID, deviceId)
            putExtra(WSGNotificationActionReceiver.EXTRA_NOTIFICATION_ID, notifId)
        }
        val silencePendingIntent = PendingIntent.getBroadcast(
            this,
            notifId + 20_000,
            silenceIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val title = if (isTest) "TEST EMERGENCY: $deviceName" else "CRITICAL EMERGENCY: $deviceName"
        val body = "$trigger reported at $displayLocation. Immediate check recommended."

        val builder = NotificationCompat.Builder(this, EMERGENCY_CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(
                if (alertPrefs.lockScreenHideLocation) NotificationCompat.VISIBILITY_PRIVATE
                else NotificationCompat.VISIBILITY_PUBLIC
            )
            .setAutoCancel(false)
            .setOngoing(true)
            .setContentIntent(fullScreenPendingIntent)
            .addAction(android.R.drawable.ic_menu_view, "VIEW EMERGENCY", fullScreenPendingIntent)
            .addAction(android.R.drawable.ic_menu_send, "ACKNOWLEDGE", ackPendingIntent)
            .addAction(android.R.drawable.ic_lock_silent_mode, "SILENCE PHONE", silencePendingIntent)

        val canUseFullScreen = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            manager.canUseFullScreenIntent()
        } else {
            true
        }

        if (alertPrefs.fullScreenEnabled && canUseFullScreen) {
            builder.setFullScreenIntent(fullScreenPendingIntent, true)
        }

        // Start native USAGE_ALARM playback directly without bypassing OS settings
        WSGAlarmPlayer.playEmergencyAlarm(this, eventId)

        manager.notify(notifId, builder.build())
    }

    private fun updateMonitoringNotificationUnsafe(deviceName: String, statusText: String, isConnected: Boolean) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        nm.notify(NOTIFICATION_ID, buildMonitoringNotification(deviceName, statusText, isConnected))
    }

    private fun emitStatusUpdate(state: String, isConnected: Boolean) {
        WSGForegroundServiceModule.emitEventToJs(
            "wsgNativeServiceStateChanged",
            mapOf("state" to state, "isConnected" to isConnected, "serviceRunning" to running.get())
        )
    }

    private fun createChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

            val monitoringChannel = NotificationChannel(
                MONITORING_CHANNEL_ID,
                "Safety Guardian Background Service",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Maintains persistent Bluetooth connection to WSG-01 safety device"
                setShowBadge(false)
                enableLights(false)
                enableVibration(false)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
            manager.createNotificationChannel(monitoringChannel)

            val audioAttributes = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()

            val emergencyChannel = NotificationChannel(
                EMERGENCY_CHANNEL_ID,
                "Emergency Alerts (Life Safety)",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Urgent washroom fall and life-safety alerts requiring immediate attention"
                setShowBadge(true)
                enableLights(true)
                lightColor = android.graphics.Color.RED
                enableVibration(true)
                vibrationPattern = WSGAlarmPlayer.urgentVibrationPattern
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                setBypassDnd(true)
                val rawResId = resources.getIdentifier("wsg_siren", "raw", packageName).takeIf { it != 0 }
                    ?: resources.getIdentifier("emergency_siren", "raw", packageName)
                if (rawResId != 0) {
                    val soundUri = Uri.parse("android.resource://$packageName/$rawResId")
                    setSound(soundUri, audioAttributes)
                }
            }
            manager.createNotificationChannel(emergencyChannel)
        }
    }

    private fun buildMonitoringNotification(deviceName: String, statusText: String, isConnected: Boolean): Notification {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        val pendingIntent = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val title = if (isConnected) "Washroom Safety Active" else "Washroom Safety Guardian"

        return NotificationCompat.Builder(this, MONITORING_CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(statusText)
            .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setContentIntent(pendingIntent)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .build()
    }
}
