package com.sanjuamazing.app

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.Executors

/**
 * WSGNativeAckSync
 *
 * Submits user-authenticated acknowledgements from EmergencyAlertActivity or
 * notification action buttons directly to the Phase 4 synchronized backend RPC
 * (`acknowledge_emergency_synchronized`) using ONLY the user's Supabase JWT + anon key.
 *
 * Security & Reliability Guarantees:
 * - Never embeds or transmits any Supabase service_role credential.
 * - Rejects expired / unauthenticated sessions (401 -> AUTH_EXPIRED).
 * - Stops retrying when backend denies caregiver authorization (403 / SQLSTATE 42501 -> UNAUTHORIZED_FORBIDDEN).
 * - Persists network-failed submissions in WSGNativeConfigStore as PENDING_SYNC for bounded retry.
 */
object WSGNativeAckSync {
    private const val TAG = "WSGNativeAckSync"
    private val executor = Executors.newSingleThreadExecutor()
    private val uuidRegex = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")

    data class AckResult(
        val syncStatus: String, // SYNCED | PENDING_SYNC | AUTH_EXPIRED | UNAUTHORIZED_FORBIDDEN
        val message: String
    )

    fun submitOrQueueAsync(
        context: Context,
        eventId: String,
        deviceId: String,
        action: String = "responding",
        onComplete: ((AckResult) -> Unit)? = null
    ) {
        val appContext = context.applicationContext
        executor.execute {
            val result = try {
                submitOrQueueBlocking(appContext, eventId, deviceId, action)
            } catch (e: Exception) {
                Log.e(TAG, "Unexpected async ack error: ${e.message}", e)
                AckResult("PENDING_SYNC", "Queued locally after unexpected sync error")
            }
            onComplete?.invoke(result)
        }
    }

    fun submitOrQueueBlocking(
        context: Context,
        eventId: String,
        deviceId: String,
        action: String = "responding"
    ): AckResult {
        val auth = WSGNativeConfigStore.getAuthConfig(context)
        val userId = auth.userId
        val token = auth.userAccessToken
        val supabaseUrl = auth.supabaseUrl
        val anonKey = auth.supabaseAnonKey
        val actorName = auth.userEmail?.substringBefore('@')?.takeIf { it.isNotBlank() } ?: "Responder"

        if (userId.isNullOrBlank() || token.isNullOrBlank() || supabaseUrl.isNullOrBlank() || anonKey.isNullOrBlank()) {
            val entry = WSGNativeConfigStore.PendingAckEntry(
                eventId = eventId,
                deviceId = deviceId,
                action = action,
                actorName = actorName,
                userId = userId ?: "unauthenticated",
                queuedAtMs = System.currentTimeMillis(),
                attempts = 1,
                syncStatus = "AUTH_EXPIRED",
                lastError = "No active authenticated session in native storage"
            )
            if (!userId.isNullOrBlank()) {
                WSGNativeConfigStore.enqueuePendingAck(context, entry)
            }
            return AckResult("AUTH_EXPIRED", "Sign in required to synchronize acknowledgement with backend.")
        }

        val nowSec = System.currentTimeMillis() / 1000L
        if (auth.tokenExpiresAtSec > 0L && nowSec >= auth.tokenExpiresAtSec) {
            WSGNativeConfigStore.enqueuePendingAck(
                context,
                WSGNativeConfigStore.PendingAckEntry(
                    eventId = eventId,
                    deviceId = deviceId,
                    action = action,
                    actorName = actorName,
                    userId = userId,
                    queuedAtMs = System.currentTimeMillis(),
                    attempts = 1,
                    syncStatus = "AUTH_EXPIRED",
                    lastError = "Session token expired"
                )
            )
            return AckResult("AUTH_EXPIRED", "Session expired. Open the app to refresh authentication and sync.")
        }

        val res = dispatchToBackend(supabaseUrl, anonKey, token, eventId, deviceId, action, actorName)
        when (res.syncStatus) {
            "SYNCED" -> {
                val remaining = WSGNativeConfigStore.getPendingAcks(context)
                    .filterNot { it.eventId == eventId && it.userId == userId }
                WSGNativeConfigStore.savePendingAcks(context, remaining)
                return res
            }
            "UNAUTHORIZED_FORBIDDEN" -> {
                // Revoked or unauthorized user MUST NOT stay queued for infinite retries
                val remaining = WSGNativeConfigStore.getPendingAcks(context)
                    .filterNot { it.eventId == eventId && it.userId == userId }
                WSGNativeConfigStore.savePendingAcks(context, remaining)
                return res
            }
            else -> {
                WSGNativeConfigStore.enqueuePendingAck(
                    context,
                    WSGNativeConfigStore.PendingAckEntry(
                        eventId = eventId,
                        deviceId = deviceId,
                        action = action,
                        actorName = actorName,
                        userId = userId,
                        queuedAtMs = System.currentTimeMillis(),
                        attempts = 1,
                        syncStatus = res.syncStatus,
                        lastError = res.message
                    )
                )
                return res
            }
        }
    }

    fun flushPendingAsync(context: Context, onFinished: ((Int, Int) -> Unit)? = null) {
        val appContext = context.applicationContext
        executor.execute {
            val (synced, remaining) = try {
                flushPendingBlocking(appContext)
            } catch (e: Exception) {
                Log.e(TAG, "Unexpected flushPending error: ${e.message}", e)
                0 to 0
            }
            onFinished?.invoke(synced, remaining)
        }
    }

    @Synchronized
    fun flushPendingBlocking(context: Context): Pair<Int, Int> {
        val auth = WSGNativeConfigStore.getAuthConfig(context)
        val userId = auth.userId ?: return 0 to WSGNativeConfigStore.getPendingAcks(context).size
        val token = auth.userAccessToken ?: return 0 to WSGNativeConfigStore.getPendingAcks(context).size
        val supabaseUrl = auth.supabaseUrl ?: return 0 to WSGNativeConfigStore.getPendingAcks(context).size
        val anonKey = auth.supabaseAnonKey ?: return 0 to WSGNativeConfigStore.getPendingAcks(context).size

        val existing = WSGNativeConfigStore.getPendingAcks(context)
        if (existing.isEmpty()) return 0 to 0

        var syncedCount = 0
        val nextList = mutableListOf<WSGNativeConfigStore.PendingAckEntry>()

        for (item in existing) {
            if (item.userId != userId) {
                // Never replay an old user's queued actions under a different user's JWT
                continue
            }
            if (item.syncStatus == "UNAUTHORIZED_FORBIDDEN" || item.syncStatus == "SYNCED") {
                continue
            }
            val res = dispatchToBackend(
                supabaseUrl,
                anonKey,
                token,
                item.eventId,
                item.deviceId,
                item.action,
                item.actorName
            )
            when (res.syncStatus) {
                "SYNCED" -> syncedCount += 1
                "UNAUTHORIZED_FORBIDDEN" -> Unit // purge permanently
                else -> nextList.add(
                    item.copy(
                        attempts = item.attempts + 1,
                        syncStatus = res.syncStatus,
                        lastError = res.message
                    )
                )
            }
        }

        WSGNativeConfigStore.savePendingAcks(context, nextList)
        return syncedCount to nextList.size
    }

    private fun dispatchToBackend(
        supabaseUrl: String,
        anonKey: String,
        accessToken: String,
        eventId: String,
        deviceId: String,
        action: String,
        actorName: String
    ): AckResult {
        return try {
            val targetUuid = if (uuidRegex.matches(eventId)) {
                eventId
            } else {
                resolveUuidFromExternalId(supabaseUrl, anonKey, accessToken, eventId, deviceId)
            }

            if (targetUuid.isNullOrBlank()) {
                return AckResult("PENDING_SYNC", "Emergency UUID not yet replicated to server; queued offline.")
            }

            val url = URL("$supabaseUrl/rest/v1/rpc/acknowledge_emergency_synchronized")
            val conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 6000
                readTimeout = 8000
                doOutput = true
                setRequestProperty("apikey", anonKey)
                setRequestProperty("Authorization", "Bearer $accessToken")
                setRequestProperty("Content-Type", "application/json")
            }

            val body = JSONObject().apply {
                put("p_event_id", targetUuid)
                put("p_action", if (action == "acknowledged") "acknowledged" else "responding")
                put("p_actor_name", actorName)
            }.toString()

            OutputStreamWriter(conn.outputStream).use { it.write(body) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val respText = stream?.let { BufferedReader(InputStreamReader(it)).readText() } ?: ""
            conn.disconnect()

            when {
                code in 200..299 -> AckResult("SYNCED", "Synchronized with emergency backend")
                code == 401 -> AckResult("AUTH_EXPIRED", "Authentication token expired ($code)")
                code == 403 || respText.contains("FORBIDDEN", true) || respText.contains("42501") ->
                    AckResult("UNAUTHORIZED_FORBIDDEN", "Not authorized to acknowledge this device event")
                else -> AckResult("PENDING_SYNC", "Server error HTTP $code")
            }
        } catch (e: Exception) {
            Log.w(TAG, "Native ack dispatch error (queued offline): ${e.message}")
            AckResult("PENDING_SYNC", e.message ?: "Offline network error")
        }
    }

    private fun resolveUuidFromExternalId(
        supabaseUrl: String,
        anonKey: String,
        accessToken: String,
        externalEventId: String,
        deviceId: String
    ): String? {
        return try {
            val encodedExt = URLEncoder.encode(externalEventId, "UTF-8")
            val encodedDev = URLEncoder.encode(deviceId, "UTF-8")
            val queryUrl = URL("$supabaseUrl/rest/v1/emergency_events?external_event_id=eq.$encodedExt&device_id=eq.$encodedDev&select=id&limit=1")
            val conn = (queryUrl.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 5000
                readTimeout = 5000
                setRequestProperty("apikey", anonKey)
                setRequestProperty("Authorization", "Bearer $accessToken")
            }
            val code = conn.responseCode
            if (code in 200..299) {
                val text = BufferedReader(InputStreamReader(conn.inputStream)).readText()
                conn.disconnect()
                val arr = JSONArray(text)
                if (arr.length() > 0) arr.optJSONObject(0)?.optString("id")?.takeIf { uuidRegex.matches(it) } else null
            } else {
                conn.disconnect()
                null
            }
        } catch (_: Exception) {
            null
        }
    }
}
