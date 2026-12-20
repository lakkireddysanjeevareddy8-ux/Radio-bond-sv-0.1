import { AccessibilityInfo, PixelRatio, useColorScheme } from 'react-native';
import { ThemeMode, WsgPalette, getThemePalette } from './theme';

/**
 * Computes normalized luminance & WCAG 2.2 contrast ratio for hex colors (#RRGGBB)
 * so our light & dark palettes can be verified automatically in tests.
 */
export function getRelativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return 0;
  const rgb = [0, 2, 4].map((offset) => {
    const channel = parseInt(clean.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

export function computeContrastRatio(foregroundHex: string, backgroundHex: string): number {
  const l1 = getRelativeLuminance(foregroundHex);
  const l2 = getRelativeLuminance(backgroundHex);
  const brighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Number(((brighter + 0.05) / (darker + 0.05)).toFixed(2));
}

export function getAccessibleFontScale(largeTextOverride: boolean = false): number {
  try {
    const osScale = typeof PixelRatio?.getFontScale === 'function' ? PixelRatio.getFontScale() : 1;
    const base = largeTextOverride ? Math.max(1.2, osScale) : osScale;
    return Math.min(1.6, Math.max(1.0, base));
  } catch {
    return largeTextOverride ? 1.2 : 1.0;
  }
}

export async function isReduceMotionPreferred(userOverride: boolean = false): Promise<boolean> {
  if (userOverride) return true;
  try {
    if (typeof AccessibilityInfo?.isReduceMotionEnabled === 'function') {
      return Boolean(await AccessibilityInfo.isReduceMotionEnabled());
    }
  } catch {}
  return false;
}

export function resolveEffectiveTheme(
  preference: 'light' | 'dark' | 'system' = 'light',
  systemScheme?: 'light' | 'dark' | 'unspecified' | null
): ThemeMode {
  if (preference === 'dark') return 'dark';
  if (preference === 'light') return 'light';
  return systemScheme === 'dark' ? 'dark' : 'light';
}

export function useWsgTheme(): WsgPalette {
  const systemScheme = useColorScheme();
  try {
    const { useAppStore } = require('../store/useAppStore');
    const pref = useAppStore((s: any) => s.themePreference || 'light');
    return getThemePalette(resolveEffectiveTheme(pref, systemScheme));
  } catch {
    return getThemePalette('light');
  }
}
