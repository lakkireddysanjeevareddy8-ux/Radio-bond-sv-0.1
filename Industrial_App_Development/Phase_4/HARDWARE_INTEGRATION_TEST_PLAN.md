# WSG-01 Phase 4 — Hardware-in-the-Loop & Two-Phone Test Plan

**Status:** **PENDING** (No firmware flashing or physical two-phone run was executed in Phase 4.)

---

## 1. Test Topology
- **ESP32-WROOM WSG-01 Unit:** Paired via BLE & provisioned on Wi-Fi pointing to staging/isolated `device-emergency-ingress`.
- **Phone A (Owner):** Authenticated as device owner; tested online, minimized, backgrounded, screen locked, and airplane-mode/closed-app.
- **Phone B (Caregiver):** Authenticated as active `responder` caregiver on separate cellular network; **no Bluetooth pairing**.

---

## 2. Verification Matrix (All Pending Hardware Execution)

| # | Scenario | Expected Verification Criterion | Status |
|---|---|---|---|
| 1 | Trigger real fall/immobility emergency on ESP32 | Event persists in `emergency_events` (`lifecycle_state = AWAITING_ACKNOWLEDGEMENT`), Phone A & B receive high-priority alert | Pending |
| 2 | Close Phone A app completely & disconnect Phone A internet BEFORE triggering ESP32 emergency | ESP32 cloud ingress persists event and **server-side `process-emergency-escalation` escalates to Phone B** at configured deadline without Phone A JS running | Pending |
| 3 | Trigger emergency with Phone B screen locked & app minimized | Notification wakes/alerts on `emergency_alerts_v2` channel; screen shows detected time, lifecycle state, delivery status | Pending |
| 4 | Caregiver taps **I'm Responding (Acknowledge)** on Phone B | `acknowledge_emergency_synchronized` sets `RESPONDING`, halts server escalation, shows responder on Phone A, **physical ESP32 alarm remains active** | Pending |
| 5 | Temporary ESP32 Wi-Fi outage during alarm, then reconnect | Hardware retry succeeds safely; idempotency prevents duplicate alarm records on retry | Pending |
| 6 | Disable BLE on Phone A while Wi-Fi cloud is active | Cloud notification & telemetry remain operational independently | Pending |
| 7 | Revoke Caregiver B mid-incident before escalation step fires | Next worker claim cancels pending escalation job for Caregiver B; Phone B stops receiving follow-up pushes | Pending |
