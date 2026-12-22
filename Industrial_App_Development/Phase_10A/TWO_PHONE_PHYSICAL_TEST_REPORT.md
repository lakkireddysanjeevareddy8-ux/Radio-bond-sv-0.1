# Phase 10A — Two-Phone Physical Qualification Test Report

> **Status:** **BLOCKED / NOT TESTED ON HARDWARE** — `adb devices -l` reported zero connected Android devices (`List of devices attached` empty), `google-services.json` is absent (remote FCM push blocked), and no external staging environment has been deployed.

## Two-Phone Qualification Procedure & Recorded Status

| # | Test Scenario | Setup | Status | Notes |
|---|---|---|---|---|
| 1 | Family invitation acceptance | Phone A (Owner) invites Phone B (Caregiver) | **NOT TESTED** | Pending staging/Firebase & 2 phones |
| 2 | Remote emergency notification outside BLE range | Phone B off-site (Wi-Fi/Cellular), Phone A / WSG-01 triggers emergency | **BLOCKED** | Requires `google-services.json` + FCM v1 |
| 3 | Notification delivery latency | Measure trigger -> Phone B push arrival | **NOT TESTED** | — |
| 4 | Locked-screen emergency alerts | Phone B locked/sleeping | **NOT TESTED** | — |
| 5 | Background & killed-app notification | App minimized / swiped from recents | **NOT TESTED** | — |
| 6 | Simultaneous notifications to multiple caregivers | Phone B + Phone C authorized | **NOT TESTED** | — |
| 7 | Acknowledgement synchronization | Phone B taps Acknowledge -> Phone A updates | **NOT TESTED** | — |
| 8 | Caregiver revocation | Phone A revokes Phone B -> trigger test emergency -> Phone B receives nothing | **NOT TESTED** | — |
| 9 | Network failure recovery | Phone B offline -> reconnect -> ack/history sync | **NOT TESTED** | — |
| 10 | Duplicate prevention (BLE + Cloud same `eventId`) | Phone A receives both BLE and cloud push | **NOT TESTED** | — |
