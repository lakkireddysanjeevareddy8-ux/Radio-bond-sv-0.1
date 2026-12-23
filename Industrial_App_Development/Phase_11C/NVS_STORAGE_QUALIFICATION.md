# WSG-01 Phase 11C — NVS Storage Qualification

## 1. Ring Buffer & Wear Management
- Namespace `wsg01_v2_q`, capacity `WSG_EMG_QUEUE_CAP = 12`, slots `slot_0`..`slot_11`.
- Monotonic `replaySeq` persisted in NVS (`seq`).
- Every record protected by 32-bit CRC (`computeCrc32`); corrupted or truncated slots are skipped on `peekEmergencyNvs()` without crashing or stalling subsequent records.

## 2. Explicit Non-Silent Overflow Policy
- When `count >= 12`, `g_emgOverflowCount` is incremented and persisted to NVS (`ovf`) before advancing `head`.
- `emg_overflow_count` is transmitted in every Protocol V2 heartbeat so overflow events are never concealed.

## 3. Power-Loss Bench Tests
- Power interruption mid-write and 10,000-cycle flash endurance tests: **NOT TESTED** (physical bench test required).
