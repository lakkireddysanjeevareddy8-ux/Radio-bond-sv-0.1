package com.sanjuamazing.app

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap

/**
 * WSGForegroundServiceModule
 * 
 * Bridges React Native BluetoothService and emergency services to:
 * 1. Android connectedDevice foreground service lifecycle.
 * 2. Full-Screen Emergency Intent notification triggering (`NotificationCompat.Builder.setFullScreenIntent`).
 * 3. Hardware-level USAGE_ALARM MediaPlayer siren and vibration playback.
 * 4. Android 14+ `canUseFullScreenIntent()` checks and settings navigation.
 * 5. Hardware alarm stream volume inspection (STREAM_ALARM).
 */
class WSGForegroundServiceModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "WSGForegroundService"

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

    /**
     * Check Android 14+ (API 34) canUseFullScreenIntent status.
     * On Android < 34, returns true by default as USE_FULL_SCREEN_INTENT is granted automatically.
     */
    @ReactMethod
    fun canUseFullScreenIntent(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val notificationManager = reactContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                val canUse = notificationManager?.canUseFullScreenIntent() ?: false
                promise.resolve(canUse)
            } else {
                promise.resolve(true)
            }
        } catch (e: Exception) {
            promise.reject("PERMISSION_CHECK_FAILED", e.message, e)
        }
    }

    /**
     * Open system settings for full-screen intent permission on Android 14+.
     */
    @ReactMethod
    fun openFullScreenIntentSettings(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val intent = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT).apply {
                    data = Uri.parse("package:" + reactContext.packageName)
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK
                }
                reactContext.startActivity(intent)
                promise.resolve(true)
            } else {
                // Pre-Android 14 fallback to app details settings
                val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.parse("package:" + reactContext.packageName)
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK
                }
                reactContext.startActivity(intent)
                promise.resolve(true)
            }
        } catch (e: Exception) {
            promise.reject("OPEN_SETTINGS_FAILED", e.message, e)
        }
    }

    /**
     * Query hardware alarm volume stream (STREAM_ALARM).
     */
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
            promise.resolve(map)
        } catch (e: Exception) {
            promise.reject("GET_VOLUME_FAILED", e.message, e)
        }
    }
}
