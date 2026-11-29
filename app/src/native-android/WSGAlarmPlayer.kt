package com.sanjuamazing.app

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Log

/**
 * WSGAlarmPlayer
 *
 * Dedicated hardware-level emergency audio & vibration engine:
 * 1. Uses AudioAttributes.USAGE_ALARM with CONTENT_TYPE_SONIFICATION.
 *    In Android, the ALARM audio stream bypasses the standard ringer silent/vibrate
 *    hardware switch (sounding audibly unless the user's alarm volume itself is zero).
 * 2. Bundled local siren audio fallback (res/raw/wsg_siren or asset) so alarm works 100% offline.
 * 3. Urgent multi-pulse vibration pattern: [0, 1000, 500, 1000, 500, 1000].
 * 4. Maximum duration safety cutoff (default 3 minutes = 180 seconds) to avoid battery exhaustion.
 * 5. Queries AudioManager.STREAM_ALARM to detect if alarm volume is low or muted.
 * 6. Thread-safe singleton with deduplication by eventId.
 */
object WSGAlarmPlayer {
    private const val TAG = "WSGAlarmPlayer"
    private const val DEFAULT_MAX_DURATION_MS = 180_000L // 3 minutes timeout

    private var mediaPlayer: MediaPlayer? = null
    private var vibrator: Vibrator? = null
    private var isPlaying = false
    private var activeEventId: String? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var timeoutRunnable: Runnable? = null

    val urgentVibrationPattern = longArrayOf(0, 1000, 500, 1000, 500, 1000)

    @Synchronized
    fun playEmergencyAlarm(context: Context, eventId: String? = null, maxDurationMs: Long = DEFAULT_MAX_DURATION_MS) {
        // Prevent duplicate simultaneous playback for the same event
        if (isPlaying && eventId != null && eventId == activeEventId) {
            Log.d(TAG, "playEmergencyAlarm: Already playing for eventId $eventId, skipping duplicate")
            return
        }

        stopAlarm(context)
        activeEventId = eventId
        isPlaying = true

        Log.i(TAG, "playEmergencyAlarm: Starting emergency siren & vibration for eventId: $eventId")

        try {
            // 1. Setup Vibrator
            vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vibratorManager = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                vibratorManager?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            }

            vibrator?.let { vib ->
                if (vib.hasVibrator()) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        val effect = VibrationEffect.createWaveform(urgentVibrationPattern, 0) // 0 = repeat from index 0
                        vib.vibrate(effect)
                    } else {
                        @Suppress("DEPRECATION")
                        vib.vibrate(urgentVibrationPattern, 0)
                    }
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Failed to start emergency vibration", e)
        }

        try {
            // 2. Setup MediaPlayer with USAGE_ALARM
            val audioAttributes = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()

            // Look for raw resource wsg_siren or emergency_siren
            val rawResId = context.resources.getIdentifier("wsg_siren", "raw", context.packageName).takeIf { it != 0 }
                ?: context.resources.getIdentifier("emergency_siren", "raw", context.packageName)

            val player = if (rawResId != 0) {
                MediaPlayer.create(context, rawResId, audioAttributes, 0)
            } else {
                null
            }

            if (player != null) {
                mediaPlayer = player
                player.isLooping = true
                player.setAudioAttributes(audioAttributes)
                player.setVolume(1.0f, 1.0f)
                player.start()
            } else {
                Log.w(TAG, "No raw siren resource found, attempting default alarm tone fallback")
                val alertUri = android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_ALARM)
                    ?: android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_NOTIFICATION)
                val fallbackPlayer = MediaPlayer().apply {
                    setDataSource(context, alertUri)
                    setAudioAttributes(audioAttributes)
                    isLooping = true
                    setVolume(1.0f, 1.0f)
                    prepare()
                    start()
                }
                mediaPlayer = fallbackPlayer
            }
        } catch (e: Exception) {
            Log.e(TAG, "Error starting emergency alarm audio", e)
        }

        // Safety timeout to automatically stop playback after max duration
        timeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        timeoutRunnable = Runnable {
            Log.i(TAG, "Emergency alarm timeout reached (${maxDurationMs}ms). Silencing audio.")
            stopAlarm(context)
        }
        mainHandler.postDelayed(timeoutRunnable!!, maxDurationMs)
    }

    @Synchronized
    fun stopAlarm(context: Context) {
        if (!isPlaying && mediaPlayer == null && vibrator == null) return

        Log.i(TAG, "stopAlarm: Silencing emergency audio & stopping vibration")

        timeoutRunnable?.let {
            mainHandler.removeCallbacks(it)
            timeoutRunnable = null
        }

        try {
            mediaPlayer?.let { player ->
                if (player.isPlaying) {
                    player.stop()
                }
                player.reset()
                player.release()
            }
        } catch (e: Exception) {
            Log.w(TAG, "Error releasing MediaPlayer", e)
        } finally {
            mediaPlayer = null
        }

        try {
            vibrator?.cancel()
        } catch (e: Exception) {
            Log.w(TAG, "Error cancelling Vibrator", e)
        } finally {
            vibrator = null
        }

        isPlaying = false
    }

    fun isAlarmActive(): Boolean = isPlaying

    fun getActiveEventId(): String? = activeEventId

    /**
     * Inspect system alarm volume (STREAM_ALARM).
     * Returns a map with current volume, max volume, and whether volume is currently 0 or low.
     */
    fun getAlarmVolumeStatus(context: Context): Map<String, Any> {
        val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        if (audioManager == null) {
            return mapOf(
                "currentVolume" to -1,
                "maxVolume" to -1,
                "percentage" to 0,
                "isMuted" to false,
                "isLow" to false
            )
        }

        val current = audioManager.getStreamVolume(AudioManager.STREAM_ALARM)
        val max = audioManager.getStreamMaxVolume(AudioManager.STREAM_ALARM)
        val percentage = if (max > 0) ((current.toFloat() / max.toFloat()) * 100).toInt() else 0
        val isMuted = current == 0
        val isLow = percentage < 30

        return mapOf(
            "currentVolume" to current,
            "maxVolume" to max,
            "percentage" to percentage,
            "isMuted" to isMuted,
            "isLow" to isLow
        )
    }
}
