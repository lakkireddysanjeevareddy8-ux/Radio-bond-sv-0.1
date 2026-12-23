import Constants from 'expo-constants';
import { Platform } from 'react-native';

export const APP_VERSION =
  Constants.expoConfig?.version ||
  (Constants as any)?.manifest2?.extra?.expoClient?.version ||
  '1.0.1';

export const APP_BUILD_NUMBER =
  Constants.expoConfig?.android?.versionCode ||
  (Constants as any)?.expoConfig?.ios?.buildNumber ||
  12;

export const APP_VERSION_STRING = `v${APP_VERSION} (Build ${APP_BUILD_NUMBER})`;

const rawSupabaseUrl = (process.env.EXPO_PUBLIC_SUPABASE_URL || '').trim();
let supabaseHost = 'UNCONFIGURED';
let backendEnv: 'staging' | 'production' | 'custom' | 'unconfigured' = 'unconfigured';
if (rawSupabaseUrl) {
  try {
    supabaseHost = new URL(rawSupabaseUrl).host;
  } catch {
    supabaseHost = rawSupabaseUrl;
  }
  if (supabaseHost.includes('nygtmrtanrdczvaponvf')) {
    backendEnv = 'staging';
  } else if (supabaseHost.includes('xobasrolmpmvrnjcikcq')) {
    backendEnv = 'production';
  } else {
    backendEnv = 'custom';
  }
}

export const BACKEND_ENVIRONMENT_INFO = {
  supabaseUrl: rawSupabaseUrl || 'UNCONFIGURED',
  supabaseHost,
  environment: backendEnv,
  build: APP_BUILD_NUMBER,
  versionString: APP_VERSION_STRING,
};

export const APP_DETAILS = {
  name: 'Washroom Safety Guardian',
  shortName: 'WSG-01',
  version: APP_VERSION,
  build: APP_BUILD_NUMBER,
  versionString: APP_VERSION_STRING,
  platform: Platform.OS,
  releaseType: 'Standalone APK',
  backendEnvironment: backendEnv,
  supabaseHost,
};
