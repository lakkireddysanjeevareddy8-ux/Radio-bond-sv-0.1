import { AppState, AppStateStatus, Platform, Linking, Alert } from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { logger } from '../utils/logger';

export type AuthCapability = {
  hasHardware: boolean;
  isEnrolled: boolean;
  supportedTypes: LocalAuthentication.AuthenticationType[];
  canAuthenticate: boolean;
};

class BiometricAuthServiceClass {
  private isUnlocked: boolean = false;
  private unlockTimestamp: number = 0;
  private readonly SESSION_TIMEOUT_MS = 60 * 1000; // 60 seconds strict banking-style timeout
  private lockListeners: Set<(isLocked: boolean) => void> = new Set();
  private sessionTimer: any = null;

  constructor() {
    this.initAppStateListener();
  }

  private initAppStateListener(): void {
    AppState.addEventListener('change', (nextState: AppStateStatus) => {
      if (nextState === 'background' || nextState === 'inactive') {
        logger.info('AUTH', 'App entered background/inactive: automatically locking settings');
        this.lockSettings();
      }
    });
  }

  /**
   * Check whether device supports biometrics or device PIN/passcode.
   */
  public async checkAuthCapability(): Promise<AuthCapability> {
    try {
      const hasHardware = await LocalAuthentication.hasHardwareAsync();
      const isEnrolled = await LocalAuthentication.isEnrolledAsync();
      const supportedTypes = await LocalAuthentication.supportedAuthenticationTypesAsync();
      const canAuthenticate = hasHardware && isEnrolled;

      return {
        hasHardware,
        isEnrolled,
        supportedTypes,
        canAuthenticate,
      };
    } catch (e: any) {
      logger.warn('AUTH', 'Error inspecting biometric hardware capability', e);
      return {
        hasHardware: false,
        isEnrolled: false,
        supportedTypes: [],
        canAuthenticate: false,
      };
    }
  }

  /**
   * Trigger native biometric / device PIN prompt.
   * Returns true if authenticated, false otherwise.
   */
  public async authenticateToEditSettings(): Promise<{ success: boolean; error?: string }> {
    // If session is still valid within the 60s window, allow immediately
    if (this.isSessionActive()) {
      this.refreshSessionTimer();
      return { success: true };
    }

    const capability = await this.checkAuthCapability();

    if (!capability.canAuthenticate) {
      // Explain how to configure security in phone settings
      return {
        success: false,
        error: !capability.hasHardware
          ? 'NO_HARDWARE'
          : 'NOT_ENROLLED',
      };
    }

    try {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: 'Unlock Safety Settings',
        cancelLabel: 'Cancel',
        disableDeviceFallback: false, // Fall back to device PIN, pattern or password!
        fallbackLabel: 'Use Device PIN / Password',
      });

      if (result.success) {
        this.isUnlocked = true;
        this.unlockTimestamp = Date.now();
        this.refreshSessionTimer();
        this.notifyLockListeners(false);
        logger.info('AUTH', 'Settings successfully unlocked via biometric/device credential');
        return { success: true };
      }

      this.lockSettings();
      return { success: false, error: result.error || 'AUTH_CANCELLED' };
    } catch (err: any) {
      logger.error('AUTH', 'Authentication failed with error', err);
      this.lockSettings();
      return { success: false, error: err.message || 'AUTH_FAILED' };
    }
  }

  /**
   * Check if current session is active and not expired.
   */
  public isSessionActive(): boolean {
    if (!this.isUnlocked) return false;
    const elapsed = Date.now() - this.unlockTimestamp;
    if (elapsed > this.SESSION_TIMEOUT_MS) {
      this.lockSettings();
      return false;
    }
    return true;
  }

  private refreshSessionTimer(): void {
    if (this.sessionTimer) {
      clearTimeout(this.sessionTimer);
    }
    this.sessionTimer = setTimeout(() => {
      logger.info('AUTH', 'Settings authentication session expired (60s). Relocking settings.');
      this.lockSettings();
    }, this.SESSION_TIMEOUT_MS);
  }

  /**
   * Immediately lock settings.
   */
  public lockSettings(): void {
    if (!this.isUnlocked) return;
    this.isUnlocked = false;
    this.unlockTimestamp = 0;
    if (this.sessionTimer) {
      clearTimeout(this.sessionTimer);
      this.sessionTimer = null;
    }
    this.notifyLockListeners(true);
    logger.info('AUTH', 'Settings locked');
  }

  public addLockListener(listener: (isLocked: boolean) => void): () => void {
    this.lockListeners.add(listener);
    return () => {
      this.lockListeners.delete(listener);
    };
  }

  private notifyLockListeners(isLocked: boolean): void {
    this.lockListeners.forEach((fn) => {
      try {
        fn(isLocked);
      } catch {}
    });
  }

  /**
   * Direct link to device security settings if not enrolled.
   */
  public openSecuritySettings(): void {
    if (Platform.OS === 'ios') {
      Linking.openURL('App-Prefs:root=TOUCHID_PASSCODE').catch(() => {
        Linking.openSettings();
      });
    } else {
      Linking.sendIntent('android.settings.SECURITY_SETTINGS').catch(() => {
        Linking.openSettings();
      });
    }
  }
}

export const BiometricAuthService = new BiometricAuthServiceClass();
