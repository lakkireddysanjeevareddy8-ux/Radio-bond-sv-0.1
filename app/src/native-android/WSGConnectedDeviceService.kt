package com.sanjuamazing.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat

/**
 * WSGConnectedDeviceService
 * 
 * Genuine Android foreground service with foregroundServiceType="connectedDevice".
 * Ensures persistent Bluetooth Low Energy life-safety monitoring is maintained
 * when the application is minimized, screen is locked, or swiped from recent apps.
 */
class WSGConnectedDeviceService : Service() {

    companion object {
        const val CHANNEL_ID = "ble_background_monitoring"
        const val NOTIFICATION_ID = 1001
        const val ACTION_START = "com.sanjuamazing.app.ACTION_START_FG"
        const val ACTION_UPDATE = "com.sanjuamazing.app.ACTION_UPDATE_FG"
        const val ACTION_STOP = "com.sanjuamazing.app.ACTION_STOP_FG"

        const val EXTRA_DEVICE_NAME = "extra_device_name"
        const val EXTRA_STATUS_TEXT = "extra_status_text"
        const val EXTRA_IS_CONNECTED = "extra_is_connected"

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
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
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
            ACTION_START, ACTION_UPDATE -> {
                val deviceName = intent.getStringExtra(EXTRA_DEVICE_NAME) ?: "Washroom Safety Guardian"
                val statusText = intent.getStringExtra(EXTRA_STATUS_TEXT) ?: "24/7 safety monitoring active"
                val isConnected = intent.getBooleanExtra(EXTRA_IS_CONNECTED, true)

                val notification = buildNotification(deviceName, statusText, isConnected)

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
        // Keep foreground service active when app is swiped away from recent apps.
        // Android continues running the process because startForeground() is active.
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Safety Guardian Background Service",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Maintains persistent Bluetooth connection to WSG-01 safety device"
                setShowBadge(false)
                enableLights(false)
                enableVibration(false)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            manager.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(deviceName: String, statusText: String, isConnected: Boolean): Notification {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        val pendingIntent = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        )

        val title = if (isConnected) "Washroom Safety Active" else "Washroom Safety Guardian"

        return NotificationCompat.Builder(this, CHANNEL_ID)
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
