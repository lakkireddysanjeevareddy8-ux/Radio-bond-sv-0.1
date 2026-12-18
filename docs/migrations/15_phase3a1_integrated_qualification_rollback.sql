-- ============================================================================
-- WSG-01 PHASE 3A.1 ROLLBACK SCRIPT
-- Drops Phase 3A.1 / 2C RPCs cleanly while preserving historical email & alert rows.
-- ============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.store_outbox_provider_accepted(UUID, TEXT, TEXT, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.claim_email_outbox_jobs_v2(TEXT, INTEGER, INTEGER, INTEGER);
DROP FUNCTION IF EXISTS public.revoke_caregiver_access_atomic(UUID, UUID, TEXT, UUID, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.accept_caregiver_invitation_v2_atomic(UUID, TEXT, TEXT, TEXT, UUID, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.resend_caregiver_invitation_atomic(UUID, UUID, TEXT, TEXT, TEXT, JSONB, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.create_caregiver_invitation_atomic(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.ingest_emergency_atomic(
    UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN,
    TIMESTAMPTZ, TIMESTAMPTZ, TEXT, BIGINT, DOUBLE PRECISION,
    DOUBLE PRECISION, BOOLEAN, JSONB, TEXT, TEXT
);

ALTER TABLE public.email_outbox
    DROP CONSTRAINT IF EXISTS email_outbox_no_plaintext_token_check;

COMMIT;
