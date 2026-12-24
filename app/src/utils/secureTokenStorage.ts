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

    // Cloud device ownership + secret registration via verified register_paired_device_atomic RPC
    if (syncToCloud) {
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (user) {
          const proofTarget = aliases?.[0] || deviceId;
          const { error: rpcError } = await supabase.rpc('register_paired_device_atomic', {
            p_device_id: deviceId,
            p_raw_token: cleanToken,
            p_claim_proof: `ble:${proofTarget}:${cleanToken.slice(0, 8)}`,
          });
          if (rpcError) {
            logger.warn('SECURE_STORE', `Could not sync device credential to vault for ${deviceId}: ${rpcError.message}`);
          }
        }
      } catch (syncErr: any) {
        logger.warn('SECURE_STORE', `Device credential vault sync skipped/offline: ${syncErr?.message || 'error'}`);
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

    // Attempt cloud pairing recovery ONLY via owner-verified RPC (caregivers & unclaimed access denied server-side)
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        for (const candidateId of candidateIds) {
          const { data: recoveredRaw, error: rpcErr } = await supabase.rpc('get_owner_device_secret', {
            p_device_id: candidateId,
          });

          if (rpcErr) {
            const msg = String(rpcErr.message || '');
            if (msg.includes('FORBIDDEN') || msg.includes('UNAUTHORIZED')) {
              logger.warn('SECURE_STORE', `Credential recovery blocked by server authorization for ${candidateId}`);
              break;
            }
            continue;
          }

          if (typeof recoveredRaw === 'string' && recoveredRaw.trim().length > 0) {
            const recovered = recoveredRaw.trim();
            await this.saveDeviceToken(deviceId, recovered, fallbackIds?.filter(Boolean) as string[], false);
            logger.info('SECURE_STORE', `Recovered pairing token from owner vault for device: ${deviceId}`, {
              deviceId,
              matchedRecordId: candidateId,
              tokenPresent: true,
              tokenLength: recovered.length,
            });
            return recovered;
          }
        }
      }
    } catch (recErr: any) {
      logger.warn('SECURE_STORE', `Cloud credential recovery failed cleanly for ${deviceId}: ${recErr?.message || 'error'}`);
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

      const { data: ownedSecrets, error } = await supabase.rpc('get_owner_device_secrets');

      if (error) {
        logger.warn('SECURE_STORE', `Owner device token sync blocked or failed: ${error.message}`);
        return 0;
      }

      if (!ownedSecrets || !Array.isArray(ownedSecrets) || ownedSecrets.length === 0) return 0;

      let restoredCount = 0;
      for (const dev of ownedSecrets) {
        if (dev.device_id && dev.device_token && String(dev.device_token).trim().length > 0) {
          await this.saveDeviceToken(dev.device_id, String(dev.device_token).trim(), undefined, false);
          restoredCount++;
        }
      }
      logger.info('SECURE_STORE', `Synced ${restoredCount} device pairing tokens from owner vault`);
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

