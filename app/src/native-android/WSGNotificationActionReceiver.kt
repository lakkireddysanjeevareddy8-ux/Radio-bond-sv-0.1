package com.sanjuamazing.app

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * WSGNotificationActionReceiver
 *
 * Handles interactive notification action buttons (Acknowledge, Silence Local Alarm)
 * without requiring the React Native JavaScript bundle or UI to be active.
 */
class WSGNotificationActionReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION_SILENCE_LOCAL = "com.sanjuamazing.app.ACTION_NOTIFICATION_SILENCE"
        const val ACTION_ACKNOWLEDGE = "com.sanjuamazing.app.ACTION_NOTIFICATION_ACKNOWLEDGE"

        const val EXTRA_EVENT_ID = "extra_event_id"
        const val EXTRA_DEVICE_ID = "extra_device_id"
        const val EXTRA_NOTIFICATION_ID = "extra_notification_id"
    }

    override fun onReceive(context: Context, intent: Intent) {
        val eventId = intent.getStringExtra(EXTRA_EVENT_ID) ?: return
        val deviceId = intent.getStringExtra(EXTRA_DEVICE_ID) ?: "WSG-01"
        val notificationId = intent.getIntExtra(EXTRA_NOTIFICATION_ID, WSGConnectedDeviceService.notificationIdForEvent(eventId))

        when (intent.action) {
            ACTION_SILENCE_LOCAL -> {
                WSGAlarmPlayer.stopForAcknowledgeOrResolution(context, eventId, markClosed = false)
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                nm?.cancel(notificationId)
                WSGForegroundServiceModule.emitEventToJs(
                    "wsgNativeAlarmSilenced",
                    mapOf("eventId" to eventId, "deviceId" to deviceId)
                )
            }
            ACTION_ACKNOWLEDGE -> {
                val pendingResult = goAsync()
                WSGAlarmPlayer.stopForAcknowledgeOrResolution(context, eventId, markClosed = false)
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                nm?.cancel(notificationId)

                WSGNativeAckSync.submitOrQueueAsync(context, eventId, deviceId, "responding") { result ->
                    WSGForegroundServiceModule.emitEventToJs(
                        "wsgNativeAckResult",
                        mapOf(
                            "eventId" to eventId,
                            "deviceId" to deviceId,
                            "syncStatus" to result.syncStatus,
                            "message" to result.message
                        )
                    )
                    pendingResult.finish()
                }
            }
        }
    }
}
