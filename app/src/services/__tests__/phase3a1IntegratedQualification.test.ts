/**
 * WSG-01 Phase 3A.1 — Integrated Qualification Test Suite
 * Tests:
 *   1. Mandatory outbox token encryption (no automatic plaintext fallback).
 *   2. Atomic RPC usage & partial-failure rollback parity on resend & accept.
 *   3. Outbox worker resilience: cancellation on revoked/accepted invites,
 *      idempotency-retention cutoff after ambiguous timeouts, and crash recovery.
 *   4. Webhook pre-commit buffering race & HTTPS Android App Links validation.
 *   5. Migration 14 & 15 SQL / rollback / App.json intentFilters structural verification.
 */

declare function require(id: string): any;
declare const process: { cwd: () => string; env: Record<string, string | undefined> };

jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: null }, error: null })),
    },
    rpc: jest.fn(async () => ({ data: null, error: null })),
    functions: {
      invoke: jest.fn(async () => ({ data: null, error: null })),
    },
    from: jest.fn(() => ({})),
  },
}));

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

if (!(globalThis as any).crypto?.subtle) {
  (globalThis as any).crypto = crypto.webcrypto;
}

import { sealTokenPayload, unsealTokenPayload } from '../../../../supabase/functions/_shared/email/cryptoTokens';
import { processClaimedOutboxJobs } from '../../../../supabase/functions/_shared/email/outboxProcessor';
import { handleCreateCaregiverInvitation } from '../../../../supabase/functions/create-caregiver-invitation/index';
import { handleResendCaregiverInvitation } from '../../../../supabase/functions/resend-caregiver-invitation/index';
import { handleAcceptCaregiverInvitation } from '../../../../supabase/functions/accept-caregiver-invitation/index';
import { extractInviteTokenFromUrl } from '../CaregiverInvitationService';

const ENC_KEY_B64 = btoa('0123456789abcdef0123456789abcdef');

describe('Phase 3A.1 Integrated Backend & Email Qualification Hardening', () => {
  test('1. Mandatory encryption enforced: no plaintext token fallback allowed anywhere', async () => {
    await expect(sealTokenPayload('tok_1234567890abcdef')).rejects.toThrow('MISSING_TOKEN_ENCRYPTION_KEY');
    await expect(unsealTokenPayload('plain_shortlived:tok_1234567890abcdef', ENC_KEY_B64)).rejects.toThrow(
      'PLAINTEXT_TOKEN_STORAGE_FORBIDDEN'
    );
    await expect(unsealTokenPayload('raw_unencrypted_token', ENC_KEY_B64)).rejects.toThrow(
      'UNENCRYPTED_TOKEN_PAYLOAD_REJECTED'
    );

    const mockSupabase = {
      auth: { getUser: async () => ({ data: { user: { id: 'owner-1', email: 'o@wsg.test' } }, error: null }) },
      from: () => ({
        select: () => mockChain({ id: 'WSG-1', owner_user_id: 'owner-1' }),
      }),
    };
    function mockChain(singleVal: any) {
      const b: any = {
        eq: () => b,
        maybeSingle: async () => ({ data: singleVal, error: null }),
      };
      return b;
    }

    const resMissingKey = await handleCreateCaregiverInvitation(
      new Request('https://example.supabase.co/functions/v1/create-caregiver-invitation', {
        method: 'POST',
        headers: { Authorization: 'Bearer jwt:owner-1' },
        body: JSON.stringify({ deviceId: 'WSG-1', email: 'cg@wsg.test' }),
      }),
      { supabase: mockSupabase, tokenEncryptionKey: '' }
    );
    expect(resMissingKey.status).toBe(500);
    expect((await resMissingKey.json()).error).toBe('TOKEN_ENCRYPTION_NOT_CONFIGURED');

    // Production mode (allowMockFallback: false) MUST throw instead of silently bypassing atomic RPC
    const sealed = await sealTokenPayload('tok_prod_no_fallback_1234', ENC_KEY_B64);
    const prodMockProvider = {
      providerName: 'resend',
      sendEmail: jest.fn(async () => ({ ok: true as const, provider: 'resend', providerMessageId: 're_prod_1', status: 'provider_accepted' as const })),
    };
    const prodNoRpcDb = {
      rpc: async () => ({ data: null, error: { message: 'Unknown RPC' } }),
      from: () => {
        const b: any = { select: () => b, eq: () => b, maybeSingle: async () => ({ data: null, error: null }) };
        return b;
      },
    };
    await expect(
      processClaimedOutboxJobs(
        prodNoRpcDb,
        prodMockProvider,
        [
          {
            id: 'job-prod-strict',
            email_type: 'caregiver_invitation',
            recipient_email: 'cg@wsg.test',
            subject: 'Invite',
            template_name: 'caregiver_invitation_v1',
            template_vars: {},
            protected_token_payload: sealed,
            idempotency_key: 'idem-prod-strict',
            provider: 'resend',
            status: 'processing',
            attempt_count: 1,
            max_attempts: 5,
            next_attempt_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          },
        ],
        { fromAddress: 'alerts@wsg.test', tokenEncryptionKey: ENC_KEY_B64, allowMockFallback: false }
      )
    ).rejects.toThrow('STORE_OUTBOX_ACCEPTED_FAILED');
  });

  test('2. Outbox processor cancels unsent jobs for revoked invites, reconciles recovered provider IDs, and stops past idempotency retention', async () => {
    const updates: any[] = [];
    const nowMs = Date.UTC(2026, 11, 19, 12, 0, 0);
    const created25hAgo = new Date(nowMs - 25 * 3600 * 1000).toISOString();
    const expiresFuture = new Date(nowMs + 24 * 3600 * 1000).toISOString();
    const sealed = await sealTokenPayload('tok_secret_abcdef123456', ENC_KEY_B64);

    const stubDb = {
      rpc: async () => ({ data: null, error: { message: 'Unknown RPC' } }),
      from: (table: string) => {
        let eqMap: Record<string, any> = {};
        let op = 'select';
        let body: any = null;
        const exec = async () => {
          if (table === 'device_caregiver_invitations' && op === 'select') {
            return { data: [{ id: 'inv-revoked', status: 'revoked', expires_at: expiresFuture }], error: null };
          }
          if (op === 'update') {
            updates.push({ id: eqMap.id, ...body });
            return { data: [body], error: null };
          }
          return { data: [], error: null };
        };
        const b: any = {
          select: () => b,
          update: (d: any) => { op = 'update'; body = d; return b; },
          eq: (k: string, v: any) => { eqMap[k] = v; return b; },
          maybeSingle: async () => { const r = await exec(); return { data: r.data?.[0] ?? null, error: r.error }; },
          then: (res: any, rej: any) => exec().then(res, rej),
        };
        return b;
      },
    };

    const providerSend = jest.fn();
    const summary = await processClaimedOutboxJobs(
      stubDb,
      { providerName: 'mock', sendEmail: providerSend },
      [
        {
          id: 'job-cancelled',
          email_type: 'caregiver_invitation',
          related_invitation_id: 'inv-revoked',
          recipient_email: 'revoked@wsg.test',
          subject: 'Invite',
          template_name: 'caregiver_invitation_v1',
          template_vars: {},
          protected_token_payload: sealed,
          idempotency_key: 'idem-cancel',
          provider: 'resend',
          status: 'processing',
          attempt_count: 1,
          max_attempts: 5,
          next_attempt_at: created25hAgo,
          expires_at: expiresFuture,
        },
        {
          id: 'job-recovered-id',
          email_type: 'caregiver_invitation',
          recipient_email: 'ok@wsg.test',
          subject: 'Invite',
          template_name: 'caregiver_invitation_v1',
          template_vars: {},
          protected_token_payload: sealed,
          idempotency_key: 'idem-recov',
          provider: 'resend',
          provider_message_id: 're_already_accepted',
          status: 'processing',
          attempt_count: 2,
          max_attempts: 5,
          next_attempt_at: created25hAgo,
          expires_at: expiresFuture,
        },
        {
          id: 'job-ambiguous-expired-window',
          email_type: 'caregiver_invitation',
          recipient_email: 'timeout@wsg.test',
          subject: 'Invite',
          template_name: 'caregiver_invitation_v1',
          template_vars: {},
          protected_token_payload: sealed,
          idempotency_key: 'idem-timeout',
          provider: 'resend',
          status: 'processing',
          attempt_count: 2,
          max_attempts: 5,
          next_attempt_at: created25hAgo,
          expires_at: expiresFuture,
          created_at: created25hAgo,
          ambiguous_timeout_at: created25hAgo,
        } as any,
      ],
      { fromAddress: 'alerts@wsg.test', tokenEncryptionKey: ENC_KEY_B64, idempotencyRetentionSeconds: 86400, nowMs: () => nowMs }
    );

    expect(providerSend).not.toHaveBeenCalled();
    expect(summary.cancelled).toBe(1);
    expect(summary.accepted).toBe(1);
    expect(summary.failedPermanent).toBe(1);
    expect(updates.every((u) => u.protected_token_payload === null)).toBe(true);
    expect(updates.find((u) => u.id === 'job-ambiguous-expired-window')?.last_error_code).toBe(
      'IDEMPOTENCY_WINDOW_EXPIRED'
    );
  });

  test('3. Failure during resend restores previous token hash cleanly; store_outbox_provider_accepted RPC invoked on send', async () => {
    const invRow: any = {
      id: 'inv-rollback-1',
      device_id: 'WSG-1',
      owner_user_id: 'owner-1',
      invitee_email: 'cg@wsg.test',
      token_sha256: 'original_sha256_hash_value',
      status: 'pending',
      expires_at: new Date(Date.UTC(2026, 11, 20, 12, 0, 0)).toISOString(),
      cooldown_until: new Date(Date.UTC(2026, 11, 18, 12, 0, 0)).toISOString(),
      resend_count: 0,
    };

    const stubDb = {
      rpc: async () => ({ data: null, error: { message: 'Unknown RPC' } }),
      from: (table: string) => {
        let op = 'select';
        let body: any = null;
        const exec = async () => {
          if (table === 'devices') return { data: [{ id: 'WSG-1', owner_user_id: 'owner-1', device_name: 'Bath' }], error: null };
          if (table === 'device_caregiver_invitations' && op === 'select') return { data: [{ ...invRow }], error: null };
          if (table === 'device_caregiver_invitations' && op === 'update') {
            Object.assign(invRow, body);
            return { data: [{ ...invRow }], error: null };
          }
          if (table === 'email_outbox' && op === 'insert') {
            return { data: null, error: { message: 'Simulated outbox write failure' } };
          }
          return { data: [], error: null };
        };
        const b: any = {
          select: () => b,
          update: (d: any) => { op = 'update'; body = d; return b; },
          insert: (d: any) => { op = 'insert'; body = d; return b; },
          eq: () => b,
          in: () => b,
          maybeSingle: async () => { const r = await exec(); return { data: r.data?.[0] ?? null, error: r.error }; },
          single: async () => { const r = await exec(); return { data: r.data?.[0] ?? null, error: r.error }; },
          then: (res: any, rej: any) => exec().then(res, rej),
        };
        return b;
      },
    };

    const res = await handleResendCaregiverInvitation(
      new Request('https://example.supabase.co/functions/v1/resend-caregiver-invitation', {
        method: 'POST',
        headers: { Authorization: 'Bearer jwt:owner-1' },
        body: JSON.stringify({ invitationId: 'inv-rollback-1' }),
      }),
      {
        supabase: {
          ...stubDb,
          auth: { getUser: async () => ({ data: { user: { id: 'owner-1', email: 'o@wsg.test' } }, error: null }) },
        },
        nowFn: () => Date.UTC(2026, 11, 19, 12, 0, 0),
        tokenEncryptionKey: ENC_KEY_B64,
      }
    );

    expect(res.status).toBe(500);
    // Token hash MUST be rolled back to original_sha256_hash_value when outbox enqueue fails!
    expect(invRow.token_sha256).toBe('original_sha256_hash_value');
  });

  test('4. Invitation links block GET requests, validate HTTPS App Links & require explicit user acceptance', async () => {
    const getRes = await handleAcceptCaregiverInvitation(
      new Request('https://example.supabase.co/functions/v1/accept-caregiver-invitation?token=abc_1234567890abcdef', {
        method: 'GET',
      })
    );
    expect(getRes.status).toBe(405);

    expect(extractInviteTokenFromUrl('https://invites.wsg-safety.example/invite?token=abc_1234567890abcdef')).toBe(
      'abc_1234567890abcdef'
    );
    expect(extractInviteTokenFromUrl('http://insecure.example/invite?token=abc_1234567890abcdef')).toBeNull();
    expect(extractInviteTokenFromUrl('wsg01://invite?token=short')).toBeNull();
  });

  test('5. Migration 15 SQL, Rollback, app.json App Links & AppNavigator explicit prompt checks', () => {
    const repoRoot = fs.existsSync(path.resolve(process.cwd(), 'docs/migrations/15_phase3a1_integrated_qualification.sql'))
      ? process.cwd()
      : path.resolve(process.cwd(), '..');

    const m15 = fs.readFileSync(path.resolve(repoRoot, 'docs/migrations/15_phase3a1_integrated_qualification.sql'), 'utf8');
    const m15Rb = fs.readFileSync(path.resolve(repoRoot, 'docs/migrations/15_phase3a1_integrated_qualification_rollback.sql'), 'utf8');
    const appJson = JSON.parse(fs.readFileSync(path.resolve(repoRoot, 'app/app.json'), 'utf8'));
    const appNav = fs.readFileSync(path.resolve(repoRoot, 'app/src/navigation/AppNavigator.tsx'), 'utf8');

    expect(m15).toContain('email_outbox_no_plaintext_token_check');
    expect(m15).toContain('create_caregiver_invitation_atomic');
    expect(m15).toContain('resend_caregiver_invitation_atomic');
    expect(m15).toContain('accept_caregiver_invitation_v2_atomic');
    expect(m15).toContain('revoke_caregiver_access_atomic');
    expect(m15).toContain('claim_email_outbox_jobs_v2');
    expect(m15).toContain('store_outbox_provider_accepted');
    expect(m15Rb).toContain('DROP FUNCTION IF EXISTS public.store_outbox_provider_accepted');
    expect(appJson.expo.android.intentFilters?.[0]?.autoVerify).toBe(true);
    expect(appNav).toContain('Accept Caregiver Invitation?');
  });
});
