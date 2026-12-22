# Phase 10C — Physical Qualification Test Checklist

> **Status:** **NOT TESTED** — No Android phones attached (`adb devices -l` empty), Firebase `google-services.json` absent, and WSG-01 hardware not attached to workstation.

| # | Protocol Step | Equipment | Status | Measured Result |
|---|---|---|---|---|
| 1 | Pair WSG-01 prototype with Phone A (Owner) & verify BLE + Wi-Fi | WSG-01 + Phone A | **NOT TESTED** | — |
| 2 | Invite Phone B (Caregiver) & accept with separate account | Phone A + Phone B | **NOT TESTED** | — |
| 3 | Trigger `TEST_EMERGENCY` with Phone B off-site (Cellular) | WSG-01 + Phone A + B | **BLOCKED (Firebase)** | — |
| 4 | Measure trigger-to-handset notification latency | Phone A + Phone B | **NOT TESTED** | — |
| 5 | Verify locked-screen / minimized / killed-app alert delivery | Phone B | **NOT TESTED** | — |
| 6 | Acknowledge on Phone B -> verify sync on Phone A (siren stays active) | Phone A + Phone B | **NOT TESTED** | — |
| 7 | Controlled router & BLE power interruptions -> measure recovery time | WSG-01 + Router + Phone A | **NOT TESTED** | — |
| 8 | Overnight 12–24h monitoring continuity & battery check | WSG-01 + Phone A + Phone B | **NOT TESTED** | — |
