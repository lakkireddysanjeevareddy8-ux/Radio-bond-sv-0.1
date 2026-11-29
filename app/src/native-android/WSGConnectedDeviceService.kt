package com.sanjuamazing.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat

/**
 * WSGConnectedDeviceService
 * 
 * Genuine Android foreground service with foregroundServiceType="connectedDevice".
 * Maintains persistent Bluetooth Low Energy life-safety monitoring when the
 * application is minimized, screen is locked, or swiped from recent apps.
 *
 * Also manages triggering Full-Screen Emergency Intent notifications
 * (`NotificationCompat.Builder.setFullScreenIntent`) directly from the native layer.
 */
class WSGConnectedDeviceService : Service() {

    companion object {
        const val MONITORING_CHANNEL_ID = "ble_background_monitoring"
        const val EMERGENCY_CHANNEL_ID = "emergency_alerts_v2"

        const val NOTIFICATION_ID = 1001
        const val EMERGENCY_NOTIFICATION_BASE_ID = 2000

        const val ACTION_START = "com.sanjuamazing.app.ACTION_START_FG"
        const val ACTION_UPDATE = "com.sanjuamazing.app.ACTION_UPDATE_FG"
        const val ACTION_STOP = "com.sanjuamazing.app.ACTION_STOP_FG"
        const val ACTION_TRIGGER_EMERGENCY = "com.sanjuamazing.app.ACTION_TRIGGER_EMERGENCY"

        const val EXTRA_DEVICE_NAME = "extra_device_name"
        const val EXTRA_DEVICE_ID = "extra_device_id"
        const val EXTRA_STATUS_TEXT = "extra_status_text"
        const val EXTRA_IS_CONNECTED = "extra_is_connected"
        const val EXTRA_EVENT_ID = "extra_event_id"
        const val EXTRA_LOCATION = "extra_location"
        const val EXTRA_TRIGGER = "extra_trigger"
        const val EXTRA_IS_TEST = "extra_is_test"

        fun startService(context: Context, deviceName: String, statusText: String) {
            val intent = Intent(context, WSGConnectedDeviceService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_DEVICE_NAME, deviceName)
                putExtra(EXTRA_STATUS_TEXT, statusText)
                putExtra(EXTRA_IS_CONNECTED, true)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun updateService(context: Context, deviceName: String, statusText: String, isConnected: Boolean) {
            val intent = Intent(context, WSGConnectedDeviceService::class.java).apply {
                action = ACTION_UPDATE
                putExtra(EXTRA_DEVICE_NAME, deviceName)
                putExtra(EXTRA_STATUS_TEXT, statusText)
                putExtra(EXTRA_IS_CONNECTED, isConnected)
            }
            context.startService(intent)
        }

        fun stopService(context: Context) {
            val intent = Intent(context, WSGConnectedDeviceService::class.java).apply {
                action = ACTION_STOP
            }
            context.startService(intent)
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
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannels()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    stopForeground(STOP_FOREGROUND_REMOVE)
                } else {
                    @Suppress("DEPRECATION")
                    stopForeground(true)
                }
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_TRIGGER_EMERGENCY -> {
                val eventId = intent.getStringExtra(EXTRA_EVENT_ID) ?: "EVT-${System.currentTimeMillis()}"
                val deviceName = intent.getStringExtra(EXTRA_DEVICE_NAME) ?: "Washroom Safety Guardian"
                val deviceId = intent.getStringExtra(EXTRA_DEVICE_ID) ?: "WSG-01"
                val location = intent.getStringExtra(EXTRA_LOCATION) ?: "Washroom / Restroom"
                val trigger = intent.getStringExtra(EXTRA_TRIGGER) ?: "Emergency Triggered"
                val isTest = intent.getBooleanExtra(EXTRA_IS_TEST, false)

                dispatchFullScreenEmergencyNotification(eventId, deviceName, deviceId, location, trigger, isTest)
            }
            ACTION_START, ACTION_UPDATE -> {
                val deviceName = intent.getStringExtra(EXTRA_DEVICE_NAME) ?: "Washroom Safety Guardian"
                val statusText = intent.getStringExtra(EXTRA_STATUS_TEXT) ?: "24/7 safety monitoring active"
                val isConnected = intent.getBooleanExtra(EXTRA_IS_CONNECTED, true)

                val notification = buildMonitoringNotification(deviceName, statusText, isConnected)

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(
                        NOTIFICATION_ID,
                        notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
                    )
                } else {
                    startForeground(NOTIFICATION_ID, notification)
                }
            }
        }
        return START_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        super.onTaskRemoved(rootIntent)
        // Maintain continuous background execution when user swipes app from recent apps
    }

    private fun createChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

            // 1. Low priority monitoring channel for continuous Bluetooth session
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

            // 2. High importance emergency alert channel with USAGE_ALARM attributes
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
                // Use bundled or system alarm tone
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
            PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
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

    private fun dispatchFullScreenEmergencyNotification(
        eventId: String,
        deviceName: String,
        deviceId: String,
        location: String,
        trigger: String,
        isTest: Boolean
    ) {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        // Full Screen Intent to EmergencyAlertActivity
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
            eventId.hashCode(),
            fullScreenIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        )

        val title = if (isTest) "⚠️ TEST EMERGENCY: $deviceName" else "🚨 CRITICAL EMERGENCY: $deviceName"
        val body = "$trigger detected at $location. Immediate assistance required."

        val builder = NotificationCompat.Builder(this, EMERGENCY_CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(false)
            .setOngoing(true)
            .setFullScreenIntent(fullScreenPendingIntent, true)
            .setContentIntent(fullScreenPendingIntent)
            .addAction(
                android.R.drawable.ic_menu_view,
                "VIEW EMERGENCY",
                fullScreenPendingIntent
            )

        // Directly launch EmergencyAlertActivity if device is locked or app is in background
        try {
            startActivity(fullScreenIntent)
        } catch (e: Exception) {
            // Android 10+ background activity start restrictions will rely on setFullScreenIntent
        }

        manager.notify(EMERGENCY_NOTIFICATION_BASE_ID, builder.build())
    }
}
