jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: { id: 'usr-p6b-1', email: 'owner@wsg.test' } }, error: null })),
      getSession: jest.fn(async () => ({ data: { session: { access_token: 'jwt-p6b', expires_at: 9999999999 } }, error: null })),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
      signOut: jest.fn(async () => ({ error: null })),
    },
    rpc: jest.fn(async () => ({ data: { success: true }, error: null })),
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      in: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      upsert: jest.fn().mockResolvedValue({ error: null }),
      insert: jest.fn().mockResolvedValue({ error: null }),
      update: jest.fn().mockReturnThis(),
      maybeSingle: jest.fn().mockResolvedValue({ data: { id: '11111111-1111-4111-8111-111111111111' }, error: null }),
    })),
  },
}));

declare const __dirname: string;
const fs = require('fs');
const path = require('path');

import { DeviceCommunicationService } from '../DeviceCommunicationService';
import { PendingAckQueueService } from '../PendingAckQueueService';
import { useAppStore } from '../../store/useAppStore';
import { supabase } from '../supabaseClient';

const { enableStandaloneDemoBundle } = require('../../../plugins/withWSGForegroundService');

describe('Phase 6B: Native Keystore Encryption, Standalone Demo APK Plugin & Honest Ack Sync', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    useAppStore.setState({ user: { id: 'usr-p6b-1', email: 'owner@wsg.test' } as any });
  });

  test('1. enableStandaloneDemoBundle injects debuggableVariants = [] idempotently for Metro-free APK builds', () => {
    const sampleGradle = `react {
    entryFile = file("index.ts")
    cliFile = new File(["node"].execute().text.trim())
    bundleCommand = "export:embed"
    autolinkLibrariesWithApp()
}`;
    const once = enableStandaloneDemoBundle(sampleGradle);
    const twice = enableStandaloneDemoBundle(once);
    expect(once).toContain('debuggableVariants = []');
    expect(twice).toBe(once);
  });

  test('2. WSGNativeConfigStore encrypts session tokens with Android Keystore AES-256-GCM and purges legacy plaintext slot', () => {
    const storeKt = fs.readFileSync(
      path.resolve(__dirname, '../../native-android/WSGNativeConfigStore.kt'),
      'utf8'
    );
    expect(storeKt).toContain('AndroidKeyStore');
    expect(storeKt).toContain('AES/GCM/NoPadding');
    expect(storeKt).toContain('KeyGenParameterSpec.Builder');
    expect(storeKt).toContain('remove(KEY_USER_ACCESS_TOKEN)');
    expect(storeKt).toContain('KEY_USER_ACCESS_TOKEN_ENC');
  });

  test('3. acknowledgeEmergencyWithDetails distinguishes PENDING_SYNC offline queue from SYNCED backend confirmation', async () => {
    await PendingAckQueueService.clearForUser('usr-p6b-1');
    const svc = new DeviceCommunicationService();

    // Force Supabase update + RPC to fail as offline network error
    (supabase.from as jest.Mock).mockReturnValue({
      update: jest.fn().mockReturnValue({
        eq: jest.fn().mockResolvedValue({ error: { message: 'Network request failed' } }),
      }),
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      maybeSingle: jest.fn().mockResolvedValue({ data: null, error: { message: 'Network request failed' } }),
    });

    const res = await svc.acknowledgeEmergencyWithDetails('emg_offline_p6b', 'WSG-P6B');
    expect(res.ok).toBe(true);
    expect(res.syncStatus).toBe('PENDING_SYNC');
    expect((await PendingAckQueueService.getQueue('usr-p6b-1')).length).toBe(1);
  });
});
