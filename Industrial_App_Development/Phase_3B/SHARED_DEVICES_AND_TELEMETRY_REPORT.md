# WSG-01 Phase 3B — Shared Devices Dashboard & Telemetry Freshness Report

## 1. Root Cause Fixed in `useDeviceStore.ts`

Previously, both `loadOwnedDevices()` (line 109) and `loadSharedDevices()` (line 175) hardcoded `isOnline: true` and defaulted missing `last_seen` timestamps to `new Date().toLocaleTimeString()`. That could misrepresent powered-off or stale cloud devices as `ONLINE`, and `loadSharedDevices()` failed to prune revoked shared devices from local state.

---

## 2. Phase 3B Corrections Implemented

1. **Strict Freshness Window (`90_000 ms`):**
   - Both `loadOwnedDevices()` and `loadSharedDevices()` verify `last_seen` / `health_last_seen_at` against `Date.now() - parsedTs <= 90_000`.
   - Missing or older timestamps yield `isOnline: false` and `lastSeen: 'Never'` (when timestamp is absent).
2. **Revoked Shared Device Pruning:**
   - `loadSharedDevices()` preserves owned/local devices cleanly while replacing all stale `isShared: true` entries with the newly authorized list returned by `get_my_shared_devices()`.
3. **Clear `My Devices` vs `Shared Devices` Separation:**
   - **`DevicesScreen.tsx`:** Splits device selection cards into **My Devices** (`Owner` pill) and **Shared Devices — Family Safety** (`Caregiver • Responder` or `Caregiver • Viewer` pill), showing room, `Online` vs `Offline / Stale`, `Last` timestamp, `Battery %`, monitoring state, and `ACTIVE EMERGENCY` highlight badge.
   - **`DashboardScreen.tsx`:** Device switcher modal groups `My Devices` separately from `Shared Devices (Caregiver)` with role & battery indicators.
4. **Non-Destructive Switching:**
   - Selecting a shared device via `setActiveDeviceId(dev.deviceId)` updates only the viewed active device ID without modifying any owned device's `ownerUserId` or breaking existing BLE pairing.
   - Selecting a shared device does not require Bluetooth pairing; telemetry, health, and emergency alerts arrive over the authenticated Supabase cloud session.
