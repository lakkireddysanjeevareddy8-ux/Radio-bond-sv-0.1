package com.sanjuamazing.app

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * WSGNativeConfigStore
 *
 * Persistent native-layer configuration, deduplication state, offline acknowledgement
 * queue, and service telemetry store backed by Android SharedPreferences + Android Keystore.
 *
 * Security invariants:
 * - Encrypts cached user access JWT at rest via Android Keystore AES-256-GCM (zero plaintext JWTs on disk on API 23+).
 * - NEVER stores Supabase service_role keys or Firebase server credentials.
 * - Offline acknowledgement records are bound to the owning userId to prevent cross-account replay.
 */
object WSGNativeConfigStore {
    private const val PREFS_NAME = "wsg_native_monitoring_prefs"
    private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
    private const val KEY_ALIAS = "wsg_native_session_key_v1"
    private const val AES_GCM_TRANSFORMATION = "AES/GCM/NoPadding"
    private const val KEY_USER_ACCESS_TOKEN_ENC = "user_access_token_enc"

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
    private const val KEY_PENDING_EMERGENCIES = "pending_emergencies_json"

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

    data class PendingEmergencyEntry(
        val eventId: String,
        val deviceId: String,
        val deviceName: String,
        val location: String,
        val trigger: String,
        val isTest: Boolean,
        val userId: String,
        val detectedAtMs: Long,
        val queuedAtMs: Long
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
        val cleanToken = userAccessToken?.trim()?.takeIf { it.isNotEmpty() }
        val ed = prefs(context).edit()
            .putString(KEY_SUPABASE_URL, supabaseUrl?.trim()?.trimEnd('/'))
            .putString(KEY_SUPABASE_ANON_KEY, supabaseAnonKey?.trim())
            .remove(KEY_USER_ACCESS_TOKEN) // Purge any legacy unencrypted slot cleanly
            .putString(KEY_USER_ID, userId?.trim())
            .putString(KEY_USER_EMAIL, userEmail?.trim())
            .putLong(KEY_TOKEN_EXPIRES_AT, tokenExpiresAtSec)

        if (cleanToken != null) {
            val encrypted = encryptTokenWithKeystore(cleanToken)
            if (encrypted != null) {
                ed.putString(KEY_USER_ACCESS_TOKEN_ENC, encrypted)
            } else {
                ed.remove(KEY_USER_ACCESS_TOKEN_ENC)
            }
        } else {
            ed.remove(KEY_USER_ACCESS_TOKEN_ENC)
        }
        ed.apply()
    }

    fun getAuthConfig(context: Context): AuthConfig {
        val p = prefs(context)
        val encToken = p.getString(KEY_USER_ACCESS_TOKEN_ENC, null)
        val decryptedToken = encToken?.let { decryptTokenWithKeystore(it) }
        return AuthConfig(
            supabaseUrl = p.getString(KEY_SUPABASE_URL, null),
            supabaseAnonKey = p.getString(KEY_SUPABASE_ANON_KEY, null),
            userAccessToken = decryptedToken,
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
            .remove(KEY_USER_ACCESS_TOKEN_ENC)
            .remove(KEY_USER_ID)
            .remove(KEY_USER_EMAIL)
            .remove(KEY_TOKEN_EXPIRES_AT)
            .remove(KEY_PENDING_ACKS)
            .remove(KEY_PENDING_EMERGENCIES)
            .remove(KEY_PROCESSED_EVENTS)
            .apply()
    }

    private fun getOrCreateKeystoreKey(): SecretKey? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return null
        return try {
            val ks = KeyStore.getInstance(KEYSTORE_PROVIDER)
            ks.load(null)
            (ks.getKey(KEY_ALIAS, null) as? SecretKey) ?: run {
                val keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
                val spec = KeyGenParameterSpec.Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build()
                keyGen.init(spec)
                keyGen.generateKey()
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun encryptTokenWithKeystore(plaintext: String): String? {
        return try {
            val secretKey = getOrCreateKeystoreKey() ?: return null
            val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, secretKey)
            val iv = cipher.iv
            val ciphertext = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
            val ivB64 = Base64.encodeToString(iv, Base64.NO_WRAP)
            val ctB64 = Base64.encodeToString(ciphertext, Base64.NO_WRAP)
            "ksgcm:$ivB64:$ctB64"
        } catch (_: Exception) {
            null
        }
    }

    private fun decryptTokenWithKeystore(encoded: String): String? {
        return try {
            if (!encoded.startsWith("ksgcm:")) return null
            val parts = encoded.split(":")
            if (parts.size != 3) return null
            val iv = Base64.decode(parts[1], Base64.NO_WRAP)
            val ct = Base64.decode(parts[2], Base64.NO_WRAP)
            val ks = KeyStore.getInstance(KEYSTORE_PROVIDER)
            ks.load(null)
            val secretKey = ks.getKey(KEY_ALIAS, null) as? SecretKey ?: return null
            val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, secretKey, GCMParameterSpec(128, iv))
            String(cipher.doFinal(ct), Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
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

    @Synchronized
    fun enqueuePendingEmergency(context: Context, entry: PendingEmergencyEntry) {
        if (entry.eventId.isBlank() || entry.userId.isBlank()) return
        val list = getPendingEmergencies(context).filterNot {
            it.eventId == entry.eventId && it.userId == entry.userId
        }.toMutableList()
        list.add(entry)
        savePendingEmergencies(context, list)
    }

    @Synchronized
    fun getPendingEmergencies(context: Context): List<PendingEmergencyEntry> {
        val raw = prefs(context).getString(KEY_PENDING_EMERGENCIES, null) ?: return emptyList()
        return try {
            val arr = JSONArray(raw)
            val result = mutableListOf<PendingEmergencyEntry>()
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                result.add(
                    PendingEmergencyEntry(
                        eventId = obj.optString("eventId"),
                        deviceId = obj.optString("deviceId"),
                        deviceName = obj.optString("deviceName", "Washroom Safety Guardian"),
                        location = obj.optString("location", "Washroom"),
                        trigger = obj.optString("trigger", "BLE_FALL_EMERGENCY"),
                        isTest = obj.optBoolean("isTest", false),
                        userId = obj.optString("userId"),
                        detectedAtMs = obj.optLong("detectedAtMs", System.currentTimeMillis()),
                        queuedAtMs = obj.optLong("queuedAtMs", System.currentTimeMillis())
                    )
                )
            }
            result
        } catch (_: Exception) {
            emptyList()
        }
    }

    @Synchronized
    fun removePendingEmergency(context: Context, eventId: String) {
        if (eventId.isBlank()) return
        val remaining = getPendingEmergencies(context).filterNot { it.eventId == eventId }
        savePendingEmergencies(context, remaining)
    }

    @Synchronized
    private fun savePendingEmergencies(context: Context, entries: List<PendingEmergencyEntry>) {
        val arr = JSONArray()
        for (e in entries.takeLast(75)) {
            val obj = JSONObject()
            obj.put("eventId", e.eventId)
            obj.put("deviceId", e.deviceId)
            obj.put("deviceName", e.deviceName)
            obj.put("location", e.location)
            obj.put("trigger", e.trigger)
            obj.put("isTest", e.isTest)
            obj.put("userId", e.userId)
            obj.put("detectedAtMs", e.detectedAtMs)
            obj.put("queuedAtMs", e.queuedAtMs)
            arr.put(obj)
        }
        prefs(context).edit().putString(KEY_PENDING_EMERGENCIES, arr.toString()).apply()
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
