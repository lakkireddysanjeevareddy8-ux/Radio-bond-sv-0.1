# NIDHI-PRAYAS Live Two-Minute Demonstration Sequence

**Target Duration:** ~120 seconds  
**Important Demo Disclosure Rule:** Voice keyword inference is disabled in diagnostic firmware (`v1.2.0-esp32`) and test triggers are explicitly labeled `TEST` events; never misrepresent simulated triggers as undetected live accidents.

---

## Pre-Show Checklist (5 Minutes Before Review Panel)

1. Confirm staging Firebase FCM v1 (`google-services.json` + EAS key) and isolated staging Supabase (`01`–`19` + Edge Functions + `pg_cron`) are active.
2. Verify Phone A (Owner) & Phone B (Caregiver) both have battery optimization set to **Unrestricted**, Notification permission **Allowed**, and show green readiness in Dashboard **Detailed Connection Telemetry**.
3. Verify WSG-01 is powered on, paired over BLE with Phone A, and connected to clean room Wi-Fi (SSID verified in Dashboard, never generic `"Wi-Fi Network"`).

---

## 2-Minute Timed Sequence

| Window | Action | Panel Visual & Audio Verification |
| :--- | :--- | :--- |
| **0:00 – 0:20** | **1. Live Hardware & Multi-Link Dashboard** | Show Dashboard on Phone A: distinct **Bluetooth**, **Wi-Fi (real SSID)**, **Cloud**, **Radar: OK**, and Telemetry rows (**Notification Permission**, **Background Monitoring**, **Last Gadget Comm**, **Remote Push**). Point out honest diagnostic note (`Voice Recognition: Disabled in Diagnostic FW`). |
| **0:20 – 0:45** | **2. Radar Presence & Local Privacy** | Wave or stand in front of LD2410 radar module -> show live presence/movement telemetry updating without cameras or optical video sensors (privacy-by-design). |
| **0:45 – 1:10** | **3. Independent Caregiver Phone** | Show Phone B signed in with Caregiver's own verified account (**Bluetooth OFF**): device appears under **Shared Devices** with health & connectivity visible remotely—no owner password shared. |
| **1:10 – 1:35** | **4. Lock Screens & Trigger Emergency** | Lock **both** phones (screens off) or minimize app -> press Test Emergency (clearly marked **TEST**) -> ESP32 buzzer sounds locally (<1s) + both phones display prominent emergency alerts & audible siren via FCM/native channel. |
| **1:35 – 2:00** | **5. Synchronized Response & Safety Guarantee** | Tap **Acknowledge / Respond** on Caregiver Phone B -> Phone A updates live showing who responded, unattended cloud escalation halts (`halted_acknowledged`), **and explicitly show the physical ESP32 unit alarm stays active until resolved on-site** so a remote tap never strands someone unattended. |
