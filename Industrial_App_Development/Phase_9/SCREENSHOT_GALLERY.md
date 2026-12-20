# WSG-01 Application Screenshot Gallery & Capture Status

**Environment Status:** Development Windows host has zero connected Android emulators or physical phones (`adb devices -l` empty); Metro web screenshots were not fabricated in headless CI. Existing exploratory web preview captures created earlier in this workspace session are stored locally in the assistant artifact folder, while live mobile Android dark/light + TalkBack device screenshots should be captured directly from the Phase 9 CI APK (`wsg-01-internal-demo-apk`).

---

## Capture Matrix for NIDHI-PRAYAS & QA Package (To Capture on Physical Phone)

1. `01_dashboard_light_ready.png` — Home Dashboard in Light Navy+Teal theme showing `OPERATIONAL` / `LIMITED` readiness & two-column status grid.
2. `02_dashboard_dark_theme.png` — Home Dashboard in Dark `#060D1A` / `#0F172A` Navy+Teal theme.
3. `03_emergency_active_light_and_lockscreen.png` — Urgent `EmergencyScreen` with distinct Silence Local vs Acknowledge vs Resolve buttons, plus native `EmergencyAlertActivity` lock-screen view.
4. `04_events_paginated_filters.png` — History tab showing Date / Device / Category filters and `Pending Sync` offline indicators.
5. `05_diagnostics_and_health.png` — Hardware Diagnostics 11-point verification matrix, battery disclosure, and sanitized report preview.
6. `06_settings_accessibility_scope.png` — Settings screen showing Theme / Reduced Motion / Enlarged Text toggles and Storage Scope Guide.
7. `07_guided_onboarding_checklist.png` — Safety Setup 9-step resumable checklist.
