import { TextStyle, Platform, ViewStyle } from 'react-native';

export const TOUCH_TARGET = 48;

export type ThemeMode = 'light' | 'dark';

export interface WsgPalette {
  mode: ThemeMode;
  navy: string;
  navyElevated: string;
  background: string;
  surface: string;
  surfaceAlt: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  border: string;

  // Semantic Status Colors (Solid)
  safe: string;
  warning: string;
  emergency: string;
  offline: string;
  info: string;

  // Soft Status Tints with WCAG-Verified Readable Text
  safeSoft: string;
  safeText: string;
  warningSoft: string;
  warningText: string;
  emergencySoft: string;
  emergencyText: string;
  infoSoft: string;
  infoText: string;
  offlineSoft: string;
  offlineText: string;

  // Primary WSG Brand (Deep Navy + Teal Accent)
  primary: string;
  primaryDark: string;
  primarySoft: string;
  primaryText: string;
}

export const lightPalette: WsgPalette = {
  mode: 'light',
  navy: '#0F172A',
  navyElevated: '#1E293B',
  background: '#F4F7FA',
  surface: '#FFFFFF',
  surfaceAlt: '#EEF3F8',
  textPrimary: '#0F172A',
  textSecondary: '#475569',
  textMuted: '#64748B',
  border: '#CBD5E1',

  safe: '#0D9488', // Teal monitoring operational indicator
  warning: '#D97706', // Amber degraded/limited indicator
  emergency: '#DC2626', // High-urgency red reserved for emergencies/critical failures
  offline: '#64748B',
  info: '#0284C7',

  safeSoft: '#CCFBF1',
  safeText: '#115E59',
  warningSoft: '#FEF3C7',
  warningText: '#78350F',
  emergencySoft: '#FEE2E2',
  emergencyText: '#7F1D1D',
  infoSoft: '#E0F2FE',
  infoText: '#075985',
  offlineSoft: '#E2E8F0',
  offlineText: '#334155',

  primary: '#0F766E', // Deep Teal Primary (contrast >= 5.3:1 on #FFFFFF)
  primaryDark: '#0F172A', // Deep Navy Header / Primary Ink
  primarySoft: '#CCFBF1',
  primaryText: '#115E59',
};

export const darkPalette: WsgPalette = {
  mode: 'dark',
  navy: '#060D1A',
  navyElevated: '#0F172A',
  background: '#060D1A',
  surface: '#0F172A',
  surfaceAlt: '#1E293B',
  textPrimary: '#F8FAFC',
  textSecondary: '#CBD5E1',
  textMuted: '#94A3B8',
  border: '#334155',

  safe: '#14B8A6',
  warning: '#F59E0B',
  emergency: '#EF4444',
  offline: '#94A3B8',
  info: '#38BDF8',

  safeSoft: '#042F2E',
  safeText: '#99F6E4',
  warningSoft: '#451A03',
  warningText: '#FDE68A',
  emergencySoft: '#450A0A',
  emergencyText: '#FECACA',
  infoSoft: '#082F49',
  infoText: '#BAE6FD',
  offlineSoft: '#1E293B',
  offlineText: '#CBD5E1',

  primary: '#14B8A6',
  primaryDark: '#5EEAD4',
  primarySoft: '#042F2E',
  primaryText: '#99F6E4',
};

export const colors = lightPalette;

export const getThemePalette = (mode: ThemeMode = 'light'): WsgPalette =>
  mode === 'dark' ? darkPalette : lightPalette;

export const WCAG_CONTRAST_TARGETS = {
  AA_NORMAL_TEXT: 4.5,
  AA_LARGE_TEXT_OR_UI: 3.0,
};

export const spacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 48,
};

export const borderRadius = {
  sm: 4,
  md: 8,
  lg: 16,
  xl: 24,
  full: 9999,
};

export const shadows = {
  sm: Platform.select<ViewStyle>({
    web: { boxShadow: '0 1px 2px 0 rgba(15, 23, 42, 0.06)' } as any,
    default: {
      shadowColor: '#0F172A',
      shadowOffset: { width: 0, height: 1 },
      shadowOpacity: 0.06,
      shadowRadius: 2,
      elevation: 1,
    },
  }) || {},
  md: Platform.select<ViewStyle>({
    web: { boxShadow: '0 4px 6px -1px rgba(15, 23, 42, 0.08), 0 2px 4px -2px rgba(15, 23, 42, 0.05)' } as any,
    default: {
      shadowColor: '#0F172A',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.08,
      shadowRadius: 6,
      elevation: 3,
    },
  }) || {},
  lg: Platform.select<ViewStyle>({
    web: { boxShadow: '0 10px 15px -3px rgba(15, 23, 42, 0.1), 0 4px 6px -4px rgba(15, 23, 42, 0.05)' } as any,
    default: {
      shadowColor: '#0F172A',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.12,
      shadowRadius: 10,
      elevation: 5,
    },
  }) || {},
};

export const typography = {
  display: { fontSize: 32, fontWeight: '700' as TextStyle['fontWeight'], letterSpacing: -0.5 },
  h1: { fontSize: 32, fontWeight: '700' as TextStyle['fontWeight'] },
  h2: { fontSize: 24, fontWeight: '700' as TextStyle['fontWeight'] },
  h3: { fontSize: 20, fontWeight: '600' as TextStyle['fontWeight'] },
  body1: { fontSize: 16, fontWeight: '400' as TextStyle['fontWeight'] },
  body2: { fontSize: 14, fontWeight: '400' as TextStyle['fontWeight'] },
  label: { fontSize: 13, fontWeight: '600' as TextStyle['fontWeight'] },
  caption: { fontSize: 12, fontWeight: '400' as TextStyle['fontWeight'] },
};

export type Tone = 'safe' | 'warning' | 'emergency' | 'info' | 'offline' | 'primary' | 'neutral';

export interface ToneColorSet {
  solid: string;
  bg: string;
  text: string;
  border: string;
  icon: string;
}

export const toneColors = (tone: Tone, mode: ThemeMode = 'light'): ToneColorSet => {
  const pal = getThemePalette(mode);
  const isDark = mode === 'dark';
  switch (tone) {
    case 'safe':
      return {
        solid: pal.safe,
        bg: pal.safeSoft,
        text: pal.safeText,
        border: isDark ? '#115E59' : '#5EEAD4',
        icon: isDark ? '#2DD4BF' : '#0F766E',
      };
    case 'warning':
      return {
        solid: pal.warning,
        bg: pal.warningSoft,
        text: pal.warningText,
        border: isDark ? '#B45309' : '#FCD34D',
        icon: isDark ? '#FBBF24' : '#B45309',
      };
    case 'emergency':
      return {
        solid: pal.emergency,
        bg: pal.emergencySoft,
        text: pal.emergencyText,
        border: isDark ? '#B91C1C' : '#FCA5A5',
        icon: isDark ? '#F87171' : '#DC2626',
      };
    case 'info':
      return {
        solid: pal.info,
        bg: pal.infoSoft,
        text: pal.infoText,
        border: isDark ? '#0369A1' : '#7DD3FC',
        icon: isDark ? '#38BDF8' : '#0284C7',
      };
    case 'primary':
      return {
        solid: pal.primary,
        bg: pal.primarySoft,
        text: pal.primaryText,
        border: isDark ? '#0F766E' : '#5EEAD4',
        icon: pal.primaryDark,
      };
    case 'offline':
      return {
        solid: pal.offline,
        bg: pal.offlineSoft,
        text: pal.offlineText,
        border: isDark ? '#334155' : '#CBD5E1',
        icon: isDark ? '#94A3B8' : '#475569',
      };
    case 'neutral':
    default:
      return {
        solid: pal.textSecondary,
        bg: pal.surfaceAlt,
        text: pal.textPrimary,
        border: pal.border,
        icon: pal.textSecondary,
      };
  }
};
