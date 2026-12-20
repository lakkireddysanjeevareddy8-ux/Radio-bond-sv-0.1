# WSG-01 Guided Onboarding & Navigation Flow Report

**Files:** `app/src/navigation/AppNavigator.tsx`, `app/src/screens/SafetySetupScreen.tsx`, `app/src/screens/DeviceOnboardingScreen.tsx`

---

## 1. Guided Resumable 9-Step Sequence

`SafetySetupScreen.tsx` surfaces a resumable **9-Step Guided WSG-01 Setup Checklist** synchronized to `useAppStore.onboardingChecklist` (`wsg_onboarding_checklist_v1`):

1. **Account Sign-In** (verified via authenticated Supabase `user.id`)
2. **WSG-01 Overview**
3. **Bluetooth Discovery Permission** (verified live via `PermissionService`)
4. **Notification Permission** (verified live via `PermissionService`)
5. **Background Monitoring & Battery Exemption** (verified via OS settings/service readiness)
6. **Device Pairing (BLE)**
7. **Wi-Fi Cloud Provisioning**
8. **Family Caregiver Invitations**
9. **Monitoring Readiness & Controlled Test Emergency Verification**

Users can return and resume incomplete steps without restarting previously verified stages, and WSG-01 refuses to display full monitoring completion until essential runtime capabilities are actually granted.

## 2. Deep-Link Invitation & Tab Architecture

- **4-Tab Bottom Navigation:** Home (`DashboardScreen`), Devices (`DevicesScreen`), History (`EventsScreen`), Settings (`SettingsScreen`) backed by stack routes for `Contacts`, `BathroomDesigner`, `HardwareDiagnostics`, `EmergencyAlertSettings`, `FirmwareUpdate`, `Troubleshooting`, `AboutDevice`, `Demo`, `DebugLogs`, and `SafetySetup`.
- **Single-Use Invitation Deep Links:** `AppNavigator.tsx` parses `wsg01://invite?token=...` and verified HTTPS invite links, prompting explicit confirmation with the signed-in email before calling `accept-caregiver-invitation`.
