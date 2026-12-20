jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: { id: 'usr-p9-1', email: 'owner@wsg.test' } }, error: null })),
      getSession: jest.fn(async () => ({ data: { session: { access_token: 'jwt-p9', expires_at: 9999999999 } }, error: null })),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
      signOut: jest.fn(async () => ({ error: null })),
    },
    rpc: jest.fn(async () => ({ data: { success: true }, error: null })),
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
    })),
  },
}));

declare const __dirname: string;
const fs = require('fs');
const path = require('path');

import {
  lightPalette,
  darkPalette,
  getThemePalette,
  toneColors,
  TOUCH_TARGET,
  WCAG_CONTRAST_TARGETS,
} from '../../utils/theme';
import {
  computeContrastRatio,
  getAccessibleFontScale,
  resolveEffectiveTheme,
} from '../../utils/accessibility';
import { useAppStore } from '../../store/useAppStore';

describe('Phase 9: Commercial Navy & Teal Design System, Accessibility & Screen Redesign', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  test('1. Original Navy + Teal Light and Dark themes meet WCAG 2.2 AA text contrast targets', () => {
    expect(TOUCH_TARGET).toBeGreaterThanOrEqual(48);
    expect(lightPalette.navy).toBe('#0F172A');
    expect(lightPalette.primary).toBe('#0F766E');

    // Light palette normal text contrast >= 4.5:1
    expect(computeContrastRatio(lightPalette.textPrimary, lightPalette.surface)).toBeGreaterThanOrEqual(
      WCAG_CONTRAST_TARGETS.AA_NORMAL_TEXT
    );
    expect(computeContrastRatio(lightPalette.textSecondary, lightPalette.surface)).toBeGreaterThanOrEqual(
      WCAG_CONTRAST_TARGETS.AA_NORMAL_TEXT
    );
    expect(computeContrastRatio('#FFFFFF', lightPalette.primary)).toBeGreaterThanOrEqual(
      WCAG_CONTRAST_TARGETS.AA_NORMAL_TEXT
    );
    expect(computeContrastRatio('#FFFFFF', lightPalette.emergency)).toBeGreaterThanOrEqual(
      WCAG_CONTRAST_TARGETS.AA_NORMAL_TEXT
    );

    // Dark palette normal text contrast >= 4.5:1
    expect(computeContrastRatio(darkPalette.textPrimary, darkPalette.surface)).toBeGreaterThanOrEqual(
      WCAG_CONTRAST_TARGETS.AA_NORMAL_TEXT
    );
    expect(computeContrastRatio(darkPalette.textSecondary, darkPalette.surface)).toBeGreaterThanOrEqual(
      WCAG_CONTRAST_TARGETS.AA_NORMAL_TEXT
    );

    // Semantic soft status badges pass >= 4.5:1 in BOTH light and dark themes
    (['safe', 'warning', 'emergency', 'info', 'offline'] as const).forEach((tone) => {
      const lt = toneColors(tone, 'light');
      const dk = toneColors(tone, 'dark');
      expect(computeContrastRatio(lt.text, lt.bg)).toBeGreaterThanOrEqual(WCAG_CONTRAST_TARGETS.AA_NORMAL_TEXT);
      expect(computeContrastRatio(dk.text, dk.bg)).toBeGreaterThanOrEqual(WCAG_CONTRAST_TARGETS.AA_NORMAL_TEXT);
    });

    expect(getThemePalette('dark').background).toBe('#060D1A');
    expect(resolveEffectiveTheme('system', 'dark')).toBe('dark');
    expect(resolveEffectiveTheme('system', 'light')).toBe('light');
  });

  test('2. Store manages theme, reduced motion, enlarged text & resumable onboarding preferences safely', () => {
    const store = useAppStore.getState();
    store.setThemePreference('dark');
    store.setReducedMotionEnabled(true);
    store.setLargeTextEnabled(true);
    store.setOnboardingStepCompleted('pairing', true);

    const updated = useAppStore.getState();
    expect(updated.themePreference).toBe('dark');
    expect(updated.reducedMotionEnabled).toBe(true);
    expect(updated.largeTextEnabled).toBe(true);
    expect(updated.onboardingChecklist.pairing).toBe(true);

    expect(getAccessibleFontScale(true)).toBeGreaterThanOrEqual(1.2);
    expect(getAccessibleFontScale(false)).toBeGreaterThanOrEqual(1.0);
  });

  test('3. SafetyStatusCard never implies medical safety on clear monitoring state and supports non-color tags', () => {
    const repoRoot = fs.existsSync(path.resolve(process.cwd(), 'app/src/components/SafetyStatusCard.tsx'))
      ? process.cwd()
      : path.resolve(process.cwd(), '..');
    const cardSrc = fs.readFileSync(path.join(repoRoot, 'app/src/components/SafetyStatusCard.tsx'), 'utf8');

    expect(cardSrc).not.toContain("title = 'All clear'");
    expect(cardSrc).toContain('Monitoring Active — Area Clear');
    expect(cardSrc).toContain('monitors activity, not medical vitals');
    expect(cardSrc).toContain('readinessTag');
    expect(cardSrc).toContain('OPERATIONAL');
    expect(cardSrc).toContain('LIMITED');
    expect(cardSrc).toContain('OFFLINE');
    expect(cardSrc).toContain('UNKNOWN / STALE');
  });

  test('4. EmergencyScreen honors reducedMotionEnabled & distinguishes local mute vs ack vs physical resolution', () => {
    const repoRoot = fs.existsSync(path.resolve(process.cwd(), 'app/src/screens/EmergencyScreen.tsx'))
      ? process.cwd()
      : path.resolve(process.cwd(), '..');
    const emgSrc = fs.readFileSync(path.join(repoRoot, 'app/src/screens/EmergencyScreen.tsx'), 'utf8');

    expect(emgSrc).toContain('isReduceMotionPreferred(reducedMotionEnabled)');
    expect(emgSrc).toContain('Mute silences only your phone; Acknowledge notifies caregivers; Resolve requires confirming physical safety');
    expect(emgSrc).toContain('accessibilityRole="button"');
  });

  test('5. EventsScreen uses paginated FlatList, Date/Device/Type filters, offline sync pills & error retry', () => {
    const repoRoot = fs.existsSync(path.resolve(process.cwd(), 'app/src/screens/EventsScreen.tsx'))
      ? process.cwd()
      : path.resolve(process.cwd(), '..');
    const evSrc = fs.readFileSync(path.join(repoRoot, 'app/src/screens/EventsScreen.tsx'), 'utf8');

    expect(evSrc).toContain('<FlatList');
    expect(evSrc).toContain('PAGE_SIZE = 15');
    expect(evSrc).toContain('Load more');
    expect(evSrc).toContain('All Dates');
    expect(evSrc).toContain('PendingEmergencyQueueService.getQueue()');
    expect(evSrc).toContain('Pending Sync');
    expect(evSrc).toContain('Retry loading events');
  });

  test('6. Guided 9-step onboarding resumability, Settings storage-scope clarity & Demo NIDHI-PRAYAS isolation', () => {
    const repoRoot = fs.existsSync(path.resolve(process.cwd(), 'app/src/screens/SafetySetupScreen.tsx'))
      ? process.cwd()
      : path.resolve(process.cwd(), '..');
    const setupSrc = fs.readFileSync(path.join(repoRoot, 'app/src/screens/SafetySetupScreen.tsx'), 'utf8');
    const settingsSrc = fs.readFileSync(path.join(repoRoot, 'app/src/screens/SettingsScreen.tsx'), 'utf8');
    const demoSrc = fs.readFileSync(path.join(repoRoot, 'app/src/screens/DemoScreen.tsx'), 'utf8');
    const dashboardSrc = fs.readFileSync(path.join(repoRoot, 'app/src/screens/DashboardScreen.tsx'), 'utf8');

    expect(setupSrc).toContain('Guided WSG-01 Setup Checklist (Resumable)');
    expect(setupSrc).toContain('setOnboardingStepCompleted');
    expect(settingsSrc).toContain('Display & accessibility');
    expect(settingsSrc).toContain('Setting Storage Scope Guide');
    expect(settingsSrc).toContain('Reduce Emergency Pulse Motion');
    expect(demoSrc).toContain('ISOLATED DEMONSTRATION MODE (NIDHI-PRAYAS SAMPLE TELEMETRY)');
    expect(demoSrc).toContain('never broadcast real caregiver emergencies');
    expect(dashboardSrc).toContain('useWsgTheme()');
  });
});
