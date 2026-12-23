declare const require: any;
declare const __dirname: string;
const fs = require('fs');
const path = require('path');

jest.mock('expo-notifications', () => ({
  getPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  requestPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  getExpoPushTokenAsync: jest.fn(async () => ({ data: 'ExponentPushToken[build11-test-token]' })),
  scheduleNotificationAsync: jest.fn(async () => 'notif-id-1'),
}));

jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: { id: 'usr-b11-1' } }, error: null })),
    },
    from: jest.fn(() => ({
      upsert: jest.fn(async () => ({ error: null })),
      update: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
    })),
    rpc: jest.fn(async () => ({ data: { deactivated_device_push_tokens: 1 }, error: null })),
  },
}));

import { EmergencyPushService } from '../EmergencyPushService';
import { classifySignInOtpError } from '../../utils/authErrorUtils';

describe('Phase 12 Build 11 — Firebase FCM V1 & Push Ticket Diagnostics', () => {
  test('1. Validates google-services.json project_id and Android package', () => {
    const EmergencyPushClass = (EmergencyPushService as any).constructor;
    const valid = EmergencyPushClass.validateGoogleServicesConfig({
      project_info: { project_id: 'project-1a27bcbf-5ccc-437c-977' },
      client: [{ client_info: { android_client_info: { package_name: 'com.sanjuamazing.app' } } }],
    });
    expect(valid.valid).toBe(true);

    const wrongPkg = EmergencyPushClass.validateGoogleServicesConfig({
      project_info: { project_id: 'project-1a27bcbf-5ccc-437c-977' },
      client: [{ client_info: { android_client_info: { package_name: 'com.wrong.app' } } }],
    });
    expect(wrongPkg.valid).toBe(false);
  });

  test('2. Fetches Expo push receipts and deactivates DeviceNotRegistered tokens', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        data: {
          'tkt-ok': { status: 'ok' },
          'tkt-bad': { status: 'error', details: { error: 'DeviceNotRegistered' } },
        },
      }),
    })) as any;

    const deactSpy = jest
      .spyOn(EmergencyPushService, 'unregisterInvalidOrExpiredToken')
      .mockResolvedValue({ success: true, deactivatedCount: 1 });
    const res = await EmergencyPushService.fetchExpoPushReceipts(
      ['tkt-ok', 'tkt-bad'],
      { 'tkt-bad': 'ExponentPushToken[stale-token]' }
    );
    expect(res.checked).toBe(2);
    expect(res.errors).toEqual([{ ticketId: 'tkt-bad', error: 'DeviceNotRegistered' }]);
    expect(deactSpy).toHaveBeenCalledWith('ExponentPushToken[stale-token]', 'DeviceNotRegistered');
    expect(EmergencyPushService.getPushTicketDiagnostics().length).toBeGreaterThanOrEqual(2);

    deactSpy.mockRestore();
    globalThis.fetch = origFetch;
  });

  test('3. Android versionCode is incremented to 11 and CI supplies GOOGLE_SERVICES_JSON_BASE64', () => {
    const appJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../app.json'), 'utf8'));
    expect(appJson.expo.android.versionCode).toBeGreaterThanOrEqual(11);
    expect(appJson.expo.android.package).toBe('com.sanjuamazing.app');
    expect(appJson.expo.extra.eas.projectId).toBe('e138e27e-ca73-416e-a6e8-49f4e1a1ebdf');

    const ciYaml = fs.readFileSync(
      path.resolve(__dirname, '../../../../.github/workflows/backend-security-ci.yml'),
      'utf8'
    );
    expect(ciYaml).toContain('GOOGLE_SERVICES_JSON_BASE64');
  });

  test('4. classifySignInOtpError never masks API key or SMTP errors as invalid email', () => {
    expect(classifySignInOtpError({ message: 'Invalid API key', status: 401 })).toContain('API key');
    expect(classifySignInOtpError({ message: 'Error sending confirmation email', status: 500 })).toContain('SMTP');
    expect(classifySignInOtpError({ message: 'Email rate limit exceeded', status: 429 })).toContain('Too many requests');
    expect(classifySignInOtpError({ message: 'Unable to validate email address: invalid format', status: 400 })).toBe(
      'Please enter a valid email address.'
    );
  });
});
