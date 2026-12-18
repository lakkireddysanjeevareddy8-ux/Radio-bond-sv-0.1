-- ============================================================================
-- WSG-01 CI FRESH-INSTALL BOOTSTRAP SCHEMA
-- Captures base tables from docs/supabase_schema.sql (lines 1-235) with the
-- historical manually-added columns (devices.owner_user_id, devices.room,
-- devices.updated_at, device_push_tokens.user_id UUID) so migrations 01-13
-- can run sequentially against an empty database without rewriting 01-11.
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
