package com.sanjuamazing.app

import android.app.NotificationManager
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * WSGForegroundServiceModule
 *
 * Bridges React Native services (`BleForegroundService`, `ConnectionManager`,
 * `EmergencySoundService`, `EmergencyPushService`, `PendingAckQueueService`,
 * and `MonitoringReadinessService`) cleanly to Android native components.
 */
class WSGForegroundServiceModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    init {
        activeReactContext = reactContext
    }

    override fun getName(): String = "WSGForegroundService"

    override fun invalidate() {
        if (activeReactContext === reactContext) {
            activeReactContext = null
        }
        super.invalidate()
    }

    companion object {
        @Volatile
        private var activeReactContext: ReactApplicationContext? = null

        fun emitEventToJs(eventName: String, payload: Map<String, Any?>) {
            val ctx = activeReactContext ?: return
            if (!ctx.hasActiveReactInstance()) return
            try {
                val map = Arguments.createMap()
                for ((k, v) in payload) {
                    when (v) {
                        null -> map.putNull(k)
                        is Boolean -> map.putBoolean(k, v)
                        is Int -> map.putInt(k, v)
                        is Long -> map.putDouble(k, v.toDouble())
                        is Double -> map.putDouble(k, v)
                        else -> map.putString(k, v.toString())
                    }
                }
                ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    .emit(eventName, map)
            } catch (_: Exception) {
            }
        }
    }

    @ReactMethod
    fun startService(deviceName: String, statusText: String, promise: Promise) {
        try {
            WSGConnectedDeviceService.startService(reactContext, deviceName, statusText)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("START_SERVICE_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun updateStatus(deviceName: String, statusText: String, isConnected: Boolean, promise: Promise) {
        try {
            WSGConnectedDeviceService.updateService(reactContext, deviceName, statusText, isConnected)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("UPDATE_SERVICE_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun stopService(promise: Promise) {
        try {
            WSGConnectedDeviceService.stopService(reactContext)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("STOP_SERVICE_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun clearSessionAndStop(promise: Promise) {
        try {
            WSGConnectedDeviceService.clearSessionAndStop(reactContext)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("CLEAR_SESSION_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun setJsBleActive(active: Boolean, promise: Promise) {
        try {
            WSGConnectedDeviceService.setJsBleHandover(reactContext, active)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("SET_JS_BLE_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun configureMonitoring(
        armedEnabled: Boolean,
        deviceId: String?,
        deviceAddress: String?,
        deviceName: String?,
        deviceLocation: String?,
        isOwner: Boolean,
        supabaseUrl: String?,
        supabaseAnonKey: String?,
        userAccessToken: String?,
        userId: String?,
        userEmail: String?,
        tokenExpiresAtSec: Double,
        promise: Promise
    ) {
        try {
            WSGNativeConfigStore.saveMonitoringConfig(
                reactContext,
                armedEnabled,
                deviceId,
                deviceAddress,
                deviceName,
                deviceLocation,
                isOwner
            )
            WSGNativeConfigStore.saveAuthSession(
                reactContext,
                supabaseUrl,
                supabaseAnonKey,
                userAccessToken,
                userId,
                userEmail,
                tokenExpiresAtSec.toLong()
            )
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("CONFIGURE_MONITORING_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun updateAlertPreferences(
        fullScreenEnabled: Boolean,
        wakeScreenEnabled: Boolean,
        alarmAudioEnabled: Boolean,
        vibrationEnabled: Boolean,
        lockScreenHideLocation: Boolean,
        promise: Promise
    ) {
        try {
            WSGNativeConfigStore.saveAlertPreferences(
                reactContext,
                fullScreenEnabled,
                wakeScreenEnabled,
                alarmAudioEnabled,
                vibrationEnabled,
                lockScreenHideLocation
            )
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("UPDATE_PREFS_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun launchFullScreenAlert(
        eventId: String,
        deviceName: String,
        deviceId: String,
        location: String,
        trigger: String,
        isTest: Boolean,
        promise: Promise
    ) {
        try {
            WSGConnectedDeviceService.triggerEmergencyAlert(
                reactContext,
                eventId,
                deviceName,
                deviceId,
                location,
                trigger,
                isTest
            )
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("LAUNCH_ALERT_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun playEmergencyAlarm(eventId: String, maxDurationMs: Double, promise: Promise) {
        try {
            WSGAlarmPlayer.playEmergencyAlarm(reactContext, eventId, maxDurationMs.toLong())
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("PLAY_ALARM_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun stopEmergencyAlarm(promise: Promise) {
        try {
            WSGAlarmPlayer.stopAlarm(reactContext)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("STOP_ALARM_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun isAlarmActive(promise: Promise) {
        try {
            promise.resolve(WSGAlarmPlayer.isAlarmActive())
        } catch (e: Exception) {
            promise.reject("CHECK_ALARM_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun markEventProcessedNative(eventId: String, isClosed: Boolean, promise: Promise) {
        try {
            if (isClosed) {
                WSGNativeConfigStore.markEventClosed(reactContext, eventId)
            } else {
                WSGNativeConfigStore.markEventProcessed(reactContext, eventId)
            }
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("MARK_EVENT_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun hasProcessedEventNative(eventId: String, promise: Promise) {
        try {
            promise.resolve(WSGNativeConfigStore.isEventProcessedOrClosed(reactContext, eventId))
        } catch (e: Exception) {
            promise.reject("CHECK_EVENT_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun getPendingAcknowledgements(promise: Promise) {
        try {
            val list = WSGNativeConfigStore.getPendingAcks(reactContext)
            val arr: WritableArray = Arguments.createArray()
            for (item in list) {
                val m = Arguments.createMap()
                m.putString("eventId", item.eventId)
                m.putString("deviceId", item.deviceId)
                m.putString("action", item.action)
                m.putString("actorName", item.actorName)
                m.putString("userId", item.userId)
                m.putDouble("queuedAtMs", item.queuedAtMs.toDouble())
                m.putInt("attempts", item.attempts)
                m.putString("syncStatus", item.syncStatus)
                if (item.lastError != null) m.putString("lastError", item.lastError) else m.putNull("lastError")
                arr.pushMap(m)
            }
            promise.resolve(arr)
        } catch (e: Exception) {
            promise.reject("GET_PENDING_ACKS_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun getPendingEmergencyEvents(promise: Promise) {
        try {
            val auth = WSGNativeConfigStore.getAuthConfig(reactContext)
            val currentUserId = auth.userId
            val list = WSGNativeConfigStore.getPendingEmergencies(reactContext)
            val arr: WritableArray = Arguments.createArray()
            for (item in list) {
                if (!currentUserId.isNullOrBlank() && item.userId != currentUserId) continue
                val m = Arguments.createMap()
                m.putString("eventId", item.eventId)
                m.putString("deviceId", item.deviceId)
                m.putString("deviceName", item.deviceName)
                m.putString("location", item.location)
                m.putString("trigger", item.trigger)
                m.putBoolean("isTest", item.isTest)
                m.putString("userId", item.userId)
                m.putDouble("detectedAtMs", item.detectedAtMs.toDouble())
                m.putDouble("queuedAtMs", item.queuedAtMs.toDouble())
                arr.pushMap(m)
            }
            promise.resolve(arr)
        } catch (e: Exception) {
            promise.reject("GET_PENDING_EMERGENCIES_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun markPendingEmergencySynced(eventId: String, promise: Promise) {
        try {
            WSGNativeConfigStore.removePendingEmergency(reactContext, eventId)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("MARK_EMERGENCY_SYNCED_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun flushPendingAcknowledgements(promise: Promise) {
        try {
            WSGNativeAckSync.flushPendingAsync(reactContext) { synced, remaining ->
                val res = Arguments.createMap()
                res.putInt("syncedCount", synced)
                res.putInt("remainingCount", remaining)
                promise.resolve(res)
            }
        } catch (e: Exception) {
            promise.reject("FLUSH_PENDING_ACKS_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun canUseFullScreenIntent(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val notificationManager = reactContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                promise.resolve(notificationManager?.canUseFullScreenIntent() ?: false)
            } else {
                promise.resolve(true)
            }
        } catch (e: Exception) {
            promise.reject("PERMISSION_CHECK_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun getReadinessMetrics(promise: Promise) {
        try {
            val nm = reactContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            val pm = reactContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
            val bm = reactContext.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
            val telemetry = WSGNativeConfigStore.getTelemetrySnapshot(reactContext)
            val cfg = WSGNativeConfigStore.getMonitoringConfig(reactContext)

            val canUseFullScreen = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                nm?.canUseFullScreenIntent() ?: false
            } else {
                true
            }
            val notificationsEnabled = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                nm?.areNotificationsEnabled() ?: false
            } else {
                true
            }
            var channelImportance = -1
            var channelBlocked = false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm != null) {
                val ch = nm.getNotificationChannel(WSGConnectedDeviceService.EMERGENCY_CHANNEL_ID)
                if (ch != null) {
                    channelImportance = ch.importance
                    channelBlocked = ch.importance == NotificationManager.IMPORTANCE_NONE
                }
            }
            val ignoringBatteryOpt = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && pm != null) {
                pm.isIgnoringBatteryOptimizations(reactContext.packageName)
            } else {
                true
            }

            val map: WritableMap = Arguments.createMap()
            map.putBoolean("serviceRunning", WSGConnectedDeviceService.isServiceRunning())
            map.putString("nativeBleState", (telemetry["nativeBleState"] as? String) ?: "IDLE")
            map.putDouble("lastNativeHeartbeatMs", ((telemetry["lastNativeHeartbeatMs"] as? Long) ?: 0L).toDouble())
            map.putString("lastRecoveryReason", telemetry["lastRecoveryReason"] as? String)
            map.putBoolean("notificationsEnabled", notificationsEnabled)
            map.putInt("emergencyChannelImportance", channelImportance)
            map.putBoolean("emergencyChannelBlocked", channelBlocked)
            map.putBoolean("canUseFullScreenIntent", canUseFullScreen)
            map.putBoolean("ignoringBatteryOptimizations", ignoringBatteryOpt)
            map.putBoolean("bluetoothAdapterEnabled", bm?.adapter?.isEnabled ?: false)
            map.putBoolean("hasConnectedDevicePermissions", WSGConnectedDeviceService.hasConnectedDeviceRuntimePermissions(reactContext))
            map.putBoolean("armedEnabled", cfg.armedEnabled)
            promise.resolve(map)
        } catch (e: Exception) {
            promise.reject("READINESS_METRICS_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun openFullScreenIntentSettings(promise: Promise) {
        try {
            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT)
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
            }.apply {
                data = Uri.parse("package:" + reactContext.packageName)
                flags = Intent.FLAG_ACTIVITY_NEW_TASK
            }
            reactContext.startActivity(intent)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("OPEN_SETTINGS_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun openEmergencyChannelSettings(promise: Promise) {
        try {
            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, reactContext.packageName)
                    putExtra(Settings.EXTRA_CHANNEL_ID, WSGConnectedDeviceService.EMERGENCY_CHANNEL_ID)
                }
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.parse("package:" + reactContext.packageName)
                }
            }
            intent.flags = Intent.FLAG_ACTIVITY_NEW_TASK
            reactContext.startActivity(intent)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("OPEN_CHANNEL_SETTINGS_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun getAlarmVolumeStatus(promise: Promise) {
        try {
            val status = WSGAlarmPlayer.getAlarmVolumeStatus(reactContext)
            val map: WritableMap = Arguments.createMap()
            map.putInt("currentVolume", (status["currentVolume"] as? Int) ?: -1)
            map.putInt("maxVolume", (status["maxVolume"] as? Int) ?: -1)
            map.putInt("percentage", (status["percentage"] as? Int) ?: 0)
            map.putBoolean("isMuted", (status["isMuted"] as? Boolean) ?: false)
            map.putBoolean("isLow", (status["isLow"] as? Boolean) ?: false)
            map.putBoolean("dndActive", (status["dndActive"] as? Boolean) ?: false)
            map.putBoolean("dndPolicyAccess", (status["dndPolicyAccess"] as? Boolean) ?: false)
            promise.resolve(map)
        } catch (e: Exception) {
            promise.reject("GET_VOLUME_FAILED", e.message, e)
        }
    }
}
