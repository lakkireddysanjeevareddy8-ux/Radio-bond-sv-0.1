# WSG-01 Mobile Performance Optimization Report

---

## 1. Key Performance & Responsiveness Improvements

| Optimization Area | Implementation | Safety Preservation |
| :--- | :--- | :--- |
| **Virtualizing Long Event History** (`EventsScreen.tsx`) | Replaced full-array `ScrollView.map()` with virtualized `FlatList` (`initialNumToRender={10}`, `maxToRenderPerBatch={10}`, `windowSize={7}`, `removeClippedSubviews` on Android) + incremental `PAGE_SIZE = 15` pagination & memoized `useMemo` filters | Unsynced local offline events render immediately at the top without blocking UI |
| **Reduced Background Polling Pressure** | Dashboard readiness checks run cleanly on `AppState` resume + 30s cadence (`DashboardScreen.tsx`); `DeviceCommunicationService` yields snapshot reads when emergency sync priority is active; Supabase `record_device_health_history` throttles duplicate writes (`5s` window + 200-row cap) | Zero throttling or delay applied to emergency alert reception or `acknowledge_emergency_synchronized` |
| **Motion & GPU Savings** (`EmergencyScreen.tsx`) | Skips repeating native pulse `Animated.loop` when OS or user Reduced Motion is active | Preserves static high-contrast visual layout & instant response controls |
| **Single Shared BLE Architecture** (`ConnectionManager.ts`) | Eliminates duplicate scans and reconnect storms via single-writer state machine and 20% jittered backoff | Handover between JS BLE and `WSGConnectedDeviceService` prevents competing GATT handles |
