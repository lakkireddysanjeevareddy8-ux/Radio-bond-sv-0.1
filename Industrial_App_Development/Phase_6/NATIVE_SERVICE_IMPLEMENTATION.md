# WSG-01 Phase 6 — Native Service & Alarm Player Implementation

**Native Package:** `com.sanjuamazing.app` (`app/src/native-android/`)  
**Automated Manifest & Secret Checks:** Passing in [phase6AndroidBackgroundReliability.test.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/services/__tests__/phase6AndroidBackgroundReliability.test.ts)  
**Prebuild Verification:** Verified via `npx expo prebuild --platform android --clean --no-install` (`MainApplication.kt` + `AndroidManifest.xml` + `res/raw/wsg_siren.wav`)

---

## 1. Native Kotlin Modules Implemented (`9` Files)

1. **`WSGNativeConfigStore.kt`**:
   - Stores armed device config (`deviceId`, MAC `deviceAddress`, `deviceName`, `deviceLocation`, `isOwner`), active user JWT/email/expiry (no `service_role` secret ever), alert preferences, 30-min bounded `eventId` deduplication map + closed-event suppression set, offline `PendingAckEntry` queue scoped per `userId`, and recovery telemetry.
   - `clearSessionAndArmedState()` wipes tokens, armed flags, pending acks, and dedup markers on logout / account switch.
2. **`WSGConnectedDeviceService.kt`**:
   - `connectedDevice` Foreground Service (`android:stopWithTask="false"`, persistent channel `ble_background_monitoring`).
   - Synchronized native `BluetoothGatt` lifecycle (`connectLock`, monotonic `gattEpoch`) requesting MTU `247`, discovering `4fafc201-1fb5-459e-8fcc-c5c9c331914b`, sequentially subscribing CCCD `0x2902` on Event Log (`beb5483e-36e1-4688-b7f5-ea07361b26aa`) & Status (`beb5483e-36e1-4688-b7f5-ea07361b26a9`), framing fragmented JSON chunks cleanly via `ByteArrayOutputStream`, ignoring malformed/resolved payloads, and reconnecting via jittered exponential backoff (`min(60s, 2s * 2^attempt) + jitter`).
   - Deduplicates BLE & cloud arrivals with `WSGNativeConfigStore.isEventProcessedOrClosed()`, enforces Android 14+ `NotificationManager.canUseFullScreenIntent()`, assigns non-colliding `notificationIdForEvent(eventId)`, and emits `wsgNativeServiceStateChanged` / `wsgNativeEmergencyReceived` events to RN.
3. **`WSGAlarmPlayer.kt`**:
   - Thread-safe `@Synchronized` emergency audio & vibration engine deduplicated by `eventId`.
   - Requests transient alarm audio focus (`AudioAttributes.USAGE_ALARM` + `AudioFocusRequest` on API 26+) and abandons focus cleanly on `stopAlarm()`.
   - Honors `alarmAudioEnabled` & `vibrationEnabled` user settings, caps playback cleanly (`180_000ms` safety timeout), separates local silence from incident closure (`markClosed = false`), and reads `STREAM_ALARM` volume & OS DND state (`currentInterruptionFilter`, `isNotificationPolicyAccessGranted`) honestly without silently altering system volume or DND.
4. **`WSGBootReceiver.kt`**:
   - Handles `BOOT_COMPLETED`, `QUICKBOOT_POWERON`, `MY_PACKAGE_REPLACED`, and `BluetoothAdapter.ACTION_STATE_CHANGED` safely through `WSGConnectedDeviceService.recoverMonitoring()`, verifying active authentication, armed device state, and runtime `BLUETOOTH_CONNECT` permission before calling `startForegroundService`.
5. **`WSGNotificationActionReceiver.kt`**:
   - Handles notification action buttons (`ACTION_NOTIFICATION_ACKNOWLEDGE`, `ACTION_NOTIFICATION_SILENCE`) independently of RN UI, stopping local alarm playback and executing `WSGNativeAckSync.submitOrQueueAsync(...)` via `goAsync()`.
6. **`EmergencyAlertActivity.kt`**:
   - Dedicated lock-screen full-screen presentation activity honoring `lockScreenHideLocation`, accessibility labels, `onNewIntent` UI updates, and three distinct user actions (Synchronized Acknowledge, Local Silence Only, View Emergency Details).
7. **`WSGNativeAckSync.kt`**:
   - User-JWT REST client executing `acknowledge_emergency_synchronized` + offline queueing without embedded `service_role` keys.
8. **`WSGForegroundServiceModule.kt` & `WSGForegroundPackage.kt`**:
   - React Native bridge registering native lifecycle control, handover (`setJsBleActive`), `configureMonitoring`, `updateAlertPreferences`, `markEventProcessedNative`, `getPendingAcknowledgements`, `flushPendingAcknowledgements`, `getReadinessMetrics`, and OS channel/Battery/Full-Screen settings intents.
