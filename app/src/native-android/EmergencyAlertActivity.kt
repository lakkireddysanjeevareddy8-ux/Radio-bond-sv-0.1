package com.sanjuamazing.app

import android.app.Activity
import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * EmergencyAlertActivity
 *
 * Native Lock-Screen & Full-Screen Emergency Presentation Activity:
 * - Renders independently of the React Native JS runtime.
 * - Uses setShowWhenLocked / setTurnScreenOn cleanly without bypassing secure lock-screen auth.
 * - Honors lock-screen privacy settings (`lockScreenHideLocation`) while screen is locked.
 * - Separates:
 *     1. [ ACKNOWLEDGE EMERGENCY ]: Silences local alarm & submits authenticated Phase 4 RPC
 *        (or persists safely in offline PendingAckQueue if offline), NEVER resolving incident
 *        or cancelling the ESP32 physical siren.
 *     2. [ SILENCE PHONE ALARM ONLY ]: Silences phone siren without claiming user response.
 *     3. [ VIEW EMERGENCY DETAILS ]: Requests unlock if needed and opens RN Emergency screen.
 */
class EmergencyAlertActivity : Activity() {

    companion object {
        const val EXTRA_EVENT_ID = "extra_event_id"
        const val EXTRA_DEVICE_NAME = "extra_device_name"
        const val EXTRA_DEVICE_ID = "extra_device_id"
        const val EXTRA_LOCATION = "extra_location"
        const val EXTRA_TRIGGER = "extra_trigger"
        const val EXTRA_TIMESTAMP = "extra_timestamp"
        const val EXTRA_IS_TEST = "extra_is_test"

        fun createIntent(
            context: Context,
            eventId: String,
            deviceName: String,
            deviceId: String,
            location: String,
            trigger: String,
            timestamp: Long,
            isTest: Boolean
        ): Intent {
            return Intent(context, EmergencyAlertActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP
                putExtra(EXTRA_EVENT_ID, eventId)
                putExtra(EXTRA_DEVICE_NAME, deviceName)
                putExtra(EXTRA_DEVICE_ID, deviceId)
                putExtra(EXTRA_LOCATION, location)
                putExtra(EXTRA_TRIGGER, trigger)
                putExtra(EXTRA_TIMESTAMP, timestamp)
                putExtra(EXTRA_IS_TEST, isTest)
            }
        }
    }

    private var eventId: String = ""
    private var deviceId: String = "WSG-01"
    private var isTest: Boolean = false
    private lateinit var ackStatusText: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setupLockScreenBehavior()
        renderIntent(intent)
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        if (intent != null) {
            setIntent(intent)
            renderIntent(intent)
        }
    }

    private fun renderIntent(sourceIntent: Intent) {
        val newEventId = sourceIntent.getStringExtra(EXTRA_EVENT_ID) ?: "EVT-${System.currentTimeMillis()}"
        eventId = newEventId
        val deviceName = sourceIntent.getStringExtra(EXTRA_DEVICE_NAME) ?: "WSG-01 Device"
        deviceId = sourceIntent.getStringExtra(EXTRA_DEVICE_ID) ?: "WSG-01"
        val rawLocation = sourceIntent.getStringExtra(EXTRA_LOCATION) ?: "Washroom"
        val trigger = sourceIntent.getStringExtra(EXTRA_TRIGGER) ?: "Fall or Immobility Emergency"
        val timestamp = sourceIntent.getLongExtra(EXTRA_TIMESTAMP, System.currentTimeMillis())
        isTest = sourceIntent.getBooleanExtra(EXTRA_IS_TEST, false)

        val prefs = WSGNativeConfigStore.getAlertPreferences(this)
        val keyguardManager = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
        val isDeviceLocked = keyguardManager?.isKeyguardLocked ?: false
        val displayLocation = if (isDeviceLocked && prefs.lockScreenHideLocation) {
            "Protected Room (Unlock for details)"
        } else {
            rawLocation
        }

        WSGAlarmPlayer.playEmergencyAlarm(this, eventId)
        setContentView(buildContentView(deviceName, deviceId, displayLocation, trigger, timestamp, isTest))
    }

    private fun setupLockScreenBehavior() {
        val prefs = WSGNativeConfigStore.getAlertPreferences(this)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(prefs.wakeScreenEnabled)
        } else {
            @Suppress("DEPRECATION")
            var flags = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
            if (prefs.wakeScreenEnabled) {
                @Suppress("DEPRECATION")
                flags = flags or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            }
            window.addFlags(flags)
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    private fun buildContentView(
        deviceName: String,
        deviceId: String,
        location: String,
        trigger: String,
        timestamp: Long,
        isTest: Boolean
    ): View {
        val root = ScrollView(this).apply {
            layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            setBackgroundColor(Color.parseColor("#0F172A"))
            isFillViewport = true
        }

        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(48, 64, 48, 64)
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        }

        if (isTest) {
            val testBadge = TextView(this).apply {
                text = "TEST EMERGENCY DRILL"
                contentDescription = "Test emergency alert banner"
                textSize = 14f
                setTextColor(Color.parseColor("#F59E0B"))
                typeface = Typeface.DEFAULT_BOLD
                gravity = Gravity.CENTER
                setPadding(32, 12, 32, 12)
                background = GradientDrawable().apply {
                    setColor(Color.parseColor("#2D2415"))
                    setStroke(2, Color.parseColor("#F59E0B"))
                    cornerRadius = 16f
                }
                layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = 24
                }
            }
            container.addView(testBadge)
        }

        val header = TextView(this).apply {
            text = if (isTest) "TEST EMERGENCY" else "CRITICAL EMERGENCY"
            textSize = 28f
            setTextColor(Color.parseColor(if (isTest) "#F59E0B" else "#EF4444"))
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            contentDescription = if (isTest) "Test Emergency Heading" else "Critical Emergency Heading"
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = 12
            }
        }
        container.addView(header)

        val subHeader = TextView(this).apply {
            text = "Washroom Safety Guardian requires immediate verification."
            textSize = 15f
            setTextColor(Color.parseColor("#CBD5E1"))
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = 32
            }
        }
        container.addView(subHeader)

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(36, 32, 36, 32)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1E293B"))
                setStroke(2, Color.parseColor(if (isTest) "#B45309" else "#DC2626"))
                cornerRadius = 24f
            }
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = 28
            }
        }

        card.addView(createRow("Device:", "$deviceName ($deviceId)"))
        card.addView(createRow("Location:", location))
        card.addView(createRow("Trigger:", trigger))
        val sdf = SimpleDateFormat("HH:mm:ss, dd MMM yyyy", Locale.getDefault())
        card.addView(createRow("Event Time:", sdf.format(Date(timestamp))))
        card.addView(createRow("Event ID:", eventId))
        container.addView(card)

        ackStatusText = TextView(this).apply {
            text = "Acknowledging notifies authorized family phones you are responding. The physical bathroom siren remains active until resolved."
            textSize = 13f
            setTextColor(Color.parseColor("#94A3B8"))
            gravity = Gravity.CENTER
            setPadding(12, 0, 12, 24)
        }
        container.addView(ackStatusText)

        // Button 1: Synchronized Acknowledge (authenticated RPC + offline queue)
        val btnAcknowledge = Button(this).apply {
            text = "ACKNOWLEDGE EMERGENCY (RESPONDING)"
            contentDescription = "Acknowledge emergency and synchronize response"
            textSize = 15f
            setTextColor(Color.WHITE)
            typeface = Typeface.DEFAULT_BOLD
            minHeight = 144
            setPadding(28, 28, 28, 28)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#16A34A"))
                cornerRadius = 20f
            }
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = 18
            }
            setOnClickListener { btn ->
                WSGAlarmPlayer.stopForAcknowledgeOrResolution(this@EmergencyAlertActivity, eventId, markClosed = false)
                cancelEventNotification()
                btn.isEnabled = false
                (btn as Button).text = "SYNCHRONIZING ACKNOWLEDGEMENT..."
                WSGNativeAckSync.submitOrQueueAsync(this@EmergencyAlertActivity, eventId, deviceId, "responding") { result ->
                    runOnUiThread {
                        when (result.syncStatus) {
                            "SYNCED" -> {
                                btn.text = "ACKNOWLEDGED & SYNCED"
                                ackStatusText.text = "Server synchronized. Family members notified that you are responding."
                                ackStatusText.setTextColor(Color.parseColor("#4ADE80"))
                            }
                            "PENDING_SYNC" -> {
                                btn.text = "QUEUED OFFLINE (PENDING SYNC)"
                                ackStatusText.text = "Offline: acknowledgement queued securely and will retry automatically when online."
                                ackStatusText.setTextColor(Color.parseColor("#FBBF24"))
                            }
                            "AUTH_EXPIRED" -> {
                                btn.text = "SIGN IN REQUIRED TO SYNC"
                                ackStatusText.text = result.message
                                ackStatusText.setTextColor(Color.parseColor("#F87171"))
                            }
                            else -> {
                                btn.text = "ACKNOWLEDGEMENT DENIED"
                                ackStatusText.text = result.message
                                ackStatusText.setTextColor(Color.parseColor("#F87171"))
                            }
                        }
                    }
                }
            }
        }
        container.addView(btnAcknowledge)

        // Button 2: Silence Mobile Alarm Only
        val btnSilence = Button(this).apply {
            text = "SILENCE PHONE ALARM ONLY"
            contentDescription = "Silence local phone alarm without acknowledging incident"
            textSize = 14f
            setTextColor(Color.WHITE)
            typeface = Typeface.DEFAULT_BOLD
            minHeight = 132
            setPadding(24, 24, 24, 24)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#475569"))
                cornerRadius = 20f
            }
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = 18
            }
            setOnClickListener {
                WSGAlarmPlayer.stopForAcknowledgeOrResolution(this@EmergencyAlertActivity, eventId, markClosed = false)
                this.text = "PHONE ALARM SILENCED (NOT ACKNOWLEDGED)"
                this.isEnabled = false
            }
        }
        container.addView(btnSilence)

        // Button 3: View Emergency Details (opens main app, honoring lock screen authentication)
        val btnViewDetails = Button(this).apply {
            text = "VIEW EMERGENCY DETAILS"
            contentDescription = "Open emergency details screen in app"
            textSize = 15f
            setTextColor(Color.WHITE)
            typeface = Typeface.DEFAULT_BOLD
            minHeight = 144
            setPadding(28, 28, 28, 28)
            background = GradientDrawable().apply {
                setColor(Color.parseColor(if (isTest) "#D97706" else "#DC2626"))
                cornerRadius = 20f
            }
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
            setOnClickListener {
                WSGAlarmPlayer.stopAlarm(this@EmergencyAlertActivity)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    val kgm = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
                    if (kgm != null && kgm.isKeyguardLocked) {
                        kgm.requestDismissKeyguard(this@EmergencyAlertActivity, object : KeyguardManager.KeyguardDismissCallback() {
                            override fun onDismissSucceeded() {
                                openMainActivity(eventId)
                                finish()
                            }
                            override fun onDismissCancelled() {
                                // Respect user cancellation on secure lock screen
                            }
                        })
                        return@setOnClickListener
                    }
                }
                openMainActivity(eventId)
                finish()
            }
        }
        container.addView(btnViewDetails)

        root.addView(container)
        return root
    }

    private fun cancelEventNotification() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        nm?.cancel(WSGConnectedDeviceService.notificationIdForEvent(eventId))
    }

    private fun createRow(label: String, value: String): View {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = 14
            }
        }
        val tvLabel = TextView(this).apply {
            text = label
            textSize = 14f
            setTextColor(Color.parseColor("#94A3B8"))
            typeface = Typeface.DEFAULT_BOLD
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 0.34f)
        }
        val tvValue = TextView(this).apply {
            text = value
            textSize = 15f
            setTextColor(Color.WHITE)
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 0.66f)
        }
        row.addView(tvLabel)
        row.addView(tvValue)
        return row
    }

    private fun openMainActivity(targetEventId: String?) {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra("route", "Emergency")
            putExtra("eventId", targetEventId)
            putExtra("deviceId", deviceId)
        }
        if (launchIntent != null) {
            startActivity(launchIntent)
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        WSGAlarmPlayer.stopAlarm(this)
    }
}
