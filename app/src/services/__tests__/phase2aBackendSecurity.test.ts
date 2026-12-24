/**
 * WSG-01 Phase 2A — Critical Backend Security, RLS, Multi-Tenant & Ingress Test Suite
 *
 * Validates actual Edge Function handlers (device-emergency-ingress, emergency-push-dispatch,
 * escalate-emergency), simulated Migration 12 RLS/schema constraints/RPCs, and mobile service compatibility
 * against all 19 mandatory security & reliability scenarios without touching production systems.
 */

declare function require(id: string): any;
declare const process: { cwd: () => string; env: Record<string, string | undefined> };

jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: null }, error: null })),
    },
    rpc: jest.fn(async () => ({ data: null, error: null })),
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      insert: jest.fn().mockResolvedValue({ data: null, error: null }),
      update: jest.fn().mockReturnThis(),
      maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
    })),
    channel: jest.fn(() => ({ on: jest.fn().mockReturnThis(), subscribe: jest.fn().mockReturnThis() })),
    removeChannel: jest.fn(),
  },
}));

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Ensure WebCrypto subtle API exists under Node 18/20/24 Jest testEnvironment: 'node'
if (!(globalThis as any).crypto?.subtle) {
  (globalThis as any).crypto = crypto.webcrypto;
}

import { handleDeviceEmergencyIngress } from '../../../../supabase/functions/device-emergency-ingress/index';
import { handleEmergencyPushDispatch } from '../../../../supabase/functions/emergency-push-dispatch/index';
import { handleEscalateEmergency } from '../../../../supabase/functions/escalate-emergency/index';
import { SecureTokenStorage } from '../../utils/secureTokenStorage';
import { EscalationEngineService } from '../EscalationEngineService';
import { DeviceCommunicationService } from '../DeviceCommunicationService';
import { useDeviceStore } from '../../store/useDeviceStore';
import { useEmergencyContactStore } from '../../store/useEmergencyContactStore';
import { useAppStore } from '../../store/useAppStore';
import { supabase } from '../supabaseClient';

// ============================================================================
// In-Memory Migration 12 Postgres / RLS / Unique-Constraint Simulator
// ============================================================================

interface SimUser {
  id: string;
  email: string;
}

class SimulatedMigration12Database {
  users: SimUser[] = [];
  devices: any[] = []; // NOTE: NO device_token column after Migration 12!
  device_secrets: any[] = [];
  audit_logs: any[] = [];
  ingress_rate_limits: any[] = [];
  ingress_replay_cache: any[] = [];
  emergency_events: any[] = [];
  emergencies: any[] = [];
  emergency_contacts: any[] = [];
  trusted_contact_users: any[] = [];
  trusted_contacts: any[] = [];
  notification_devices: any[] = [];
  device_push_tokens: any[] = [];
  emergency_settings: any[] = [];
  emergency_notifications: any[] = [];
  private autoIncId = 1;

  sha256Hex(raw: string): string {
    return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
  }

  private getTable(name: string): any[] {
    const map: Record<string, any[]> = {
      devices: this.devices,
      device_secrets: this.device_secrets,
      audit_logs: this.audit_logs,
      ingress_rate_limits: this.ingress_rate_limits,
      ingress_replay_cache: this.ingress_replay_cache,
      emergency_events: this.emergency_events,
      emergencies: this.emergencies,
      emergency_contacts: this.emergency_contacts,
      trusted_contact_users: this.trusted_contact_users,
      trusted_contacts: this.trusted_contacts,
      notification_devices: this.notification_devices,
      device_push_tokens: this.device_push_tokens,
      emergency_settings: this.emergency_settings,
      emergency_notifications: this.emergency_notifications,
    };
    if (!map[name]) throw new Error(`Unknown table: ${name}`);
    return map[name];
  }

  isDeviceCaregiver(deviceId: string, callerUserId: string | null): boolean {
    if (!callerUserId) return false;
    const callerEmail = this.users.find((u) => u.id === callerUserId)?.email?.toLowerCase();
    const dev = this.devices.find((d) => d.id === deviceId);
    if (!dev) return false;

    const legacyMatch = this.trusted_contacts.some(
      (tc) =>
        tc.device_id === deviceId &&
        tc.owner_user_id === dev.owner_user_id &&
        tc.status === 'accepted' &&
        (tc.contact_user_id === callerUserId ||
          (callerEmail && tc.contact_email?.toLowerCase() === callerEmail))
    );
    if (legacyMatch) return true;

    return this.emergency_contacts.some(
      (ec) =>
        ec.owner_user_id === dev.owner_user_id &&
        ec.is_enabled === true &&
        this.trusted_contact_users.some(
          (tcu) =>
            tcu.contact_id === ec.id &&
            tcu.contact_user_id === callerUserId &&
            tcu.status === 'active'
        )
    );
  }

  isActiveCaregiverForOwner(ownerUserId: string, callerUserId: string | null): boolean {
    if (!callerUserId) return false;
    return this.emergency_contacts.some(
      (ec) =>
        ec.owner_user_id === ownerUserId &&
        ec.is_enabled === true &&
        this.trusted_contact_users.some(
          (tcu) =>
            tcu.contact_id === ec.id &&
            tcu.contact_user_id === callerUserId &&
            tcu.status === 'active'
        )
    );
  }

  private filterSelectRls(table: string, rows: any[], role: 'service_role' | 'authenticated' | 'anon', uid: string | null) {
    if (role === 'service_role') return rows;
    if (role === 'anon' || !uid) return []; // Migration 12 revokes anon

    switch (table) {
      case 'device_secrets':
        // REVOKE ALL FROM authenticated — direct REST query denied!
        throw { code: '42501', message: 'permission denied for table device_secrets' };
      case 'devices':
        // Unclaimed (owner_user_id IS NULL) CANNOT be read!
        return rows.filter((d) => d.owner_user_id === uid || this.isDeviceCaregiver(d.id, uid));
      case 'emergency_events':
        return rows.filter(
          (ev) =>
            ev.owner_user_id === uid ||
            (!ev.is_test && ev.source !== 'test' && this.isActiveCaregiverForOwner(ev.owner_user_id, uid))
        );
      case 'emergencies':
        return rows.filter((e) => {
          const dev = this.devices.find((d) => d.id === e.device_id);
          return (
            dev?.owner_user_id === uid ||
            (!e.is_test && this.isDeviceCaregiver(e.device_id, uid))
          );
        });
      case 'device_push_tokens':
        return rows.filter((t) => t.user_id === uid);
      case 'notification_devices':
        return rows.filter((t) => t.user_id === uid);
      case 'audit_logs':
        return rows.filter((a) => a.actor_user_id === uid);
      default:
        return rows;
    }
  }

  createClient(role: 'service_role' | 'authenticated' | 'anon', uid: string | null = null) {
    const db = this;
    const validTablesCols: Record<string, Set<string>> = {
      emergency_events: new Set([
        'id', 'owner_user_id', 'device_id', 'external_event_id', 'event_type', 'severity',
        'status', 'detected_at', 'acknowledged_at', 'resolved_at', 'location_lat', 'location_lng',
        'location_accuracy', 'location_shared', 'source', 'trigger', 'is_test',
        'hardware_timestamp_raw', 'hardware_uptime_sec', 'server_received_at', 'metadata',
        'acknowledged_by', 'resolved_by', 'created_at', 'updated_at',
      ]),
      emergencies: new Set([
        'id', 'device_id', 'trigger', 'status', 'keyword', 'confidence', 'resolved', 'is_test',
        'acknowledged_at', 'resolved_at', 'event_time', 'created_at', 'external_event_id',
        'emergency_event_uuid', 'owner_user_id', 'acknowledged_by', 'resolved_by', 'hardware_uptime_sec',
      ]),
    };

    const client = {
      auth: {
        getUser: async (token?: string) => {
          if (token) {
            const matched = db.users.find((u) => u.id === token.replace('jwt:', ''));
            if (matched) return { data: { user: { id: matched.id, email: matched.email } }, error: null };
            return { data: { user: null }, error: { message: 'Invalid JWT' } };
          }
          const matched = uid ? db.users.find((u) => u.id === uid) : null;
          return { data: { user: matched || null }, error: null };
        },
      },
      rpc: async (fnName: string, args: Record<string, any> = {}) => {
        if (role !== 'service_role' && (role === 'anon' || !uid)) {
          return { data: null, error: { message: 'UNAUTHORIZED: Authentication required' } };
        }
        if (fnName === 'upsert_device_secret' || fnName === 'register_paired_device_atomic') {
          const cleanId = String(args.p_device_id || '').trim();
          const cleanToken = String(args.p_raw_token || '').trim();
          const proof = args.p_claim_proof ? String(args.p_claim_proof).trim() : '';
          if (cleanToken.length < 16) {
            return { data: null, error: { message: 'INVALID_INPUT: Token too short' } };
          }
          const existing = db.devices.find((d) => d.id === cleanId);
          if (!existing) {
            if (proof.length < 4) {
              return { data: null, error: { message: 'CLAIM_PROOF_REQUIRED: Hardware claim proof required' } };
            }
            db.devices.push({ id: cleanId, owner_user_id: uid, name: 'Washroom Guardian', device_name: cleanId });
          } else if (existing.owner_user_id === null || existing.owner_user_id === undefined) {
            if (proof.length < 4) {
              return { data: null, error: { message: 'CLAIM_PROOF_REQUIRED: Hardware claim proof required' } };
            }
            existing.owner_user_id = uid;
          } else if (existing.owner_user_id !== uid) {
            return { data: null, error: { message: 'FORBIDDEN: Device is already owned by another account' } };
          }
          const idx = db.device_secrets.findIndex((s) => s.device_id === cleanId);
          const secretRow = {
            device_id: cleanId,
            owner_user_id: uid,
            token_sha256: db.sha256Hex(cleanToken),
            device_token: cleanToken,
            token_version: idx >= 0 ? db.device_secrets[idx].token_version + 1 : 1,
          };
          if (idx >= 0) db.device_secrets[idx] = secretRow;
          else db.device_secrets.push(secretRow);
          db.audit_logs.push({ actor_user_id: uid, action: 'DEVICE_SECRET_UPSERTED', target_id: cleanId });
          return { data: { success: true, device_id: cleanId }, error: null };
        }
        if (fnName === 'get_owner_device_secret') {
          const cleanId = String(args.p_device_id || '').trim();
          const dev = db.devices.find((d) => d.id === cleanId);
          if (!dev) return { data: null, error: { message: 'NOT_FOUND: Device does not exist' } };
          if (dev.owner_user_id !== uid) {
            return { data: null, error: { message: 'FORBIDDEN: Only the verified device owner may access device credentials' } };
          }
          const sec = db.device_secrets.find((s) => s.device_id === cleanId && s.owner_user_id === uid);
          return { data: sec?.device_token ?? null, error: null };
        }
        if (fnName === 'get_owner_device_secrets') {
          const list = db.device_secrets
            .filter((s) => {
              const dev = db.devices.find((d) => d.id === s.device_id);
              return s.owner_user_id === uid && dev?.owner_user_id === uid;
            })
            .map((s) => ({ device_id: s.device_id, device_token: s.device_token, token_version: s.token_version }));
          return { data: list, error: null };
        }
        if (fnName === 'transfer_device_ownership') {
          const dev = db.devices.find((d) => d.id === args.p_device_id);
          if (!dev) return { data: null, error: { message: 'Device not found' } };
          if (dev.owner_user_id !== uid) {
            return { data: null, error: { message: 'FORBIDDEN: Only current verified owner can transfer' } };
          }
          const nextOwner = db.users.find((u) => u.email.toLowerCase() === String(args.p_new_owner_email).toLowerCase());
          if (!nextOwner) return { data: null, error: { message: 'RECIPIENT_NOT_FOUND' } };
          dev.owner_user_id = nextOwner.id;
          const sec = db.device_secrets.find((s) => s.device_id === args.p_device_id);
          if (sec) sec.owner_user_id = nextOwner.id;
          db.trusted_contacts = db.trusted_contacts.filter(
            (tc) => !(tc.device_id === args.p_device_id && tc.owner_user_id === uid)
          );
          db.audit_logs.push({ actor_user_id: uid, action: 'OWNERSHIP_TRANSFERRED', target_id: args.p_device_id });
          return { data: { success: true, new_owner_id: nextOwner.id }, error: null };
        }
        return { data: null, error: { message: `Unknown RPC: ${fnName}` } };
      },
      from: (table: string) => {
        const filters: Array<(row: any) => boolean> = [];
        let pendingOp: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
        let payload: any = null;
        let onConflictKey: string | undefined;

        const execute = async (): Promise<{ data: any; error: any }> => {
          const tableArr = db.getTable(table);

          try {
            if (pendingOp === 'select') {
              const rlsRows = db.filterSelectRls(table, tableArr, role, uid);
              const matched = rlsRows.filter((row) => filters.every((f) => f(row)));
              // Deep clone so callers never mutate DB in place, and verify devices has NO device_token column
              const projected = matched.map((r) => {
                const clone = { ...r };
                if (table === 'devices') delete clone.device_token;
                return clone;
              });
              return { data: projected, error: null };
            }

            if (pendingOp === 'insert' || pendingOp === 'upsert') {
              const items = Array.isArray(payload) ? payload : [payload];
              const inserted: any[] = [];
              for (const item of items) {
                const row = { ...item };
                // Schema column validation
                if (validTablesCols[table]) {
                  for (const key of Object.keys(row)) {
                    if (!validTablesCols[table].has(key)) {
                      return { data: null, error: { code: '42703', message: `Column "${key}" does not exist on "${table}"` } };
                    }
                  }
                }
                if (table === 'emergency_events' && !row.id) {
                  row.id = crypto.randomUUID();
                }
                if (table === 'emergencies' && !row.id) {
                  row.id = db.autoIncId++;
                }

                // Authenticated RLS checks on INSERT/UPSERT
                if (role === 'anon' || (!uid && role !== 'service_role')) {
                  return { data: null, error: { code: '42501', message: 'RLS denied anon write' } };
                }
                if (role === 'authenticated' && uid) {
                  if (table === 'emergencies') {
                    const dev = db.devices.find((d) => d.id === row.device_id);
                    if (!dev || dev.owner_user_id !== uid) {
                      return { data: null, error: { code: '42501', message: 'RLS denied non-owner insert into emergencies' } };
                    }
                  }
                  if (table === 'emergency_events') {
                    const dev = row.device_id ? db.devices.find((d) => d.id === row.device_id) : null;
                    if (row.owner_user_id !== uid || (row.device_id && dev?.owner_user_id !== uid)) {
                      return { data: null, error: { code: '42501', message: 'RLS denied emergency_events insert' } };
                    }
                  }
                  if (table === 'device_push_tokens') {
                    const dev = row.device_id ? db.devices.find((d) => d.id === row.device_id) : null;
                    const allowedDevice = !row.device_id || dev?.owner_user_id === uid || db.isDeviceCaregiver(row.device_id, uid);
                    if (row.user_id !== uid || !allowedDevice) {
                      return { data: null, error: { code: '42501', message: 'RLS denied cross-account device_push_tokens write' } };
                    }
                  }
                }

                // Enforce UNIQUE constraints
                if (table === 'emergency_events' && row.device_id && row.external_event_id) {
                  const conflictIdx = tableArr.findIndex(
                    (e) => e.device_id === row.device_id && e.external_event_id === row.external_event_id
                  );
                  if (conflictIdx >= 0) {
                    if (pendingOp === 'upsert' && onConflictKey) {
                      tableArr[conflictIdx] = { ...tableArr[conflictIdx], ...row };
                      inserted.push(tableArr[conflictIdx]);
                      continue;
                    }
                    return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint idx_emergency_events_device_external_id' } };
                  }
                }

                if (table === 'emergencies' && row.device_id && row.external_event_id) {
                  const conflictIdx = tableArr.findIndex(
                    (e) => e.device_id === row.device_id && e.external_event_id === row.external_event_id
                  );
                  if (conflictIdx >= 0 && pendingOp === 'upsert') {
                    tableArr[conflictIdx] = { ...tableArr[conflictIdx], ...row };
                    inserted.push(tableArr[conflictIdx]);
                    continue;
                  }
                }

                if (onConflictKey) {
                  const keys = onConflictKey.split(',').map((k) => k.trim());
                  const conflictIdx = tableArr.findIndex((existing) => keys.every((k) => existing[k] === row[k]));
                  if (conflictIdx >= 0) {
                    tableArr[conflictIdx] = { ...tableArr[conflictIdx], ...row };
                    inserted.push(tableArr[conflictIdx]);
                    continue;
                  }
                }

                tableArr.push(row);
                inserted.push(row);
              }
              return { data: inserted, error: null };
            }

            if (pendingOp === 'update') {
              const matched = tableArr.filter((row) => filters.every((f) => f(row)));
              if (role === 'anon') {
                return { data: null, error: { code: '42501', message: 'RLS denied anon update' } };
              }
              for (const row of matched) {
                if (role === 'authenticated' && uid) {
                  if (table === 'emergency_events') {
                    const isOwner = row.owner_user_id === uid;
                    const isCaregiver =
                      !row.is_test &&
                      row.source !== 'test' &&
                      db.isActiveCaregiverForOwner(row.owner_user_id, uid);
                    if (!isOwner && !isCaregiver) {
                      return { data: null, error: { code: '42501', message: 'RLS denied emergency_events update' } };
                    }
                    if (!isOwner && isCaregiver && payload.status !== 'acknowledged') {
                      return {
                        data: null,
                        error: { code: '42501', message: 'RLS denied: caregivers may only acknowledge, not cancel or resolve' },
                      };
                    }
                  }
                  if (table === 'emergencies') {
                    const dev = db.devices.find((d) => d.id === row.device_id);
                    const isOwner = dev?.owner_user_id === uid;
                    const isCaregiver = !row.is_test && db.isDeviceCaregiver(row.device_id, uid);
                    if (!isOwner && !isCaregiver) {
                      return { data: null, error: { code: '42501', message: 'RLS denied emergencies update' } };
                    }
                    if (!isOwner && isCaregiver && !['ACKNOWLEDGED', 'acknowledged'].includes(payload.status)) {
                      return { data: null, error: { code: '42501', message: 'RLS denied: caregivers may only acknowledge' } };
                    }
                  }
                }
                Object.assign(row, payload);
              }
              return { data: matched, error: null };
            }

            if (pendingOp === 'delete') {
              const remaining = tableArr.filter((row) => !filters.every((f) => f(row)));
              tableArr.length = 0;
              tableArr.push(...remaining);
              return { data: [], error: null };
            }

            return { data: [], error: null };
          } catch (rlsErr: any) {
            return { data: null, error: rlsErr };
          }
        };

        const builder: any = {
          select: (_cols?: string) => builder,
          insert: (data: any) => {
            pendingOp = 'insert';
            payload = data;
            return builder;
          },
          upsert: (data: any, opts?: { onConflict?: string }) => {
            pendingOp = 'upsert';
            payload = data;
            onConflictKey = opts?.onConflict;
            return builder;
          },
          update: (data: any) => {
            pendingOp = 'update';
            payload = data;
            return builder;
          },
          delete: () => {
            pendingOp = 'delete';
            return builder;
          },
          eq: (col: string, val: any) => {
            filters.push((r) => r[col] === val);
            return builder;
          },
          in: (col: string, vals: any[]) => {
            const set = new Set(vals);
            filters.push((r) => set.has(r[col]));
            return builder;
          },
          order: () => builder,
          limit: (n: number) => builder,
          maybeSingle: async () => {
            const res = await execute();
            if (res.error) return { data: null, error: res.error };
            return { data: Array.isArray(res.data) ? res.data[0] ?? null : res.data, error: null };
          },
          single: async () => {
            const res = await execute();
            if (res.error) return { data: null, error: res.error };
            const item = Array.isArray(res.data) ? res.data[0] ?? null : res.data;
            return { data: item, error: item ? null : { message: 'Row not found' } };
          },
          then: (resolve: any, reject: any) => execute().then(resolve, reject),
        };
        return builder;
      },
    };
    return client;
  }
}

// ============================================================================
// Suite Execution
// ============================================================================

describe('Phase 2A Critical Backend Security, Multi-Tenancy & Emergency Ingestion', () => {
  let db: SimulatedMigration12Database;
  let serviceSupabase: any;
  let pushedPayloads: any[];
  let mockFetch: jest.Mock;
  const OWNER_A = '11111111-1111-4111-8111-111111111111';
  const OWNER_B = '22222222-2222-4222-8222-222222222222';
  const CAREGIVER_ACTIVE = '33333333-3333-4333-8333-333333333333';
  const CAREGIVER_REVOKED = '44444444-4444-4444-8444-444444444444';
  const CAREGIVER_UNRELATED = '55555555-5555-4555-8555-555555555555';
  const VALID_TOKEN_A = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const VALID_TOKEN_B = 'f0e1d2c3b4a5968778695a4b3c2d1e0f';

  const makePostReq = (url: string, body: unknown, headers: Record<string, string> = {}) => {
    const raw = typeof body === 'string' ? body : JSON.stringify(body);
    return new Request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: raw,
    });
  };

  beforeEach(() => {
    db = new SimulatedMigration12Database();
    db.users.push(
      { id: OWNER_A, email: 'ownerA@example.com' },
      { id: OWNER_B, email: 'ownerB@example.com' },
      { id: CAREGIVER_ACTIVE, email: 'caregiverActive@example.com' },
      { id: CAREGIVER_REVOKED, email: 'caregiverRevoked@example.com' },
      { id: CAREGIVER_UNRELATED, email: 'caregiverOther@example.com' }
    );

    db.devices.push(
      { id: 'WSG-A1', owner_user_id: OWNER_A, device_name: 'Downstairs Bath', room: 'Main Bath' },
      { id: 'WSG-B1', owner_user_id: OWNER_B, device_name: 'Owner B Device', room: 'Guest Bath' },
      { id: 'WSG-UNCLAIMED', owner_user_id: null, device_name: 'Unclaimed Factory Unit', room: 'Bath' }
    );

    db.device_secrets.push(
      { device_id: 'WSG-A1', owner_user_id: OWNER_A, token_sha256: db.sha256Hex(VALID_TOKEN_A), device_token: VALID_TOKEN_A },
      { device_id: 'WSG-B1', owner_user_id: OWNER_B, token_sha256: db.sha256Hex(VALID_TOKEN_B), device_token: VALID_TOKEN_B }
    );

    // Owner A has one enabled active caregiver and one disabled/revoked caregiver
    const ecActiveId = 'aaaa1111-1111-4111-8111-111111111111';
    const ecRevokedId = 'aaaa2222-2222-4222-8222-222222222222';
    const ecOwnerBId = 'bbbb1111-1111-4111-8111-111111111111';

    db.emergency_contacts.push(
      { id: ecActiveId, owner_user_id: OWNER_A, name: 'Active Caregiver', email: 'caregiverActive@example.com', priority: 1, is_enabled: true },
      { id: ecRevokedId, owner_user_id: OWNER_A, name: 'Revoked Caregiver', email: 'caregiverRevoked@example.com', priority: 2, is_enabled: false },
      { id: ecOwnerBId, owner_user_id: OWNER_B, name: 'Unrelated Caregiver', email: 'caregiverOther@example.com', priority: 1, is_enabled: true }
    );

    db.trusted_contact_users.push(
      { id: 'tcu-1', contact_id: ecActiveId, contact_user_id: CAREGIVER_ACTIVE, status: 'active' },
      { id: 'tcu-2', contact_id: ecRevokedId, contact_user_id: CAREGIVER_REVOKED, status: 'revoked' },
      { id: 'tcu-3', contact_id: ecOwnerBId, contact_user_id: CAREGIVER_UNRELATED, status: 'active' }
    );

    db.notification_devices.push(
      { user_id: OWNER_A, push_token: 'ExponentPushToken[OWNER_A]', is_active: true },
      { user_id: OWNER_B, push_token: 'ExponentPushToken[OWNER_B]', is_active: true },
      { user_id: CAREGIVER_ACTIVE, push_token: 'ExponentPushToken[CAREGIVER_ACTIVE]', is_active: true },
      { user_id: CAREGIVER_REVOKED, push_token: 'ExponentPushToken[CAREGIVER_REVOKED]', is_active: true },
      { user_id: CAREGIVER_UNRELATED, push_token: 'ExponentPushToken[CAREGIVER_UNRELATED]', is_active: true }
    );

    // Legacy device_push_tokens also contains stale revoked token and Owner B token (must NOT leak!)
    db.device_push_tokens.push(
      { device_id: 'WSG-A1', user_id: CAREGIVER_REVOKED, push_token: 'ExponentPushToken[STALE_REVOKED_LEGACY]', active: true },
      { device_id: 'WSG-B1', user_id: OWNER_B, push_token: 'ExponentPushToken[OWNER_B_LEGACY]', active: true }
    );

    db.emergency_settings.push({
      user_id: OWNER_A,
      automatic_escalation_enabled: true,
      escalation_delay_seconds: 30,
      notify_owner: true,
      escalation_strategy: 'all',
    });

    serviceSupabase = db.createClient('service_role');
    pushedPayloads = [];
    mockFetch = jest.fn(async (_url: string, init?: RequestInit) => {
      const parsed = init?.body ? JSON.parse(String(init.body)) : [];
      pushedPayloads.push(...(Array.isArray(parsed) ? parsed : [parsed]));
      return new Response(JSON.stringify({ data: [{ id: 'expo-ticket-1' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    EscalationEngineService.stopEscalation();
  });

  afterEach(() => {
    EscalationEngineService.stopEscalation();
    jest.restoreAllMocks();
  });

  test('1. Valid registered device: authenticates, separates UUID vs external_event_id, handles ESP32 uptime without 1970 epoch, notifies owner + active caregiver', async () => {
    const fixedNow = Date.UTC(2026, 11, 18, 10, 0, 0);
    const req = makePostReq(
      'https://example.supabase.co/functions/v1/device-emergency-ingress',
      {
        deviceId: 'WSG-A1',
        eventId: 'WSG-A1-42000-1',
        trigger: 'RADAR_IMMOBILITY',
        source: 'fall_or_immobility',
        timestamp: 42, // ESP32 millis()/1000 uptime!
      },
      { 'x-device-id': 'WSG-A1', 'x-device-token': VALID_TOKEN_A }
    );

    const res = await handleDeviceEmergencyIngress(req, {
      supabase: serviceSupabase,
      fetchFn: mockFetch as any,
      nowFn: () => fixedNow,
      rateLimitMap: new Map(),
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.externalEventId).toBe('WSG-A1-42000-1');
    expect(json.eventId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(json.eventId).not.toBe('WSG-A1-42000-1');
    expect(json.pushDispatched).toBe(true);
    expect(json.timestamp).toBe(new Date(fixedNow).toISOString());

    expect(db.emergency_events).toHaveLength(1);
    expect(db.emergency_events[0].hardware_uptime_sec).toBe(42);
    expect(db.emergency_events[0].detected_at).toBe(new Date(fixedNow).toISOString());
    expect(db.emergency_events[0].server_received_at).toBe(new Date(fixedNow).toISOString());

    const recipientTokens = pushedPayloads.map((p) => p.to);
    expect(recipientTokens).toContain('ExponentPushToken[OWNER_A]');
    expect(recipientTokens).toContain('ExponentPushToken[CAREGIVER_ACTIVE]');
    expect(recipientTokens).not.toContain('ExponentPushToken[CAREGIVER_REVOKED]');
    expect(recipientTokens).not.toContain('ExponentPushToken[STALE_REVOKED_LEGACY]');
    expect(recipientTokens).not.toContain('ExponentPushToken[OWNER_B]');
    expect(pushedPayloads[0].channelId).toBe('emergency_alerts_v2');
  });

  test('2. Missing device token: rejects 401 AUTH_FAILED with zero DB writes or pushes', async () => {
    const req = makePostReq(
      'https://example.supabase.co/functions/v1/device-emergency-ingress',
      { deviceId: 'WSG-A1', eventId: 'WSG-A1-missing-tok', trigger: 'FALL' },
      { 'x-device-id': 'WSG-A1' }
    );

    const res = await handleDeviceEmergencyIngress(req, {
      supabase: serviceSupabase,
      fetchFn: mockFetch as any,
      rateLimitMap: new Map(),
    });

    expect(res.status).toBe(401);
    expect(db.emergency_events).toHaveLength(0);
    expect(pushedPayloads).toHaveLength(0);
  });

  test('3. Incorrect device token (and device missing from device_secrets): rejects 401 without credential leakage', async () => {
    const reqWrong = makePostReq(
      'https://example.supabase.co/functions/v1/device-emergency-ingress',
      { deviceId: 'WSG-A1', eventId: 'ev-wrong', trigger: 'FALL' },
      { 'x-device-id': 'WSG-A1', 'x-device-token': 'wrong-token-1234567890abcdef' }
    );

    const resWrong = await handleDeviceEmergencyIngress(reqWrong, {
      supabase: serviceSupabase,
      fetchFn: mockFetch as any,
      rateLimitMap: new Map(),
    });

    expect(resWrong.status).toBe(401);
    const textWrong = await resWrong.text();
    expect(textWrong).not.toContain(VALID_TOKEN_A);
    expect(textWrong).not.toContain('token_sha256');

    // Remove secret entry completely to ensure no NULL-token bypass exists
    db.device_secrets = db.device_secrets.filter((s) => s.device_id !== 'WSG-A1');
    const reqNoSecret = makePostReq(
      'https://example.supabase.co/functions/v1/device-emergency-ingress',
      { deviceId: 'WSG-A1', eventId: 'ev-nosecret', trigger: 'FALL' },
      { 'x-device-id': 'WSG-A1', 'x-device-token': VALID_TOKEN_A }
    );
    const resNoSecret = await handleDeviceEmergencyIngress(reqNoSecret, {
      supabase: serviceSupabase,
      fetchFn: mockFetch as any,
      rateLimitMap: new Map(),
    });
    expect(resNoSecret.status).toBe(401);
    expect(db.emergency_events).toHaveLength(0);
  });

  test('4. Unclaimed device: ingress rejects 403, RLS hides unclaimed devices, and claim without proof fails', async () => {
    db.device_secrets.push({
      device_id: 'WSG-UNCLAIMED',
      owner_user_id: OWNER_A,
      token_sha256: db.sha256Hex('1234567890abcdef1234567890abcdef'),
    });

    const res = await handleDeviceEmergencyIngress(
      makePostReq(
        'https://example.supabase.co/functions/v1/device-emergency-ingress',
        { deviceId: 'WSG-UNCLAIMED', eventId: 'ev-unclaimed' },
        { 'x-device-id': 'WSG-UNCLAIMED', 'x-device-token': '1234567890abcdef1234567890abcdef' }
      ),
      { supabase: serviceSupabase, fetchFn: mockFetch as any, rateLimitMap: new Map() }
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('DEVICE_UNCLAIMED');

    // RLS client for OWNER_B cannot view unclaimed device
    const ownerBClient = db.createClient('authenticated', OWNER_B);
    const { data: visibleDevs } = await ownerBClient.from('devices').select('*').eq('id', 'WSG-UNCLAIMED');
    expect(visibleDevs).toEqual([]);

    // Claiming unclaimed device without hardware proof fails
    const { error: claimErr } = await ownerBClient.rpc('upsert_device_secret', {
      p_device_id: 'WSG-UNCLAIMED',
      p_raw_token: '1234567890abcdef1234567890abcdef',
      p_claim_proof: '',
    });
    expect(claimErr?.message).toContain('CLAIM_PROOF_REQUIRED');
  });

  test('5 & 8. Unauthorized user & cross-account access: Owner B and Unrelated Caregiver blocked from push-dispatch, escalate-emergency, and Owner A emergencies', async () => {
    const activeEventUuid = crypto.randomUUID();
    db.emergency_events.push({
      id: activeEventUuid,
      owner_user_id: OWNER_A,
      device_id: 'WSG-A1',
      status: 'active',
      source: 'fall_or_immobility',
      is_test: false,
      detected_at: new Date().toISOString(),
    });

    // Owner B cannot invoke emergency-push-dispatch for Owner A's device WSG-A1
    const dispatchRes = await handleEmergencyPushDispatch(
      makePostReq(
        'https://example.supabase.co/functions/v1/emergency-push-dispatch',
        { record: { id: activeEventUuid, device_id: 'WSG-A1', owner_user_id: OWNER_B, status: 'active' } },
        { Authorization: `Bearer jwt:${OWNER_B}` }
      ),
      { supabase: serviceSupabase, fetchFn: mockFetch as any, serviceRoleKey: 'srv-secret' }
    );
    expect(dispatchRes.status).toBe(403);

    // Caregiver belonging to Owner B (CAREGIVER_UNRELATED) CANNOT escalate Owner A's event
    const escalateOther = await handleEscalateEmergency(
      makePostReq(
        'https://example.supabase.co/functions/v1/escalate-emergency',
        { eventId: activeEventUuid },
        { Authorization: `Bearer jwt:${CAREGIVER_UNRELATED}` }
      ),
      { supabase: serviceSupabase, fetchFn: mockFetch as any, serviceRoleKey: 'srv-secret' }
    );
    expect(escalateOther.status).toBe(403);
    expect(pushedPayloads).toHaveLength(0);

    // Owner B RLS query returns 0 emergencies from Owner A
    const ownerBClient = db.createClient('authenticated', OWNER_B);
    const { data: leakedEvents } = await ownerBClient.from('emergency_events').select('*');
    expect(leakedEvents).toEqual([]);
  });

  test('6 & 18. Credential isolation: caregivers and DB queries cannot read device tokens; ownership transfer revokes prior owner secret', async () => {
    const caregiverClient = db.createClient('authenticated', CAREGIVER_ACTIVE);
    const ownerAClient = db.createClient('authenticated', OWNER_A);

    // Direct query to device_secrets denied for authenticated users
    const { error: directErr } = await ownerAClient.from('device_secrets').select('*');
    expect(directErr?.code).toBe('42501');

    // Selecting devices returns metadata ONLY, never device_token
    const { data: devRows } = await caregiverClient.from('devices').select('*');
    expect(devRows).toHaveLength(1);
    expect(devRows[0].device_token).toBeUndefined();

    // Caregiver blocked from RPC credential recovery
    const { error: caregiverSecretErr } = await caregiverClient.rpc('get_owner_device_secret', {
      p_device_id: 'WSG-A1',
    });
    expect(caregiverSecretErr?.message).toContain('FORBIDDEN');

    // Verified owner succeeds
    const { data: ownerSecret } = await ownerAClient.rpc('get_owner_device_secret', {
      p_device_id: 'WSG-A1',
    });
    expect(ownerSecret).toBe(VALID_TOKEN_A);

    // Transfer ownership A -> B immediately cuts off Owner A credential access
    const { error: xferErr } = await ownerAClient.rpc('transfer_device_ownership', {
      p_device_id: 'WSG-A1',
      p_new_owner_email: 'ownerB@example.com',
    });
    expect(xferErr).toBeNull();

    const { error: postTransferErr } = await ownerAClient.rpc('get_owner_device_secret', {
      p_device_id: 'WSG-A1',
    });
    expect(postTransferErr?.message).toContain('FORBIDDEN');
  });

  test('7. Revoked caregiver receives zero pushes and zero RLS access on active emergencies', async () => {
    const evId = crypto.randomUUID();
    db.emergency_events.push({
      id: evId,
      owner_user_id: OWNER_A,
      device_id: 'WSG-A1',
      status: 'active',
      source: 'voice_keyword',
      is_test: false,
      detected_at: new Date().toISOString(),
    });

    // Revoked caregiver cannot read emergencies via RLS
    const revokedClient = db.createClient('authenticated', CAREGIVER_REVOKED);
    const { data: visible } = await revokedClient.from('emergency_events').select('*');
    expect(visible).toEqual([]);

    // Escalation sends ONLY to CAREGIVER_ACTIVE, never CAREGIVER_REVOKED
    const escRes = await handleEscalateEmergency(
      makePostReq(
        'https://example.supabase.co/functions/v1/escalate-emergency',
        { eventId: evId },
        { Authorization: `Bearer jwt:${OWNER_A}` }
      ),
      { supabase: serviceSupabase, fetchFn: mockFetch as any, serviceRoleKey: 'srv-secret' }
    );
    expect(escRes.status).toBe(200);
    const tos = pushedPayloads.map((m) => m.to);
    expect(tos).toEqual(['ExponentPushToken[CAREGIVER_ACTIVE]']);
    expect(tos).not.toContain('ExponentPushToken[CAREGIVER_REVOKED]');

    // Direct webhook push dispatch also excludes revoked legacy device_push_tokens
    pushedPayloads = [];
    const dispRes = await handleEmergencyPushDispatch(
      makePostReq(
        'https://example.supabase.co/functions/v1/emergency-push-dispatch',
        { record: { id: evId, device_id: 'WSG-A1', status: 'active' } },
        { 'x-webhook-secret': 'wh-sec' }
      ),
      { supabase: serviceSupabase, fetchFn: mockFetch as any, webhookSecret: 'wh-sec' }
    );
    expect(dispRes.status).toBe(200);
    const dispTos = pushedPayloads.map((m) => m.to);
    expect(dispTos).not.toContain('ExponentPushToken[STALE_REVOKED_LEGACY]');
    expect(dispTos).not.toContain('ExponentPushToken[CAREGIVER_REVOKED]');
  });

  test('9. Cross-account notification token injection rejected by RLS and unscoped EscalationEngine query removed', async () => {
    const ownerBClient = db.createClient('authenticated', OWNER_B);
    const { error: injectErr } = await ownerBClient.from('device_push_tokens').insert({
      device_id: 'WSG-A1',
      user_id: OWNER_B,
      push_token: 'ExponentPushToken[ATTACKER]',
      active: true,
    });
    expect(injectErr?.code).toBe('42501');

    // Verify EscalationEngineService queries only linkedUserId-scoped tokens, never all active device_push_tokens
    const fromSpy = jest.spyOn(supabase, 'from').mockImplementation((table: string) => {
      const chain: any = {
        select: () => chain,
        eq: (col: string, val: any) => {
          if (table === 'device_push_tokens' && col === 'user_id') chain._hasUserScope = val;
          return chain;
        },
        maybeSingle: async () => ({ data: null, error: null }),
        insert: async () => ({ data: null, error: null }),
        update: () => chain,
        then: (resolve: any) => {
          if (table === 'device_push_tokens' && !chain._hasUserScope) {
            throw new Error('SECURITY VIOLATION: unscoped query on device_push_tokens');
          }
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return chain;
    });

    await (EscalationEngineService as any).dispatchPushToContact(
      {
        id: crypto.randomUUID(),
        deviceId: 'WSG-A1',
        trigger: 'FALL',
        severity: 'CRITICAL',
        status: 'active',
        timestamp: new Date().toISOString(),
        isTest: false,
      },
      { id: 'c1', name: 'Test', email: 'c@example.com', linkedUserId: undefined, isEnabled: true, priority: 1 },
      'Owner A',
      false
    );
    expect(fromSpy).toHaveBeenCalled();
  });

  test('10 & 11. Duplicate and concurrent duplicate emergency submissions are idempotent with zero duplicate pushes', async () => {
    const rateMap = new Map();
    const fixedNow = Date.UTC(2026, 11, 18, 10, 5, 0);

    const buildReq = () =>
      makePostReq(
        'https://example.supabase.co/functions/v1/device-emergency-ingress',
        { deviceId: 'WSG-A1', eventId: 'WSG-A1-9900-CONCURRENT', trigger: 'FALL', timestamp: 99 },
        { 'x-device-id': 'WSG-A1', 'x-device-token': VALID_TOKEN_A }
      );

    // Fire 2 concurrent requests simultaneously before either finishes
    const [r1, r2] = await Promise.all([
      handleDeviceEmergencyIngress(buildReq(), { supabase: serviceSupabase, fetchFn: mockFetch as any, nowFn: () => fixedNow, rateLimitMap: rateMap }),
      handleDeviceEmergencyIngress(buildReq(), { supabase: serviceSupabase, fetchFn: mockFetch as any, nowFn: () => fixedNow, rateLimitMap: rateMap }),
    ]);

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const j1 = await r1.json();
    const j2 = await r2.json();

    expect(db.emergency_events).toHaveLength(1);
    expect([j1.duplicate, j2.duplicate].sort()).toEqual([false, true]);
    expect([j1.pushDispatched, j2.pushDispatched].filter(Boolean)).toHaveLength(1);
    expect(j1.eventId).toBe(j2.eventId);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Sequential retry later also returns duplicate: true with 0 extra pushes
    const r3 = await handleDeviceEmergencyIngress(buildReq(), {
      supabase: serviceSupabase,
      fetchFn: mockFetch as any,
      nowFn: () => fixedNow + 5000,
      rateLimitMap: rateMap,
    });
    const j3 = await r3.json();
    expect(r3.status).toBe(200);
    expect(j3.duplicate).toBe(true);
    expect(j3.pushDispatched).toBe(false);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  test('12. Multiple simultaneous distinct emergencies from same device are NOT suppressed', async () => {
    const fixedNow = Date.UTC(2026, 11, 18, 10, 10, 0);
    const rateMap = new Map();

    const [resVoice, resRadar] = await Promise.all([
      handleDeviceEmergencyIngress(
        makePostReq(
          'https://example.supabase.co/functions/v1/device-emergency-ingress',
          { deviceId: 'WSG-A1', eventId: 'WSG-A1-VOICE-1', trigger: 'VOICE_HELP', timestamp: 120 },
          { 'x-device-id': 'WSG-A1', 'x-device-token': VALID_TOKEN_A }
        ),
        { supabase: serviceSupabase, fetchFn: mockFetch as any, nowFn: () => fixedNow, rateLimitMap: rateMap }
      ),
      handleDeviceEmergencyIngress(
        makePostReq(
          'https://example.supabase.co/functions/v1/device-emergency-ingress',
          { deviceId: 'WSG-A1', eventId: 'WSG-A1-RADAR-2', trigger: 'RADAR_FALL', timestamp: 120 },
          { 'x-device-id': 'WSG-A1', 'x-device-token': VALID_TOKEN_A }
        ),
        { supabase: serviceSupabase, fetchFn: mockFetch as any, nowFn: () => fixedNow, rateLimitMap: rateMap }
      ),
    ]);

    expect(resVoice.status).toBe(200);
    expect(resRadar.status).toBe(200);
    expect(db.emergency_events).toHaveLength(2);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  test('13. Replayed timestamps, reused nonces, and abusive request floods are rejected cleanly', async () => {
    const fixedNow = Date.UTC(2026, 11, 18, 10, 15, 0);
    const staleIso = new Date(fixedNow - 30 * 60 * 1000).toISOString();

    const staleRes = await handleDeviceEmergencyIngress(
      makePostReq(
        'https://example.supabase.co/functions/v1/device-emergency-ingress',
        { deviceId: 'WSG-A1', eventId: 'WSG-A1-stale', timestamp: staleIso },
        { 'x-device-id': 'WSG-A1', 'x-device-token': VALID_TOKEN_A }
      ),
      { supabase: serviceSupabase, fetchFn: mockFetch as any, nowFn: () => fixedNow, rateLimitMap: new Map() }
    );
    expect(staleRes.status).toBe(409);
    expect((await staleRes.json()).error).toBe('REPLAY_REJECTED');

    // Nonce reuse rejected 409 even with different eventId
    const rateMap = new Map();
    const firstNonce = await handleDeviceEmergencyIngress(
      makePostReq(
        'https://example.supabase.co/functions/v1/device-emergency-ingress',
        { deviceId: 'WSG-A1', eventId: 'WSG-A1-n1', nonce: 'unique-nonce-1', timestamp: 200 },
        { 'x-device-id': 'WSG-A1', 'x-device-token': VALID_TOKEN_A }
      ),
      { supabase: serviceSupabase, fetchFn: mockFetch as any, nowFn: () => fixedNow, rateLimitMap: rateMap }
    );
    expect(firstNonce.status).toBe(200);

    const replayNonce = await handleDeviceEmergencyIngress(
      makePostReq(
        'https://example.supabase.co/functions/v1/device-emergency-ingress',
        { deviceId: 'WSG-A1', eventId: 'WSG-A1-n2', nonce: 'unique-nonce-1', timestamp: 201 },
        { 'x-device-id': 'WSG-A1', 'x-device-token': VALID_TOKEN_A }
      ),
      { supabase: serviceSupabase, fetchFn: mockFetch as any, nowFn: () => fixedNow, rateLimitMap: rateMap }
    );
    expect(replayNonce.status).toBe(409);

    // Flood rate limiting (deviceMaxPerMinute = 2)
    const r3 = await handleDeviceEmergencyIngress(
      makePostReq(
        'https://example.supabase.co/functions/v1/device-emergency-ingress',
        { deviceId: 'WSG-A1', eventId: 'WSG-A1-flood', timestamp: 202 },
        { 'x-device-id': 'WSG-A1', 'x-device-token': VALID_TOKEN_A }
      ),
      { supabase: serviceSupabase, fetchFn: mockFetch as any, nowFn: () => fixedNow, rateLimitMap: rateMap, deviceMaxPerMinute: 2 }
    );
    expect(r3.status).toBe(429);
  });

  test('14 & 15. Invalid timestamps and malformed/oversized payloads are rejected with structured 4xx errors', async () => {
    const fixedNow = Date.UTC(2026, 11, 18, 10, 20, 0);
    const badTimestamps: unknown[] = [-10, 'not-a-date', new Date(fixedNow + 3600_000).toISOString()];

    for (let i = 0; i < badTimestamps.length; i++) {
      const r = await handleDeviceEmergencyIngress(
        makePostReq(
          'https://example.supabase.co/functions/v1/device-emergency-ingress',
          { deviceId: 'WSG-A1', eventId: `bad-ts-${i}`, timestamp: badTimestamps[i] },
          { 'x-device-id': 'WSG-A1', 'x-device-token': VALID_TOKEN_A }
        ),
        { supabase: serviceSupabase, fetchFn: mockFetch as any, nowFn: () => fixedNow, rateLimitMap: new Map() }
      );
      expect(r.status).toBe(400);
      expect((await r.json()).error).toBe('INVALID_TIMESTAMP');
    }

    // Oversized payload > 16 KB -> 413
    const hugeRes = await handleDeviceEmergencyIngress(
      makePostReq(
        'https://example.supabase.co/functions/v1/device-emergency-ingress',
        { deviceId: 'WSG-A1', padding: 'x'.repeat(20_000) },
        { 'x-device-id': 'WSG-A1', 'x-device-token': VALID_TOKEN_A }
      ),
      { supabase: serviceSupabase, fetchFn: mockFetch as any, rateLimitMap: new Map() }
    );
    expect(hugeRes.status).toBe(413);

    // Invalid coordinates / JSON -> 400
    const badJsonRes = await handleDeviceEmergencyIngress(
      makePostReq(
        'https://example.supabase.co/functions/v1/device-emergency-ingress',
        '{invalid json',
        { 'x-device-id': 'WSG-A1', 'x-device-token': VALID_TOKEN_A }
      ),
      { supabase: serviceSupabase, fetchFn: mockFetch as any, rateLimitMap: new Map() }
    );
    expect(badJsonRes.status).toBe(400);

    const badCoordRes = await handleDeviceEmergencyIngress(
      makePostReq(
        'https://example.supabase.co/functions/v1/device-emergency-ingress',
        { deviceId: 'WSG-A1', eventId: 'bad-coord', location_lat: 200 },
        { 'x-device-id': 'WSG-A1', 'x-device-token': VALID_TOKEN_A }
      ),
      { supabase: serviceSupabase, fetchFn: mockFetch as any, rateLimitMap: new Map() }
    );
    expect(badCoordRes.status).toBe(400);
  });

  test('16. Unauthorized cancellation/resolution blocked while authorized owner/caregiver acknowledgment works', async () => {
    const evId = crypto.randomUUID();
    db.emergency_events.push({
      id: evId,
      owner_user_id: OWNER_A,
      device_id: 'WSG-A1',
      status: 'active',
      source: 'manual_device_trigger',
      is_test: false,
    });

    const caregiverClient = db.createClient('authenticated', CAREGIVER_ACTIVE);
    const strangerClient = db.createClient('authenticated', OWNER_B);

    // Stranger cannot acknowledge
    const { error: strangerAckErr } = await strangerClient
      .from('emergency_events')
      .update({ status: 'acknowledged' })
      .eq('id', evId);
    expect(strangerAckErr?.code).toBe('42501');

    // Caregiver CANNOT cancel or resolve an emergency (only acknowledge)
    const { error: caregiverCancelErr } = await caregiverClient
      .from('emergency_events')
      .update({ status: 'cancelled' })
      .eq('id', evId);
    expect(caregiverCancelErr?.code).toBe('42501');

    // Caregiver CAN acknowledge active non-test emergency
    const { error: caregiverAckErr } = await caregiverClient
      .from('emergency_events')
      .update({ status: 'acknowledged' })
      .eq('id', evId);
    expect(caregiverAckErr).toBeNull();
    expect(db.emergency_events[0].status).toBe('acknowledged');
  });

  test('17. Test emergency isolation: TEST_EMERGENCY never notifies caregivers or enters escalation', async () => {
    const fixedNow = Date.UTC(2026, 11, 18, 10, 25, 0);
    const res = await handleDeviceEmergencyIngress(
      makePostReq(
        'https://example.supabase.co/functions/v1/device-emergency-ingress',
        { deviceId: 'WSG-A1', eventId: 'WSG-A1-TEST-1', event: 'TEST_EMERGENCY', trigger: 'APP_TEST', is_test: true, timestamp: 15 },
        { 'x-device-id': 'WSG-A1', 'x-device-token': VALID_TOKEN_A }
      ),
      { supabase: serviceSupabase, fetchFn: mockFetch as any, nowFn: () => fixedNow, rateLimitMap: new Map() }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isTest).toBe(true);
    expect(body.caregiverEscalationSuppressed).toBe(true);

    // Owner receives test ping; CAREGIVER_ACTIVE does NOT
    const tos = pushedPayloads.map((p) => p.to);
    expect(tos).toEqual(['ExponentPushToken[OWNER_A]']);

    // escalate-emergency also isolates test event cleanly
    pushedPayloads = [];
    const escRes = await handleEscalateEmergency(
      makePostReq(
        'https://example.supabase.co/functions/v1/escalate-emergency',
        { eventId: body.eventId },
        { Authorization: `Bearer jwt:${OWNER_A}` }
      ),
      { supabase: serviceSupabase, fetchFn: mockFetch as any, serviceRoleKey: 'srv-secret' }
    );
    expect(escRes.status).toBe(200);
    expect((await escRes.json()).isolatedTestEvent).toBe(true);
    expect(pushedPayloads).toHaveLength(0);

    // Client EscalationEngineService suppresses countdown on test events
    useEmergencyContactStore.setState({
      contacts: [{ id: 'c1', ownerUserId: OWNER_A, name: 'Caregiver', email: 'c@example.com', relationship: 'Family', priority: 1, isEnabled: true, linkedUserId: CAREGIVER_ACTIVE, createdAt: '', updatedAt: '' }],
      settings: { userId: OWNER_A, automaticEscalationEnabled: true, escalationDelaySeconds: 30, shareLocationOnEmergency: false, notifyOwner: true, escalationStrategy: 'all' },
    });
    const escSpy = jest.spyOn(EscalationEngineService, 'triggerEscalation');
    await EscalationEngineService.startEscalation({
      id: 'emg_test_1',
      deviceId: 'WSG-A1',
      eventType: 'EMERGENCY',
      trigger: 'APP_TEST',
      severity: 'CRITICAL',
      status: 'active',
      timestamp: new Date().toISOString(),
      isTest: true,
    });
    expect(escSpy).not.toHaveBeenCalled();
  });

  test('19. Valid mobile compatibility: SecureTokenStorage & useDeviceStore use RPC vault + ownership transfer cleanly', async () => {
    const ownerAClient = db.createClient('authenticated', OWNER_A);
    jest.spyOn(supabase.auth, 'getUser').mockImplementation(() => ownerAClient.auth.getUser() as any);
    jest.spyOn(supabase, 'rpc').mockImplementation((fn: string, args?: any) => ownerAClient.rpc(fn, args) as any);

    await SecureTokenStorage.saveDeviceToken('WSG-A2', '99887766554433221100aabbccddeeff', ['AA:BB:CC:DD:EE:02'], true);
    expect(db.devices.find((d) => d.id === 'WSG-A2')?.owner_user_id).toBe(OWNER_A);
    expect(db.device_secrets.find((s) => s.device_id === 'WSG-A2')?.token_sha256).toBe(
      db.sha256Hex('99887766554433221100aabbccddeeff')
    );

    const count = await SecureTokenStorage.syncOwnerDeviceTokens();
    expect(count).toBeGreaterThanOrEqual(2);

    // Clear memory & verify owner recovers from vault RPC without querying devices.device_token
    await SecureTokenStorage.removeDeviceToken('WSG-A2');
    const recovered = await SecureTokenStorage.getDeviceToken('WSG-A2');
    expect(recovered).toBe('99887766554433221100aabbccddeeff');

    // Ownership transfer via useDeviceStore invokes RPC cleanly
    jest.spyOn(supabase, 'from').mockImplementation((t: string) => ownerAClient.from(t));
    useDeviceStore.setState({
      devices: [{ deviceId: 'WSG-A2', name: 'Bath 2', model: 'WSG-01', room: 'Bath', isOnline: true, lastSeen: '', sensor: 'LD2410C', connectionType: 'BLE' }],
    });
    const xfer = await useDeviceStore.getState().transferOwnership('WSG-A2', 'ownerB@example.com');
    expect(xfer.success).toBe(true);
    expect(db.devices.find((d) => d.id === 'WSG-A2')?.owner_user_id).toBe(OWNER_B);
  });

  test('20. Migration 12 SQL integrity check: removes permissive policies, isolates secrets, includes rollback', () => {
    const repoRoot = fs.existsSync(path.resolve(process.cwd(), 'docs/migrations/12_phase2a_security_and_ingress.sql'))
      ? process.cwd()
      : path.resolve(process.cwd(), '..');
    const migPath = path.resolve(repoRoot, 'docs/migrations/12_phase2a_security_and_ingress.sql');
    const rollbackPath = path.resolve(repoRoot, 'docs/migrations/12_phase2a_security_and_ingress_rollback.sql');
    const migSql = fs.readFileSync(migPath, 'utf8');
    const rollbackSql = fs.readFileSync(rollbackPath, 'utf8');

    const sqlWithoutComments = migSql.replace(/--.*$/gm, '');
    expect(migSql).toContain('CREATE TABLE IF NOT EXISTS public.device_secrets');
    expect(migSql).toContain('ALTER TABLE public.devices DROP COLUMN IF EXISTS device_token');
    expect(migSql).toContain('REVOKE ALL ON public.device_secrets FROM anon, authenticated');
    expect(migSql).toContain('idx_emergency_events_device_external_id');
    expect(sqlWithoutComments).not.toContain('public.device_shares');
    // Ensure no WITH CHECK (true) is granted to anon or authenticated
    expect(sqlWithoutComments).not.toMatch(/TO\s+(anon|authenticated)[\s\S]{0,120}WITH CHECK\s*\(\s*true\s*\)/i);
    expect(rollbackSql).toContain('ADD COLUMN IF NOT EXISTS device_token TEXT');
    expect(rollbackSql).toContain('DROP TABLE IF EXISTS public.device_secrets');
  });
});
