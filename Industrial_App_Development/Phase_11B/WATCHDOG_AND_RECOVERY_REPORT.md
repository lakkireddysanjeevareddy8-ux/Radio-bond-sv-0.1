# WSG-01 Phase 11B — Watchdog & Recovery Report

## 1. Task Watchdog Timer (`esp_task_wdt`)
- Configured with `timeout_ms = 10000`, `trigger_panic = true` in `setup()`.
- Main `loop()` calls `esp_task_wdt_reset()` on every iteration so a hung sensor read or stalled TLS socket triggers deterministic recovery.

## 2. Reset Reason Telemetry
- `esp_reset_reason()` is mapped via `resetReasonToStr()` (`POWER_ON`, `SW_RESET`, `PANIC`, `INT_WDT`, `TASK_WDT`, `OTHER_WDT`, `BROWNOUT`, `UNKNOWN`) and transmitted in `reset_reason` on every Protocol V2 heartbeat.
- `min_free_heap` (`ESP.getMinFreeHeap()`) tracks low-water-mark RAM pressure across reboots.
