-- ============================================================================
-- Phase 11A: Manufacturing Device Registry, Warranty, Service History & Signed OTA Manifests
-- ============================================================================

-- 1. Manufacturing Device Registry (strictly service_role / factory provisioning only)
CREATE TABLE IF NOT EXISTS public.manufacturing_device_registry (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  serial_number TEXT NOT NULL UNIQUE,
  hardware_revision TEXT NOT NULL,
  production_batch TEXT NOT NULL,
  factory_qualified_at TIMESTAMPTZ,
  claimed_device_id TEXT REFERENCES public.devices(id) ON DELETE SET NULL,
  activated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.manufacturing_device_registry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.manufacturing_device_registry FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.manufacturing_device_registry TO service_role;

-- 2. Verified Device Warranty Records (owner-readable only)
CREATE TABLE IF NOT EXISTS public.device_warranty_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id TEXT NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  owner_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  warranty_tier TEXT NOT NULL DEFAULT 'STANDARD_12M',
  starts_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'void')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (device_id)
);

ALTER TABLE public.device_warranty_records ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.device_warranty_records FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.device_warranty_records TO authenticated;
GRANT ALL ON TABLE public.device_warranty_records TO service_role;

DROP POLICY IF EXISTS "Owner can view own device_warranty_records" ON public.device_warranty_records;
CREATE POLICY "Owner can view own device_warranty_records"
  ON public.device_warranty_records FOR SELECT TO authenticated
  USING (
    owner_user_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.devices d
      WHERE d.id = device_warranty_records.device_id
        AND d.owner_user_id = auth.uid()
    )
  );

-- 3. Device Service & Repair History (owner-readable only)
CREATE TABLE IF NOT EXISTS public.device_service_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id TEXT NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  owner_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  service_type TEXT NOT NULL CHECK (service_type IN ('inspection', 'repair', 'replacement', 'calibration')),
  summary TEXT NOT NULL,
  performed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.device_service_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.device_service_history FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.device_service_history TO authenticated;
GRANT ALL ON TABLE public.device_service_history TO service_role;

DROP POLICY IF EXISTS "Owner can view own device_service_history" ON public.device_service_history;
CREATE POLICY "Owner can view own device_service_history"
  ON public.device_service_history FOR SELECT TO authenticated
  USING (
    owner_user_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.devices d
      WHERE d.id = device_service_history.device_id
        AND d.owner_user_id = auth.uid()
    )
  );

-- 4. Signed OTA Firmware Release Manifests (authenticated read-only, service_role write-only)
CREATE TABLE IF NOT EXISTS public.firmware_releases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version TEXT NOT NULL,
  fw TEXT NOT NULL UNIQUE,
  protocol INTEGER NOT NULL DEFAULT 1,
  url TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  signature TEXT,
  signature_algorithm TEXT DEFAULT 'ECDSA-P256-SHA256',
  supported_hardware_revisions TEXT[] NOT NULL DEFAULT ARRAY['WSG-01-REV1'],
  min_compatible_version TEXT DEFAULT '1.0.0',
  rollback_protected BOOLEAN NOT NULL DEFAULT true,
  ota_verified BOOLEAN NOT NULL DEFAULT false,
  release_notes TEXT NOT NULL DEFAULT '',
  file_size_bytes BIGINT NOT NULL DEFAULT 0,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.firmware_releases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.firmware_releases FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.firmware_releases TO authenticated;
GRANT ALL ON TABLE public.firmware_releases TO service_role;

DROP POLICY IF EXISTS "Authenticated users can read firmware_releases" ON public.firmware_releases;
CREATE POLICY "Authenticated users can read firmware_releases"
  ON public.firmware_releases FOR SELECT TO authenticated
  USING (true);
