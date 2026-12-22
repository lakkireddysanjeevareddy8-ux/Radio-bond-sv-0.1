-- Rollback for Phase 11A Device Management, Registry & OTA Release Tables
DROP TABLE IF EXISTS public.firmware_releases;
DROP TABLE IF EXISTS public.device_service_history;
DROP TABLE IF EXISTS public.device_warranty_records;
DROP TABLE IF EXISTS public.manufacturing_device_registry;
