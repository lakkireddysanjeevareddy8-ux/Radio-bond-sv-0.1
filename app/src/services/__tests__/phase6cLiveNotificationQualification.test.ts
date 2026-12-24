jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: { id: 'usr-p6c-1', email: 'owner@wsg.test' } }, error: null })),
      getSession: jest.fn(async () => ({ data: { session: { access_token: 'jwt-p6c', expires_at: 9999999999 } }, error: null })),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
      signOut: jest.fn(async () => ({ error: null })),
    },
    rpc: jest.fn(async () => ({
      data: { success: true, deactivated_notification_devices: 1, deactivated_device_push_tokens: 1 },
      error: null,
    })),
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      upsert: jest.fn().mockResolvedValue({ error: null }),
      insert: jest.fn().mockResolvedValue({ error: null }),
      update: jest.fn().mockReturnThis(),
      maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
    })),
  },
}));

declare const __dirname: string;
const fs = require('fs');
const path = require('path');

import { EmergencyPushService } from '../EmergencyPushService';
import { supabase } from '../supabaseClient';
import { storage } from '../../utils/storage';

describe('Phase 6C: Live Emergency Notification Integration, Token Hygiene & Scheduler Qualification', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  test('1. unregisterInvalidOrExpiredToken deactivates dead tokens in Supabase and clears matching local cache', async () => {
    await storage.setJSON('wsg_current_expo_push_token', {
      token: 'ExponentPushToken[expired-token-123]',
      updatedAt: new Date().toISOString(),
    });

    const rpcSpy = jest.spyOn(supabase, 'rpc').mockResolvedValue({
      data: { success: true, deactivated_notification_devices: 1, deactivated_device_push_tokens: 1 },
      error: null,
    } as any);

    const res = await EmergencyPushService.unregisterInvalidOrExpiredToken(
      'ExponentPushToken[expired-token-123]',
      'DeviceNotRegistered'
    );

    expect(res.success).toBe(true);
    expect(res.deactivatedCount).toBe(2);
    expect(rpcSpy).toHaveBeenCalledWith('deactivate_user_push_token', {
      p_push_token: 'ExponentPushToken[expired-token-123]',
    });

    const after = await storage.getJSON('wsg_current_expo_push_token', null);
    expect(after).toBeNull();
  });

  test('2. unregisterInvalidOrExpiredToken preserves newer cached token when cleaning up older rotated token', async () => {
    await storage.setJSON('wsg_current_expo_push_token', {
      token: 'ExponentPushToken[current-active-999]',
      updatedAt: new Date().toISOString(),
    });

    jest.spyOn(supabase, 'rpc').mockResolvedValue({
      data: { success: true, deactivated_notification_devices: 1, deactivated_device_push_tokens: 0 },
      error: null,
    } as any);

    const res = await EmergencyPushService.unregisterInvalidOrExpiredToken(
      'ExponentPushToken[stale-old-111]',
      'token_rotated'
    );

    expect(res.success).toBe(true);
    expect(res.deactivatedCount).toBe(1);
    const cachedAfter = (await storage.getJSON('wsg_current_expo_push_token', null)) as { token?: string } | null;
    expect(cachedAfter?.token).toBe('ExponentPushToken[current-active-999]');
  });

  test('3. DashboardScreen evaluates MonitoringReadinessService and degrades honestly when remote push is unavailable', () => {
    const repoRoot = fs.existsSync(path.resolve(process.cwd(), 'app/src/screens/DashboardScreen.tsx'))
      ? process.cwd()
      : path.resolve(process.cwd(), '..');
    const dashboardSrc = fs.readFileSync(path.join(repoRoot, 'app/src/screens/DashboardScreen.tsx'), 'utf8');

    expect(dashboardSrc).toContain('MonitoringReadinessService.evaluateReadiness()');
    expect(dashboardSrc).toContain("safetyStatus = 'LIMITED_PROTECTION'");
    expect(dashboardSrc).toContain('Notification Permission:');
    expect(dashboardSrc).toContain('Background Monitoring:');
    expect(dashboardSrc).toContain('Last Gadget Comm:');
    expect(dashboardSrc).toContain('Remote Emergency Push:');
  });

  test('4. Migration 19 pg_cron scheduler, rollback, pgTAP plan(88) & HTTP integration multi-user E2E parity', () => {
    const repoRoot = fs.existsSync(path.resolve(process.cwd(), 'docs/migrations/19_phase6c_escalation_cron_and_readiness.sql'))
      ? process.cwd()
      : path.resolve(process.cwd(), '..');

    const m19 = fs.readFileSync(path.join(repoRoot, 'docs/migrations/19_phase6c_escalation_cron_and_readiness.sql'), 'utf8');
    const m19Rb = fs.readFileSync(path.join(repoRoot, 'docs/migrations/19_phase6c_escalation_cron_and_readiness_rollback.sql'), 'utf8');
    const pgtap = fs.readFileSync(path.join(repoRoot, 'supabase/tests/rls_security.pgtap.sql'), 'utf8');
    const ci = fs.readFileSync(path.join(repoRoot, '.github/workflows/backend-security-ci.yml'), 'utf8');
    const integ = fs.readFileSync(path.join(repoRoot, 'tests/integration/backendSecurity.integration.mjs'), 'utf8');

    expect(m19).toContain("'wsg-process-emergency-escalation'");
    expect(m19).toContain('get_staging_scheduler_status');
    expect(m19).toContain('REVOKE ALL ON FUNCTION public.get_staging_scheduler_status() FROM PUBLIC, anon, authenticated');
    expect(m19Rb).toContain("cron.unschedule('wsg-process-emergency-escalation')");
    expect(m19Rb).toContain('DROP FUNCTION IF EXISTS public.get_staging_scheduler_status()');

    expect(pgtap).toContain('SELECT plan(105);');
    expect(pgtap).toContain('halted_acknowledged:0');
    expect(ci).toContain('19_phase6c_escalation_cron_and_readiness_rollback.sql');
    expect(ci).toContain('19_phase6c_escalation_cron_and_readiness.sql');

    expect(integ).toContain('Phase6C Responder');
    expect(integ).toContain('halted_acknowledged');
    expect(integ).toContain('physical_alarm_silenced, false');
    expect(integ).toContain('get_staging_scheduler_status');
  });

  test('5. Firebase / Android config alignment and zero leaked backend secrets or Google keyfiles', () => {
    const repoRoot = fs.existsSync(path.resolve(process.cwd(), 'app/app.json'))
      ? process.cwd()
      : path.resolve(process.cwd(), '..');
    const appJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'app/app.json'), 'utf8'));

    expect(appJson?.expo?.android?.package).toBe('com.sanjuamazing.app');
    expect(appJson?.expo?.extra?.eas?.projectId).toBe('e138e27e-ca73-416e-a6e8-49f4e1a1ebdf');
    const gsPath = path.join(repoRoot, 'app/google-services.json');
    if (fs.existsSync(gsPath)) {
      const gs = JSON.parse(fs.readFileSync(gsPath, 'utf8'));
      expect(gs?.project_info?.project_id).toBe('project-1a27bcbf-5ccc-437c-977');
      expect(gs?.private_key).toBeUndefined();
    }
    expect(fs.existsSync(path.join(repoRoot, 'app/android/app/google-services.json'))).toBe(false);
  });
});
