package com.sanjuamazing.app

import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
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
 * 1. Uses AudioAttributes.USAGE_ALARM + transient audio focus (AudioFocusRequest on API 26+).
 * 2. Respects user-configured alarmAudioEnabled & vibrationEnabled preferences.
 * 3. Deduplicates concurrent playback by eventId so BLE & cloud push never double-play.
 * 4. Separates local alarm silencing (phone only) from emergency resolution (physical alarm stays active).
 * 5. Enforces bounded safety duration (default 180s) and cleanly abandons audio focus on stop.
 * 6. Reads STREAM_ALARM volume & OS DND state honestly without silently changing user volume or DND.
 */
object WSGAlarmPlayer {
    private const val TAG = "WSGAlarmPlayer"
    private const val DEFAULT_MAX_DURATION_MS = 180_000L

    private var mediaPlayer: MediaPlayer? = null
    private var vibrator: Vibrator? = null
    private var audioFocusRequest: AudioFocusRequest? = null
    private var audioManagerRef: AudioManager? = null
    private var isPlaying = false
    private var activeEventId: String? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var timeoutRunnable: Runnable? = null

    val urgentVibrationPattern = longArrayOf(0, 1000, 500, 1000, 500, 1000)

    private val audioFocusChangeListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        when (focusChange) {
            AudioManager.AUDIOFOCUS_LOSS -> {
                // External alarm or higher priority audio took focus permanently
                mediaPlayer?.let {
                    try {
                        if (it.isPlaying) it.setVolume(0.35f, 0.35f)
                    } catch (_: Exception) {
                    }
                }
            }
            AudioManager.AUDIOFOCUS_GAIN -> {
                mediaPlayer?.let {
                    try {
                        if (it.isPlaying) it.setVolume(1.0f, 1.0f)
                    } catch (_: Exception) {
                    }
                }
            }
        }
    }

    @Synchronized
    fun playEmergencyAlarm(
        context: Context,
        eventId: String? = null,
        maxDurationMs: Long = DEFAULT_MAX_DURATION_MS
    ) {
        val prefs = WSGNativeConfigStore.getAlertPreferences(context)
        if (!prefs.alarmAudioEnabled && !prefs.vibrationEnabled) {
            Log.i(TAG, "playEmergencyAlarm: Both audio and vibration disabled in user alert settings")
            return
        }

        if (isPlaying && eventId != null && eventId == activeEventId) {
            Log.d(TAG, "playEmergencyAlarm: Already playing for eventId $eventId, skipping duplicate")
            return
        }

        stopAlarm(context)
        activeEventId = eventId
        isPlaying = true

        Log.i(TAG, "playEmergencyAlarm: Starting alarm for eventId=$eventId audio=${prefs.alarmAudioEnabled} vib=${prefs.vibrationEnabled}")

        if (prefs.vibrationEnabled) {
            startVibration(context)
        }

        if (prefs.alarmAudioEnabled) {
            startAudioSiren(context)
        }

        timeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        timeoutRunnable = Runnable {
            Log.i(TAG, "Emergency alarm max duration reached (${maxDurationMs}ms). Silencing local playback.")
            stopAlarm(context)
        }
        mainHandler.postDelayed(timeoutRunnable!!, maxDurationMs.coerceIn(3_000L, 600_000L))
    }

    private fun startVibration(context: Context) {
        try {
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
                        val effect = VibrationEffect.createWaveform(urgentVibrationPattern, 0)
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
    }

    private fun startAudioSiren(context: Context) {
        try {
            val audioAttributes = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()

            val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            audioManagerRef = audioManager
            if (audioManager != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    val focusReq = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                        .setAudioAttributes(audioAttributes)
                        .setAcceptsDelayedFocusGain(true)
                        .setOnAudioFocusChangeListener(audioFocusChangeListener)
                        .build()
                    audioFocusRequest = focusReq
                    audioManager.requestAudioFocus(focusReq)
                } else {
                    @Suppress("DEPRECATION")
                    audioManager.requestAudioFocus(
                        audioFocusChangeListener,
                        AudioManager.STREAM_ALARM,
                        AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
                    )
                }
            }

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
                val alertUri = android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_ALARM)
                    ?: android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_NOTIFICATION)
                if (alertUri != null) {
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
            }
        } catch (e: Exception) {
            Log.e(TAG, "Error starting emergency alarm audio", e)
        }
    }

    @Synchronized
    fun stopForAcknowledgeOrResolution(context: Context, eventId: String?, markClosed: Boolean = false) {
        if (markClosed && !eventId.isNullOrBlank()) {
            WSGNativeConfigStore.markEventClosed(context, eventId)
        }
        stopAlarm(context)
    }

    @Synchronized
    fun stopAlarm(context: Context) {
        if (!isPlaying && mediaPlayer == null && vibrator == null && audioFocusRequest == null) return

        Log.i(TAG, "stopAlarm: Silencing mobile alarm & releasing audio focus")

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

        try {
            val am = audioManagerRef ?: (context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager)
            if (am != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    audioFocusRequest?.let { am.abandonAudioFocusRequest(it) }
                } else {
                    @Suppress("DEPRECATION")
                    am.abandonAudioFocus(audioFocusChangeListener)
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Error abandoning AudioFocus", e)
        } finally {
            audioFocusRequest = null
        }

        isPlaying = false
    }

    fun isAlarmActive(): Boolean = isPlaying

    fun getActiveEventId(): String? = activeEventId

    fun getAlarmVolumeStatus(context: Context): Map<String, Any> {
        val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        val notificationManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        val dndActive = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && notificationManager != null) {
                notificationManager.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL
            } else {
                false
            }
        } catch (_: Exception) {
            false
        }
        val dndPolicyAccess = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && notificationManager != null) {
                notificationManager.isNotificationPolicyAccessGranted
            } else {
                false
            }
        } catch (_: Exception) {
            false
        }

        if (audioManager == null) {
            return mapOf(
                "currentVolume" to -1,
                "maxVolume" to -1,
                "percentage" to 0,
                "isMuted" to false,
                "isLow" to false,
                "dndActive" to dndActive,
                "dndPolicyAccess" to dndPolicyAccess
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
            "isLow" to isLow,
            "dndActive" to dndActive,
            "dndPolicyAccess" to dndPolicyAccess
        )
    }
}
