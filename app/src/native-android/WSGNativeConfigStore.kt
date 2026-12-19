package com.sanjuamazing.app

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject

/**
 * WSGNativeConfigStore
 *
 * Persistent native-layer configuration, deduplication state, offline acknowledgement
 * queue, and service telemetry store backed by Android SharedPreferences.
 *
 * Security invariants:
 * - NEVER stores Supabase service_role keys or Firebase server credentials.
 * - Stores user-scoped access tokens ONLY while authenticated; wiped completely on logout/account switch.
 * - Offline acknowledgement records are bound to the owning userId to prevent cross-account replay.
 */
object WSGNativeConfigStore {
    private const val PREFS_NAME = "wsg_native_monitoring_prefs"

    private const val KEY_ARMED_ENABLED = "armed_enabled"
    private const val KEY_ARMED_DEVICE_ID = "armed_device_id"
    private const val KEY_ARMED_DEVICE_ADDRESS = "armed_device_address"
    private const val KEY_ARMED_DEVICE_NAME = "armed_device_name"
    private const val KEY_ARMED_DEVICE_LOCATION = "armed_device_location"
    private const val KEY_IS_OWNER = "is_owner"
    private const val KEY_JS_BLE_ACTIVE = "js_ble_active"

    private const val KEY_SUPABASE_URL = "supabase_url"
    private const val KEY_SUPABASE_ANON_KEY = "supabase_anon_key"
    private const val KEY_USER_ACCESS_TOKEN = "user_access_token"
    private const val KEY_USER_ID = "user_id"
    private const val KEY_USER_EMAIL = "user_email"
    private const val KEY_TOKEN_EXPIRES_AT = "token_expires_at"

    private const val KEY_PREF_FULL_SCREEN = "pref_full_screen_enabled"
    private const val KEY_PREF_WAKE_SCREEN = "pref_wake_screen_enabled"
    private const val KEY_PREF_ALARM_AUDIO = "pref_alarm_audio_enabled"
    private const val KEY_PREF_VIBRATION = "pref_vibration_enabled"
    private const val KEY_PREF_HIDE_LOCATION_LOCKED = "pref_lock_screen_hide_location"

    private const val KEY_PROCESSED_EVENTS = "processed_events_json"
    private const val KEY_CLOSED_EVENTS = "closed_events_json"
    private const val KEY_PENDING_ACKS = "pending_acks_json"

    private const val KEY_LAST_RECOVERY_REASON = "last_recovery_reason"
    private const val KEY_LAST_RECOVERY_AT_MS = "last_recovery_at_ms"
    private const val KEY_NATIVE_BLE_STATE = "native_ble_state"
    private const val KEY_LAST_NATIVE_HEARTBEAT_MS = "last_native_heartbeat_ms"
    private const val KEY_LAST_NATIVE_ERROR = "last_native_error"

    private const val DEDUP_TTL_MS = 30L * 60L * 1000L
    private const val MAX_DEDUP_ENTRIES = 100

    private fun prefs(context: Context): SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    data class MonitoringConfig(
        val armedEnabled: Boolean,
        val deviceId: String?,
        val deviceAddress: String?,
        val deviceName: String,
        val deviceLocation: String,
        val isOwner: Boolean,
        val jsBleActive: Boolean
    )

    data class AlertPreferences(
        val fullScreenEnabled: Boolean,
        val wakeScreenEnabled: Boolean,
        val alarmAudioEnabled: Boolean,
        val vibrationEnabled: Boolean,
        val lockScreenHideLocation: Boolean
    )

    data class AuthConfig(
        val supabaseUrl: String?,
        val supabaseAnonKey: String?,
        val userAccessToken: String?,
        val userId: String?,
        val userEmail: String?,
        val tokenExpiresAtSec: Long
    )

    data class PendingAckEntry(
        val eventId: String,
        val deviceId: String,
        val action: String,
        val actorName: String,
        val userId: String,
        val queuedAtMs: Long,
        val attempts: Int,
        val syncStatus: String, // PENDING_SYNC | SYNCED | AUTH_EXPIRED | UNAUTHORIZED_FORBIDDEN
        val lastError: String? = null
    )

    fun saveMonitoringConfig(
        context: Context,
        armedEnabled: Boolean,
        deviceId: String?,
        deviceAddress: String?,
        deviceName: String?,
        deviceLocation: String?,
        isOwner: Boolean
    ) {
        prefs(context).edit()
            .putBoolean(KEY_ARMED_ENABLED, armedEnabled)
            .putString(KEY_ARMED_DEVICE_ID, deviceId?.trim()?.takeIf { it.isNotEmpty() })
            .putString(KEY_ARMED_DEVICE_ADDRESS, deviceAddress?.trim()?.takeIf { it.isNotEmpty() })
            .putString(KEY_ARMED_DEVICE_NAME, deviceName?.trim()?.takeIf { it.isNotEmpty() } ?: "Washroom Safety Guardian")
            .putString(KEY_ARMED_DEVICE_LOCATION, deviceLocation?.trim()?.takeIf { it.isNotEmpty() } ?: "Washroom")
            .putBoolean(KEY_IS_OWNER, isOwner)
            .apply()
    }

    fun getMonitoringConfig(context: Context): MonitoringConfig {
        val p = prefs(context)
        return MonitoringConfig(
            armedEnabled = p.getBoolean(KEY_ARMED_ENABLED, false),
            deviceId = p.getString(KEY_ARMED_DEVICE_ID, null),
            deviceAddress = p.getString(KEY_ARMED_DEVICE_ADDRESS, null),
            deviceName = p.getString(KEY_ARMED_DEVICE_NAME, "Washroom Safety Guardian") ?: "Washroom Safety Guardian",
            deviceLocation = p.getString(KEY_ARMED_DEVICE_LOCATION, "Washroom") ?: "Washroom",
            isOwner = p.getBoolean(KEY_IS_OWNER, true),
            jsBleActive = p.getBoolean(KEY_JS_BLE_ACTIVE, false)
        )
    }

    fun setJsBleActive(context: Context, active: Boolean) {
        prefs(context).edit().putBoolean(KEY_JS_BLE_ACTIVE, active).apply()
    }

    fun saveAuthSession(
        context: Context,
        supabaseUrl: String?,
        supabaseAnonKey: String?,
        userAccessToken: String?,
        userId: String?,
        userEmail: String?,
        tokenExpiresAtSec: Long
    ) {
        prefs(context).edit()
            .putString(KEY_SUPABASE_URL, supabaseUrl?.trim()?.trimEnd('/'))
            .putString(KEY_SUPABASE_ANON_KEY, supabaseAnonKey?.trim())
            .putString(KEY_USER_ACCESS_TOKEN, userAccessToken?.trim())
            .putString(KEY_USER_ID, userId?.trim())
            .putString(KEY_USER_EMAIL, userEmail?.trim())
            .putLong(KEY_TOKEN_EXPIRES_AT, tokenExpiresAtSec)
            .apply()
    }

    fun getAuthConfig(context: Context): AuthConfig {
        val p = prefs(context)
        return AuthConfig(
            supabaseUrl = p.getString(KEY_SUPABASE_URL, null),
            supabaseAnonKey = p.getString(KEY_SUPABASE_ANON_KEY, null),
            userAccessToken = p.getString(KEY_USER_ACCESS_TOKEN, null),
            userId = p.getString(KEY_USER_ID, null),
            userEmail = p.getString(KEY_USER_EMAIL, null),
            tokenExpiresAtSec = p.getLong(KEY_TOKEN_EXPIRES_AT, 0L)
        )
    }

    fun clearSessionAndArmedState(context: Context) {
        prefs(context).edit()
            .putBoolean(KEY_ARMED_ENABLED, false)
            .putBoolean(KEY_JS_BLE_ACTIVE, false)
            .remove(KEY_ARMED_DEVICE_ID)
            .remove(KEY_ARMED_DEVICE_ADDRESS)
            .remove(KEY_USER_ACCESS_TOKEN)
            .remove(KEY_USER_ID)
            .remove(KEY_USER_EMAIL)
            .remove(KEY_TOKEN_EXPIRES_AT)
            .remove(KEY_PENDING_ACKS)
            .remove(KEY_PROCESSED_EVENTS)
            .apply()
    }

    fun saveAlertPreferences(
        context: Context,
        fullScreenEnabled: Boolean,
        wakeScreenEnabled: Boolean,
        alarmAudioEnabled: Boolean,
        vibrationEnabled: Boolean,
        lockScreenHideLocation: Boolean
    ) {
        prefs(context).edit()
            .putBoolean(KEY_PREF_FULL_SCREEN, fullScreenEnabled)
            .putBoolean(KEY_PREF_WAKE_SCREEN, wakeScreenEnabled)
            .putBoolean(KEY_PREF_ALARM_AUDIO, alarmAudioEnabled)
            .putBoolean(KEY_PREF_VIBRATION, vibrationEnabled)
            .putBoolean(KEY_PREF_HIDE_LOCATION_LOCKED, lockScreenHideLocation)
            .apply()
    }

    fun getAlertPreferences(context: Context): AlertPreferences {
        val p = prefs(context)
        return AlertPreferences(
            fullScreenEnabled = p.getBoolean(KEY_PREF_FULL_SCREEN, true),
            wakeScreenEnabled = p.getBoolean(KEY_PREF_WAKE_SCREEN, true),
            alarmAudioEnabled = p.getBoolean(KEY_PREF_ALARM_AUDIO, true),
            vibrationEnabled = p.getBoolean(KEY_PREF_VIBRATION, true),
            lockScreenHideLocation = p.getBoolean(KEY_PREF_HIDE_LOCATION_LOCKED, false)
        )
    }

    @Synchronized
    fun isEventProcessedOrClosed(context: Context, eventId: String): Boolean {
        if (eventId.isBlank()) return false
        val now = System.currentTimeMillis()
        val p = prefs(context)
        val processed = parseTimestampMap(p.getString(KEY_PROCESSED_EVENTS, null), now)
        if (processed.containsKey(eventId)) return true
        val closed = parseTimestampMap(p.getString(KEY_CLOSED_EVENTS, null), now)
        return closed.containsKey(eventId)
    }

    @Synchronized
    fun markEventProcessed(context: Context, eventId: String): Boolean {
        if (eventId.isBlank()) return false
        val now = System.currentTimeMillis()
        val p = prefs(context)
        val map = parseTimestampMap(p.getString(KEY_PROCESSED_EVENTS, null), now)
        val closed = parseTimestampMap(p.getString(KEY_CLOSED_EVENTS, null), now)
        if (closed.containsKey(eventId)) return false
        val alreadyExists = map.containsKey(eventId)
        map[eventId] = now
        trimMap(map)
        p.edit().putString(KEY_PROCESSED_EVENTS, serializeTimestampMap(map)).apply()
        return !alreadyExists
    }

    @Synchronized
    fun markEventClosed(context: Context, eventId: String) {
        if (eventId.isBlank()) return
        val now = System.currentTimeMillis()
        val p = prefs(context)
        val map = parseTimestampMap(p.getString(KEY_CLOSED_EVENTS, null), now)
        map[eventId] = now
        trimMap(map)
        p.edit().putString(KEY_CLOSED_EVENTS, serializeTimestampMap(map)).apply()
    }

    @Synchronized
    fun enqueuePendingAck(context: Context, entry: PendingAckEntry) {
        val list = getPendingAcks(context).filterNot {
            it.eventId == entry.eventId && it.userId == entry.userId
        }.toMutableList()
        list.add(entry)
        savePendingAcks(context, list)
    }

    @Synchronized
    fun getPendingAcks(context: Context): List<PendingAckEntry> {
        val raw = prefs(context).getString(KEY_PENDING_ACKS, null) ?: return emptyList()
        return try {
            val arr = JSONArray(raw)
            val result = mutableListOf<PendingAckEntry>()
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                result.add(
                    PendingAckEntry(
                        eventId = obj.optString("eventId"),
                        deviceId = obj.optString("deviceId"),
                        action = obj.optString("action", "responding"),
                        actorName = obj.optString("actorName", "Family Responder"),
                        userId = obj.optString("userId"),
                        queuedAtMs = obj.optLong("queuedAtMs", System.currentTimeMillis()),
                        attempts = obj.optInt("attempts", 0),
                        syncStatus = obj.optString("syncStatus", "PENDING_SYNC"),
                        lastError = obj.optString("lastError").takeIf { it.isNotEmpty() }
                    )
                )
            }
            result
        } catch (_: Exception) {
            emptyList()
        }
    }

    @Synchronized
    fun savePendingAcks(context: Context, entries: List<PendingAckEntry>) {
        val arr = JSONArray()
        for (e in entries.takeLast(50)) {
            val obj = JSONObject()
            obj.put("eventId", e.eventId)
            obj.put("deviceId", e.deviceId)
            obj.put("action", e.action)
            obj.put("actorName", e.actorName)
            obj.put("userId", e.userId)
            obj.put("queuedAtMs", e.queuedAtMs)
            obj.put("attempts", e.attempts)
            obj.put("syncStatus", e.syncStatus)
            if (e.lastError != null) obj.put("lastError", e.lastError)
            arr.put(obj)
        }
        prefs(context).edit().putString(KEY_PENDING_ACKS, arr.toString()).apply()
    }

    fun recordRecoveryEvent(context: Context, reason: String) {
        prefs(context).edit()
            .putString(KEY_LAST_RECOVERY_REASON, reason)
            .putLong(KEY_LAST_RECOVERY_AT_MS, System.currentTimeMillis())
            .apply()
    }

    fun updateNativeBleTelemetry(context: Context, bleState: String, error: String? = null) {
        val ed = prefs(context).edit().putString(KEY_NATIVE_BLE_STATE, bleState)
        if (bleState == "CONNECTED") {
            ed.putLong(KEY_LAST_NATIVE_HEARTBEAT_MS, System.currentTimeMillis())
        }
        if (error != null) {
            ed.putString(KEY_LAST_NATIVE_ERROR, error.take(200))
        } else if (bleState == "CONNECTED") {
            ed.remove(KEY_LAST_NATIVE_ERROR)
        }
        ed.apply()
    }

    fun getTelemetrySnapshot(context: Context): Map<String, Any?> {
        val p = prefs(context)
        return mapOf(
            "lastRecoveryReason" to p.getString(KEY_LAST_RECOVERY_REASON, null),
            "lastRecoveryAtMs" to p.getLong(KEY_LAST_RECOVERY_AT_MS, 0L),
            "nativeBleState" to (p.getString(KEY_NATIVE_BLE_STATE, "IDLE") ?: "IDLE"),
            "lastNativeHeartbeatMs" to p.getLong(KEY_LAST_NATIVE_HEARTBEAT_MS, 0L),
            "lastNativeError" to p.getString(KEY_LAST_NATIVE_ERROR, null)
        )
    }

    private fun parseTimestampMap(raw: String?, nowMs: Long): LinkedHashMap<String, Long> {
        val map = LinkedHashMap<String, Long>()
        if (raw.isNullOrBlank()) return map
        try {
            val obj = JSONObject(raw)
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val ts = obj.optLong(k, 0L)
                if (nowMs - ts <= DEDUP_TTL_MS) {
                    map[k] = ts
                }
            }
        } catch (_: Exception) {
        }
        return map
    }

    private fun trimMap(map: LinkedHashMap<String, Long>) {
        while (map.size > MAX_DEDUP_ENTRIES) {
            val firstKey = map.keys.firstOrNull() ?: break
            map.remove(firstKey)
        }
    }

    private fun serializeTimestampMap(map: LinkedHashMap<String, Long>): String {
        val obj = JSONObject()
        for ((k, v) in map) {
            obj.put(k, v)
        }
        return obj.toString()
    }
}
