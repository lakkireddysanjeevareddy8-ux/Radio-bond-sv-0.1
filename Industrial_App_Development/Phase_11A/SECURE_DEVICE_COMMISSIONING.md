# Phase 11A — Secure Device Commissioning

- **QR Payload Parsing (`DeviceManagementService.parseCommissioningQrPayload`):** Supports JSON (`{"serial","hw","deviceId"}`), `wsg01://commission?...`, and `WSG-*` serials.
- **Ownership Security Invariant:** Sets `authorizesOwnership: false` and `requiresBlePairingProof: true` — a public QR/serial alone can never authorize device ownership without physical BLE pairing possession proof and authenticated Supabase claiming.
- **Factory Provisioning Requirements:** Per-device 32-byte random pairing secret written to ESP32 NVS (`"wsg01"`), SHA-256 hash stored in `device_secrets`, and serial/revision pre-registered in `manufacturing_device_registry`.
