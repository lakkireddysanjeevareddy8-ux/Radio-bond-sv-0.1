# WSG-01 Phase 11B — Telemetry Protocol V2 Report

## 1. Backward Compatibility
- `MIN_SUPPORTED_PROTOCOL_VERSION` remains `1` in `app/src/services/protocol.ts`.
- V1 payloads (`protocol: 1`) continue to parse without requiring any V2 fields.

## 2. Protocol V2 Extensions (`StatusHeartbeatPayload`)
Added optional fields to `StatusHeartbeatPayload` and `parseBleMessage` in `app/src/services/protocol.ts`, wired into `bluetoothService.ts`:
- `hw_rev?: string`
- `radar_state?: string`
- `voice_inference?: string`
- `speaker_diag?: string`
- `battery_pct?: number | null`
- `battery_mv?: number | null`
- `charging?: boolean | null`
- `power_source?: string`
- `reset_reason?: string | null`
- `emg_queue_depth?: number | null`

Unsupported hardware sensors (such as battery on the mains-powered prototype) preserve `null` explicitly rather than substituting `0` or simulated values.
