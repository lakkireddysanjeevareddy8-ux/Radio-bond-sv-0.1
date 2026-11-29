package com.sanjuamazing.app

import android.app.Activity
import android.app.KeyguardManager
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
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * EmergencyAlertActivity
 *
 * Dedicated Full-Screen Emergency Warning Activity:
 * - Appears over the lock-screen (setShowWhenLocked=true, setTurnScreenOn=true).
 * - Wakes the display and keeps screen on while active.
 * - Runs completely independently of the React Native JavaScript thread / bundle loading.
 * - Displays device name, ID, bathroom location, trigger, timestamp, and clear TEST EMERGENCY label.
 * - Provides immediate actions:
 *     1. [ ACKNOWLEDGE EMERGENCY / SILENCE ALARM ]: Silences mobile siren & vibration without cancelling
 *        the physical device alarm or marking the victim as safe.
 *     2. [ VIEW EMERGENCY DETAILS ]: Opens the main application UI so caregiver can view radar & dispatch help.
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

    private var eventId: String? = null
    private var isTest: Boolean = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Configure lock-screen and screen wake behavior
        setupLockScreenFlags()

        // Extract extras
        eventId = intent.getStringExtra(EXTRA_EVENT_ID) ?: "EVT-${System.currentTimeMillis()}"
        val deviceName = intent.getStringExtra(EXTRA_DEVICE_NAME) ?: "WSG-01 Device"
        val deviceId = intent.getStringExtra(EXTRA_DEVICE_ID) ?: "WSG-01"
        val location = intent.getStringExtra(EXTRA_LOCATION) ?: "Washroom / Restroom"
        val trigger = intent.getStringExtra(EXTRA_TRIGGER) ?: "Fall or Emergency Trigger Detected"
        val timestamp = intent.getLongExtra(EXTRA_TIMESTAMP, System.currentTimeMillis())
        isTest = intent.getBooleanExtra(EXTRA_IS_TEST, false)

        // Start hardware-level alarm siren & vibration (USAGE_ALARM)
        WSGAlarmPlayer.playEmergencyAlarm(this, eventId)

        // Build Native UI programmatically (zero XML dependency to ensure 100% crash-proof launch)
        setContentView(buildContentView(deviceName, deviceId, location, trigger, timestamp, isTest))
    }

    private fun setupLockScreenFlags() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
            val keyguardManager = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
            keyguardManager?.requestDismissKeyguard(this, null)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD or
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            )
        }

        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        setIntent(intent)
        // If a new emergency event arrives while open, restart siren with new event
        val newEventId = intent?.getStringExtra(EXTRA_EVENT_ID)
        if (newEventId != null && newEventId != eventId) {
            eventId = newEventId
            WSGAlarmPlayer.playEmergencyAlarm(this, eventId)
        }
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
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.parseColor("#0F172A")) // Dark Navy
            isFillViewport = true
        }

        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(48, 72, 48, 72)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
        }

        // Test Banner if applicable
        if (isTest) {
            val testBadge = TextView(this).apply {
                text = "⚠️ TEST EMERGENCY DRILL ⚠️"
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
                val lp = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                )
                lp.bottomMargin = 32
                layoutParams = lp
            }
            container.addView(testBadge)
        }

        // Prominent pulsating emergency symbol
        val icon = TextView(this).apply {
            text = "🚨"
            textSize = 56f
            gravity = Gravity.CENTER
            val lp = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
            lp.bottomMargin = 24
            layoutParams = lp
        }
        container.addView(icon)

        // Large Header
        val header = TextView(this).apply {
            text = if (isTest) "TEST EMERGENCY" else "CRITICAL EMERGENCY"
            textSize = 28f
            setTextColor(Color.parseColor(if (isTest) "#F59E0B" else "#EF4444"))
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            val lp = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
            lp.bottomMargin = 16
            layoutParams = lp
        }
        container.addView(header)

        val subHeader = TextView(this).apply {
            text = "Washroom Safety Guardian detected an urgent incident."
            textSize = 16f
            setTextColor(Color.parseColor("#94A3B8"))
            gravity = Gravity.CENTER
            val lp = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
            lp.bottomMargin = 48
            layoutParams = lp
        }
        container.addView(subHeader)

        // Incident Detail Card
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(40, 36, 40, 36)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1E293B"))
                setStroke(2, Color.parseColor(if (isTest) "#B45309" else "#DC2626"))
                cornerRadius = 24f
            }
            val lp = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
            lp.bottomMargin = 48
            layoutParams = lp
        }

        card.addView(createRow("Location:", location))
        card.addView(createRow("Trigger:", trigger))
        card.addView(createRow("Device:", "$deviceName ($deviceId)"))

        val sdf = SimpleDateFormat("HH:mm:ss, dd MMM yyyy", Locale.getDefault())
        val timeString = sdf.format(Date(timestamp))
        card.addView(createRow("Reported At:", timeString))
        container.addView(card)

        // Caution Note
        val caution = TextView(this).apply {
            text = "Acknowledging silences this phone's alarm only. It does NOT cancel the bathroom unit's siren or indicate the person is safe."
            textSize = 12f
            setTextColor(Color.parseColor("#94A3B8"))
            gravity = Gravity.CENTER
            setPadding(16, 0, 16, 32)
        }
        container.addView(caution)

        // Button 1: Silence Alarm / Acknowledge Mobile
        val btnAcknowledge = Button(this).apply {
            text = "🔕 SILENCE ALARM / ACKNOWLEDGE"
            textSize = 16f
            setTextColor(Color.WHITE)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(32, 28, 32, 28)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#475569"))
                cornerRadius = 20f
            }
            val lp = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
            lp.bottomMargin = 24
            layoutParams = lp
            setOnClickListener {
                WSGAlarmPlayer.stopAlarm(this@EmergencyAlertActivity)
                this.text = "✓ ALARM SILENCED"
                this.isEnabled = false
                this.background = GradientDrawable().apply {
                    setColor(Color.parseColor("#1E293B"))
                    cornerRadius = 20f
                }
            }
        }
        container.addView(btnAcknowledge)

        // Button 2: View Emergency Details & Open App
        val btnViewDetails = Button(this).apply {
            text = "👁️ VIEW EMERGENCY DETAILS"
            textSize = 16f
            setTextColor(Color.WHITE)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(32, 28, 32, 28)
            background = GradientDrawable().apply {
                setColor(Color.parseColor(if (isTest) "#D97706" else "#DC2626"))
                cornerRadius = 20f
            }
            val lp = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
            layoutParams = lp
            setOnClickListener {
                WSGAlarmPlayer.stopAlarm(this@EmergencyAlertActivity)
                openMainActivity(eventId)
                finish()
            }
        }
        container.addView(btnViewDetails)

        root.addView(container)
        return root
    }

    private fun createRow(label: String, value: String): View {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            val lp = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
            lp.bottomMargin = 16
            layoutParams = lp
        }

        val tvLabel = TextView(this).apply {
            text = label
            textSize = 14f
            setTextColor(Color.parseColor("#94A3B8"))
            typeface = Typeface.DEFAULT_BOLD
            val lp = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 0.35f)
            layoutParams = lp
        }
        row.addView(tvLabel)

        val tvValue = TextView(this).apply {
            text = value
            textSize = 15f
            setTextColor(Color.WHITE)
            val lp = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 0.65f)
            layoutParams = lp
        }
        row.addView(tvValue)

        return row
    }

    private fun openMainActivity(eventId: String?) {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra("route", "Emergency")
            putExtra("eventId", eventId)
        }
        if (launchIntent != null) {
            startActivity(launchIntent)
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        // Ensure alarm sound is silenced when activity closes
        WSGAlarmPlayer.stopAlarm(this)
    }
}
