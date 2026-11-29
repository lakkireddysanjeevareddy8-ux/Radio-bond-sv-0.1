/**
 * Secure Token Storage for WSG-01 Device Pairing Tokens.
 * Uses `expo-secure-store` to ensure pairing credentials are encrypted in
 * iOS Keychain and Android Keystore, and never placed into plain AsyncStorage.
 */

import * as SecureStore from 'expo-secure-store';
import { logger } from './logger';
import { supabase } from '../services/supabaseClient';

const TOKEN_KEY_PREFIX = 'wsg_pair_token_';

// In-memory fallback if SecureStore is not supported in runtime
const memoryFallback = new Map<string, string>();

function sanitizeKey(deviceId: string): string {
  const safeId = deviceId.replace(/[^a-zA-Z0-9_.-]/g, '_');
  return `${TOKEN_KEY_PREFIX}${safeId}`;
}

export const SecureTokenStorage = {
  /**
   * Saves the pairing token for a specific device in hardware-backed secure storage.
   * Isolates tokens per deviceId and specific device aliases (e.g. MAC address, advertisement UUID).
   * If an authenticated owner is logged in, optionally backs up token to owner's private device record
   * for pairing recovery across phone replacements and app reinstallations.
   * Diagnostic logs report token presence and length only, never the actual token.
   */
  async saveDeviceToken(deviceId: string, token: string, aliases?: string[], syncToCloud = true): Promise<void> {
    const cleanToken = (token || '').trim();
    if (!cleanToken || !deviceId) return;

    // Strict device isolation: only associate with this specific deviceId and its specific hardware aliases
    const ids = Array.from(
      new Set(
        [deviceId, ...(aliases || [])]
          .filter((id): id is string => Boolean(id && id.trim().length > 0))
      )
    );
    
    for (const id of ids) {
      const key = sanitizeKey(id);
      try {
        const isAvailable = await SecureStore.isAvailableAsync().catch(() => false);
        if (isAvailable) {
          await SecureStore.setItemAsync(key, cleanToken, {
            keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
          });
        } else {
          memoryFallback.set(key, cleanToken);
        }
        logger.info('SECURE_STORE', `Saved pairing token for device: ${id}`, {
          deviceId: id,
          tokenPresent: true,
          tokenLength: cleanToken.length,
        });
      } catch (err: any) {
        logger.error('SECURE_STORE', `Failed to write token to SecureStore for ${id}, falling back to memory`, logger.serializeError(err));
        memoryFallback.set(key, cleanToken);
      }
    }

    // Cloud pairing recovery backup: sync token to owner's device record in Supabase
    if (syncToCloud) {
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (user) {
          await supabase
            .from('devices')
            .update({ device_token: cleanToken })
            .eq('id', deviceId)
            .eq('owner_user_id', user.id);
        }
      } catch {
        // Non-blocking background sync
      }
    }
  },

  /**
   * Retrieves the pairing token for a specific device from secure storage.
   * Diagnostic logs report token presence and length only, never the actual token.
   * Returns null if not found.
   */
  async getDeviceToken(deviceId: string, fallbackIds?: (string | undefined | null)[]): Promise<string | null> {
    if (!deviceId) return null;

    const candidateIds = Array.from(
      new Set(
        [deviceId, ...(fallbackIds || [])]
          .filter((id): id is string => Boolean(id && id.trim().length > 0))
      )
    );

    for (const id of candidateIds) {
      const key = sanitizeKey(id);
      try {
        const isAvailable = await SecureStore.isAvailableAsync().catch(() => false);
        if (isAvailable) {
          const token = await SecureStore.getItemAsync(key);
          if (token && token.trim().length > 0) {
            const cleanToken = token.trim();
            logger.info('SECURE_STORE', `Retrieved pairing token for device: ${id}`, {
              deviceId: id,
              tokenPresent: true,
              tokenLength: cleanToken.length,
            });
            return cleanToken;
          }
        }
        const memToken = memoryFallback.get(key);
        if (memToken && memToken.trim().length > 0) {
          const cleanToken = memToken.trim();
          logger.info('SECURE_STORE', `Retrieved pairing token from memory fallback for device: ${id}`, {
            deviceId: id,
            tokenPresent: true,
            tokenLength: cleanToken.length,
          });
          return cleanToken;
        }
      } catch (err: any) {
        logger.error('SECURE_STORE', `Failed to read token from SecureStore for ${id}`, logger.serializeError(err));
        const memToken = memoryFallback.get(key);
        if (memToken && memToken.trim().length > 0) return memToken.trim();
      }
    }

    // Attempt cloud pairing recovery if authenticated owner has this device registered
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        // Query by any candidate ID in user's registered devices
        const { data: devRows } = await supabase
          .from('devices')
          .select('id, device_token')
          .in('id', candidateIds)
          .eq('owner_user_id', user.id);

        const matchedRow = devRows?.find((r: any) => r?.device_token && r.device_token.trim().length > 0);
        if (matchedRow?.device_token) {
          const recovered = matchedRow.device_token.trim();
          await this.saveDeviceToken(deviceId, recovered, fallbackIds?.filter(Boolean) as string[], false);
          logger.info('SECURE_STORE', `Recovered pairing token from cloud for device: ${deviceId}`, {
            deviceId,
            matchedRecordId: matchedRow.id,
            tokenPresent: true,
            tokenLength: recovered.length,
          });
          return recovered;
        }
      }
    } catch {
      // Non-blocking recovery attempt
    }

    logger.info('SECURE_STORE', `No pairing token found for ${deviceId}`, {
      deviceId,
      tokenPresent: false,
      tokenLength: 0,
      candidatesChecked: candidateIds.length,
    });
    return null;
  },

  /**
   * Deletes the stored pairing token for a specific device and its hardware aliases.
   */
  async removeDeviceToken(deviceId: string, aliases?: (string | undefined | null)[]): Promise<void> {
    const candidateIds = Array.from(
      new Set(
        [deviceId, ...(aliases || [])]
          .filter((id): id is string => Boolean(id && id.trim().length > 0))
      )
    );

    for (const id of candidateIds) {
      const key = sanitizeKey(id);
      try {
        const isAvailable = await SecureStore.isAvailableAsync().catch(() => false);
        if (isAvailable) {
          await SecureStore.deleteItemAsync(key);
        }
        memoryFallback.delete(key);
        logger.info('SECURE_STORE', `Removed pairing token for device: ${id}`);
      } catch (err: any) {
        logger.error('SECURE_STORE', `Failed to delete token from SecureStore for ${id}`, logger.serializeError(err));
        memoryFallback.delete(key);
      }
    }
  },

  /**
   * Restores pairing tokens from the authenticated owner's secure account records.
   * Enables seamless pairing recovery on phone replacement or fresh app reinstallation.
   */
  async syncOwnerDeviceTokens(): Promise<number> {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return 0;

      const { data: ownedDevices, error } = await supabase
        .from('devices')
        .select('id, device_token')
        .eq('owner_user_id', user.id);

      if (error || !ownedDevices || ownedDevices.length === 0) return 0;

      let restoredCount = 0;
      for (const dev of ownedDevices) {
        if (dev.id && dev.device_token && dev.device_token.trim().length > 0) {
          await this.saveDeviceToken(dev.id, dev.device_token.trim(), undefined, false);
          restoredCount++;
        }
      }
      logger.info('SECURE_STORE', `Synced ${restoredCount} device pairing tokens from owner account`);
      return restoredCount;
    } catch (err: any) {
      logger.warn('SECURE_STORE', `Could not sync owner device tokens: ${err?.message}`);
      return 0;
    }
  },

  /**
   * Checks whether a pairing token exists for the given device.
   */
  async hasDeviceToken(deviceId: string, fallbackIds?: (string | undefined | null)[]): Promise<boolean> {
    const token = await this.getDeviceToken(deviceId, fallbackIds);
    return Boolean(token && token.length > 0);
  },
};

