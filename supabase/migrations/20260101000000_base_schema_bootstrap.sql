-- ============================================================================
-- WSG-01 CI FRESH-INSTALL BOOTSTRAP SCHEMA (WITH PROTOTYPE MANUAL PREREQS)
-- Captures base tables from docs/supabase_schema.sql (lines 1-235) PLUS the
-- four historical Dashboard-added columns/types that existed in early setups
-- prior to migration versioning:
--   1. devices.owner_user_id UUID REFERENCES auth.users(id)
--   2. devices.room TEXT DEFAULT 'Washroom'
--   3. devices.updated_at TIMESTAMPTZ DEFAULT now()
--   4. device_push_tokens.user_id UUID REFERENCES auth.users(id)
--      (raw docs/supabase_schema.sql declared user_id TEXT, which causes
--      uuid = text operator errors in 10_harden_rls_security.sql line 113).
-- Transparency note (Phase 2C): Raw docs/supabase_schema.sql + 01..10 CANNOT
-- succeed on an empty database without those four prerequisites. Do NOT treat
-- this CI bootstrap as hiding that gap; see Phase_2C/MIGRATION_EXECUTION_REPORT.md.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.devices (
    id TEXT PRIMARY KEY,
    owner_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    name TEXT NOT NULL DEFAULT 'ESP32 SafeGuard',
    device_name TEXT,
    room TEXT DEFAULT 'Washroom',
    firmware_version TEXT DEFAULT 'v1.0.0-esp32',
    last_seen TIMESTAMPTZ DEFAULT now(),
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.telemetry (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    device_id TEXT REFERENCES public.devices(id) ON DELETE SET NULL,
    presence BOOLEAN DEFAULT false,
    movement BOOLEAN DEFAULT false,
    stillness_seconds INTEGER DEFAULT 0,
    state TEXT DEFAULT 'IDLE',
    wifi_rssi INTEGER DEFAULT -60,
    uptime INTEGER DEFAULT 0,
    firmware_version TEXT DEFAULT 'v1.0.0-esp32',
    battery_level INTEGER,
    voice_detected BOOLEAN DEFAULT false,
    voice_keyword TEXT,
    voice_confidence NUMERIC,
    temperature NUMERIC,
    humidity NUMERIC,
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_telemetry_device_created ON public.telemetry(device_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.emergencies (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    device_id TEXT REFERENCES public.devices(id) ON DELETE SET NULL,
    trigger TEXT NOT NULL DEFAULT 'MANUAL',
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    keyword TEXT,
    confidence NUMERIC,
    resolved BOOLEAN DEFAULT false,
    is_test BOOLEAN DEFAULT false,
    acknowledged_at TIMESTAMPTZ,
    resolved_at TIMESTAMPTZ,
    event_time TIMESTAMPTZ DEFAULT now(),
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_emergencies_device_created ON public.emergencies(device_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_emergencies_is_test ON public.emergencies(device_id, is_test, created_at DESC);

CREATE TABLE IF NOT EXISTS public.device_push_tokens (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    device_id TEXT REFERENCES public.devices(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    push_token TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'expo',
    active BOOLEAN DEFAULT true,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now(),
    UNIQUE(device_id, push_token)
);

CREATE INDEX IF NOT EXISTS idx_push_tokens_device_active ON public.device_push_tokens(device_id, active);

ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telemetry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.emergencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.device_push_tokens ENABLE ROW LEVEL SECURITY;
