# Phase 11A — Emergency-Safe Update Policy

`FirmwareUpdateService.validatePrerequisites()` blocks firmware updates whenever any of the following hold:
1. Active emergency (`activeEmergency.status === 'ACTIVE'`) or unresolved emergency queue (`PendingEmergencyQueueService.isEmergencyPriorityActive()`).
2. Phone battery `<= 30%` or WSG-01 battery `< 30%`.
3. Device offline from Wi-Fi or Bluetooth.
4. Missing pairing token in `SecureTokenStorage`.
5. Unverified OTA capability (`ota_verified !== true`), missing signature, incompatible hardware revision, or downgrade attempt.
6. Updates never report `SUCCESS` until post-reboot connection and health confirmation succeed.
