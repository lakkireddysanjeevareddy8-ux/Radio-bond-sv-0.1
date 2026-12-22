# Phase 11A — Device Management Architecture

- **Service:** `app/src/services/DeviceManagementService.ts`
- **Capabilities:** Multi-gadget inventory per account (`getManagedDevices()`), serial number, hardware revision, firmware version, ownership role (`OWNER` | `CAREGIVER`), location, last successful communication, firmware compatibility, decommissioning (`decommissionDevice()`), and sanitized support report export (`buildSanitizedSupportReport()`).
- **Honest Data Policy:** Unrecorded hardware revisions, warranty records, and serial numbers return `null` / `Unavailable` and are never fabricated.
