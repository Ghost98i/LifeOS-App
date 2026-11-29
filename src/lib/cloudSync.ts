import { deleteApp, getApp, getApps, initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  deleteUser,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  inMemoryPersistence,
  onAuthStateChanged,
  reauthenticateWithPopup,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocsFromServer,
  getFirestore,
  initializeFirestore,
  onSnapshot,
  persistentLocalCache,
  persistentMultipleTabManager,
  runTransaction,
  serverTimestamp,
  setDoc,
  writeBatch,
  terminate,
  type Firestore,
} from 'firebase/firestore';
import type { LifeOSState } from '../types';
import { CURRENT_SCHEMA_VERSION, defaultState, normalizeStoredState, uid } from './storage';
import {
  SYNC_MODULES,
  isSyncModuleKey,
  syncModuleData,
  extractPureModuleData,
  type SyncModuleKey,
  type SyncBaselineMap,
  type SyncRevisionMap,
} from './syncModel';
import {
  cryptoSession,
  encodeCloudModuleData,
  decodeCloudModuleData,
  CURRENT_SYNC_PROTOCOL_VERSION,
  loadWrappedKeyEnvelope,
  isCryptoEnvelope,
} from './cryptoCore';
import appletConfig from '../../firebase-applet-config.json';
import { captureDurableCommercial, recoverDurableCommercial, validateDurableCommercial } from './commercialDurable';
import type { CommercialPilotSnapshot } from './commercialPilot';
import { connectFirestoreEmulator } from 'firebase/firestore';
import { compactGymSyncMetadata } from './gymSync';

export type CloudSyncStatus =
  | 'unavailable'
  | 'signed-out'
  | 'connecting'
  | 'saving'
  | 'synced'
  | 'offline'
  | 'locked'
  | 'conflict'
  | 'error';

/** Explicit error thrown ONLY when an E2EE-protected operation lacks an unlocked session key. */
export class VaultLockedSyncError extends Error {
  constructor(message = 'Desbloqueá la sesión para sincronizar') {
    super(message);
    this.name = 'VaultLockedSyncError';
  }
}

/**
 * Classifies whether a sync error is a genuine vault-lock error requiring the user's
 * vault password / recovery key. Operational errors (size, quota, network, validation,
 * rules) MUST NEVER return true — and if the vault is already unlocked, ALWAYS returns false.
 */
export function isVaultLockSyncError(error: unknown, isVaultUnlocked = false): boolean {
  if (isVaultUnlocked) return false;
  if (error instanceof VaultLockedSyncError) return true;
  const message = typeof error === 'string'
    ? error
    : (error instanceof Error ? error.message : '');
  if (!message) return false;
  const normalized = message.toLowerCase();
  return (
    normalized.includes('desbloqueá la sesión') ||
    normalized.includes('desbloqueá el cifrado') ||
    normalized.includes('desbloqueá tus datos')
  );
}

/**
 * Determines whether the UI should render the red vault-locked banner.
 * Guarantees that operational write failures NEVER hijack the UI into a vault password loop.
 */
export function shouldShowVaultLockBanner(params: {
  syncStatus: CloudSyncStatus;
  syncErrorMessage: string | null;
  isVaultUnlocked: boolean;
}): boolean {
  const { syncStatus, syncErrorMessage, isVaultUnlocked } = params;
  if (isVaultUnlocked) return false;
  if (syncStatus === 'locked') {
    return !syncErrorMessage || isVaultLockSyncError(syncErrorMessage, false);
  }
  if (syncStatus === 'error') {
    return isVaultLockSyncError(syncErrorMessage, false);
  }
  return false;
}

/** A remote acknowledgement cannot confirm newer local work still waiting to upload. */
export function cloudStatusWithLocalChanges(remote: CloudSyncStatus, local: {
  queued: boolean; pending: boolean; failed: boolean; blocked: boolean;
}): CloudSyncStatus {
  if (local.blocked) return 'conflict';
  if (remote !== 'synced') return remote;
  if (local.failed) return 'error';
  return local.queued || local.pending ? 'saving' : 'synced';
}

export const GYM_CHUNK_SIZE = 10;
export const GYM_METRICS_CHUNK_SIZE = 1000;
/** Target uncompressed byte cap per gym document/chunk (leaves generous headroom below Firestore's 1 MiB cap). */
export const GYM_TARGET_CHUNK_RAW_BYTES = 250 * 1024;
/** Hard post-encryption serialized byte cap per Firestore document (well below 1 MiB = 1,048,576 bytes). */
export const GYM_MAX_DOC_ENCODED_BYTES = 700 * 1024;
/** Legacy unchunkable raw payload guard threshold. */
export const GYM_MAX_PRIMARY_RAW_BYTES = 900 * 1024;

export interface GymChunkManifest {
  v: 1;
  historyCount: number;
  weightCount: number;
  measurementCount: number;
}

export interface SplitGymResult {
  primaryGym: Record<string, unknown>;
  historyChunks: any[][];
  weightChunks: any[][];
  measurementChunks: any[][];
}

export interface SplitGymOptions {
  includeManifest?: boolean;
  targetRawBytes?: number;
}

export function measureUtf8Bytes(str: string): number {
  return typeof Buffer !== 'undefined'
    ? Buffer.byteLength(str, 'utf8')
    : new TextEncoder().encode(str).length;
}

export function measureSerializedBytes(value: unknown): number {
  const serialized = JSON.stringify(value);
  if (typeof serialized !== 'string') return 0;
  return measureUtf8Bytes(serialized);
}

function divideArrayByCountAndBytes<T>(
  items: T[],
  maxCount: number,
  maxRawBytes: number,
  propName: string
): T[][] {
  if (!Array.isArray(items) || items.length === 0) {
    return [[]];
  }
  const chunks: T[][] = [];
  let current: T[] = [];
  let currentBytes = measureUtf8Bytes(`{"${propName}":[]}`);

  for (const item of items) {
    const itemBytes = measureSerializedBytes(item) + 1;
    if (
      current.length > 0 &&
      (current.length >= maxCount || currentBytes + itemBytes > maxRawBytes)
    ) {
      chunks.push(current);
      current = [];
      currentBytes = measureUtf8Bytes(`{"${propName}":[]}`);
    }
    current.push(item);
    currentBytes += itemBytes;
  }

  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks.length > 0 ? chunks : [[]];
}

function isWrappedGymModulePayload(gymData: Record<string, unknown>): boolean {
  return Boolean(
    gymData &&
    typeof gymData.gym === 'object' &&
    gymData.gym !== null &&
    !Array.isArray(gymData.gym) &&
    !Array.isArray(gymData.sessions)
  );
}

export function splitGymData(
  gymData: Record<string, unknown>,
  options?: SplitGymOptions
): SplitGymResult {
  const targetRawBytes = options?.targetRawBytes ?? GYM_TARGET_CHUNK_RAW_BYTES;
  const wrapped = isWrappedGymModulePayload(gymData);
  const innerSource = wrapped
    ? { ...(gymData.gym as Record<string, unknown>) }
    : { ...gymData };

  delete innerSource._gymChunks;

  const sessions = Array.isArray(innerSource.sessions) ? innerSource.sessions : [];
  const weights = Array.isArray(innerSource.weight) ? innerSource.weight : [];
  const measurements = Array.isArray(innerSource.measurements) ? innerSource.measurements : [];

  // Compact unbounded _sync metadata on wrapped module payloads so primaryGym never bloats
  if (wrapped && innerSource._sync) {
    const compacted = compactGymSyncMetadata({
      sessions: sessions as LifeOSState['gym']['sessions'],
      _sync: innerSource._sync as LifeOSState['gym']['_sync'],
    });
    if (compacted) innerSource._sync = compacted;
    else delete innerSource._sync;
  }

  const sessionChunks = divideArrayByCountAndBytes(sessions, GYM_CHUNK_SIZE, targetRawBytes, 'sessions');
  let primarySessions = sessionChunks[0] || [];
  let historyChunks = sessionChunks.slice(1);

  const weightAllChunks = divideArrayByCountAndBytes(weights, GYM_METRICS_CHUNK_SIZE, targetRawBytes, 'weight');
  let primaryWeights = weightAllChunks[0] || [];
  let weightChunks = weightAllChunks.slice(1);

  const measurementAllChunks = divideArrayByCountAndBytes(measurements, GYM_METRICS_CHUNK_SIZE, targetRawBytes, 'measurements');
  let primaryMeasurements = measurementAllChunks[0] || [];
  let measurementChunks = measurementAllChunks.slice(1);

  const buildPrimary = (): Record<string, unknown> => {
    const inner: Record<string, unknown> = {
      ...innerSource,
      sessions: primarySessions,
      weight: primaryWeights,
      measurements: primaryMeasurements,
    };
    const hasChunks = historyChunks.length > 0 || weightChunks.length > 0 || measurementChunks.length > 0;
    if (wrapped && (hasChunks || options?.includeManifest)) {
      const manifest: GymChunkManifest = {
        v: 1,
        historyCount: historyChunks.length,
        weightCount: weightChunks.length,
        measurementCount: measurementChunks.length,
      };
      inner._gymChunks = manifest;
    }
    return wrapped ? { ...gymData, gym: inner } : inner;
  };

  // Ensure primaryGym (including routines, settings, compacted _sync, weights, measurements)
  // stays within targetRawBytes by moving excess primary items into chunks if needed.
  if (wrapped) {
    let candidate = buildPrimary();
    if (measureSerializedBytes(candidate) > targetRawBytes && primarySessions.length > 0) {
      const overflowSessions: any[] = [];
      while (primarySessions.length > 0 && measureSerializedBytes(candidate) > targetRawBytes) {
        overflowSessions.unshift(primarySessions[primarySessions.length - 1]);
        primarySessions = primarySessions.slice(0, -1);
        const repacked = divideArrayByCountAndBytes(
          [...overflowSessions, ...historyChunks.flat()],
          GYM_CHUNK_SIZE,
          targetRawBytes,
          'sessions'
        );
        historyChunks = repacked[0]?.length ? repacked : [];
        candidate = buildPrimary();
      }
    }
    if (measureSerializedBytes(candidate) > targetRawBytes && primaryWeights.length > 0) {
      const repacked = divideArrayByCountAndBytes(weights, GYM_METRICS_CHUNK_SIZE, targetRawBytes, 'weight');
      primaryWeights = [];
      weightChunks = repacked[0]?.length ? repacked : [];
      candidate = buildPrimary();
    }
    if (measureSerializedBytes(candidate) > targetRawBytes && primaryMeasurements.length > 0) {
      const repacked = divideArrayByCountAndBytes(measurements, GYM_METRICS_CHUNK_SIZE, targetRawBytes, 'measurements');
      primaryMeasurements = [];
      measurementChunks = repacked[0]?.length ? repacked : [];
      candidate = buildPrimary();
    }
    return {
      primaryGym: candidate,
      historyChunks,
      weightChunks,
      measurementChunks,
    };
  }

  return {
    primaryGym: buildPrimary(),
    historyChunks,
    weightChunks,
    measurementChunks,
  };
}

/**
 * Divides an array of gym sessions into chunks of GYM_CHUNK_SIZE (10).
 * - Index 0: Most recent sessions (up to 10) destined for primary document 'lifeosModules/gym'.
 * - Index 1..N: Older chunks destined for 'lifeosModules/gym_history_chunk_0', '_1', etc.
 * Invariant: divideSessions(sessions).flat() === sessions.
 */
export function divideSessions<T = unknown>(sessions: T[] = []): T[][] {
  if (!Array.isArray(sessions) || sessions.length === 0) {
    return [[]];
  }
  const chunks: T[][] = [];
  for (let i = 0; i < sessions.length; i += GYM_CHUNK_SIZE) {
    chunks.push(sessions.slice(i, i + GYM_CHUNK_SIZE));
  }
  return chunks;
}
function hashString(str: string): string {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash) + str.charCodeAt(i);
    hash |= 0;
  }
  return `${str.length}_${hash}`;
}

let chunkWriterForTesting: ((docId: string, payload: any) => Promise<void>) | null = null;
export function setChunkWriterForTesting(writer: ((docId: string, payload: any) => Promise<void>) | null) {
  chunkWriterForTesting = writer;
}

let firestoreDbForTesting: Firestore | null = null;
export function setFirestoreDbForTesting(db: Firestore | null) {
  firestoreDbForTesting = db;
}

let transactionRunnerForTesting: ((db: Firestore, updateFunction: (transaction: any) => Promise<any>) => Promise<any>) | null = null;
export function setTransactionRunnerForTesting(runner: ((db: Firestore, updateFunction: (transaction: any) => Promise<any>) => Promise<any>) | null) {
  transactionRunnerForTesting = runner;
}

export interface PreparedGymChunkEntry {
  docId: string;
  storageKey: string;
  chunkHash: string;
  payload: Record<string, unknown>;
  encodedBytes: number;
}

/**
 * Encodes gym chunks and guarantees that EVERY single Firestore chunk document
 * stays strictly below `GYM_MAX_DOC_ENCODED_BYTES` (700 KB) AFTER serialization & E2EE encryption.
 * If an incompressible chunk exceeds the post-encryption cap and has >1 item, it splits dynamically.
 */
export async function prepareEncodedGymChunks(
  userId: string,
  chunks: any[][],
  sessionKey: CryptoKey | null,
  deviceId: string,
  clientUpdatedAt: number,
  propName: 'sessions' | 'weight' | 'measurements' = 'sessions',
  prefix: string = 'gym_history_chunk'
): Promise<{ finalChunks: any[][]; entries: PreparedGymChunkEntry[] }> {
  const queue: any[][] = chunks.filter((c) => Array.isArray(c) && c.length > 0).map((c) => [...c]);
  const finalChunks: any[][] = [];
  const entries: PreparedGymChunkEntry[] = [];

  let cursor = 0;
  while (cursor < queue.length) {
    if (isCloudSyncSuspended()) {
      return { finalChunks, entries };
    }
    const items = queue[cursor];
    const chunkIndex = finalChunks.length;
    const chunkDocId = `${prefix}_${chunkIndex}`;
    const chunkContent = { [propName]: items };
    const cleanChunk = cleanForFirestore(chunkContent);
    const chunkSerialized = JSON.stringify(cleanChunk);
    const chunkHash = hashString(chunkSerialized);
    const storageKey = prefix === 'gym_history_chunk'
      ? `lifeos_gym_chunk_hash_${userId}_${chunkIndex}`
      : `lifeos_${prefix}_hash_${userId}_${chunkIndex}`;

    const { data: chunkEnvelope, isEncrypted } = await encodeCloudModuleData(
      cleanChunk,
      chunkDocId,
      userId,
      sessionKey
    );

    const payloadWithoutServerTs = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      syncProtocolVersion: isEncrypted ? CURRENT_SYNC_PROTOCOL_VERSION : 1,
      isEncrypted: Boolean(isEncrypted),
      module: chunkDocId,
      data: chunkEnvelope,
      revision: `${clientUpdatedAt + chunkIndex + 1}-${deviceId}-${uid()}`,
      deviceId,
      clientUpdatedAt: clientUpdatedAt + chunkIndex + 1,
    };

    const encodedBytes = measureSerializedBytes(payloadWithoutServerTs);
    if (encodedBytes > GYM_MAX_DOC_ENCODED_BYTES) {
      if (items.length > 1) {
        const mid = Math.ceil(items.length / 2);
        queue.splice(cursor, 1, items.slice(0, mid), items.slice(mid));
        continue;
      }
      throw new Error(
        `Un registro individual de gimnasio (${chunkDocId}) supera el límite seguro de sincronización en la nube (${Math.round(encodedBytes / 1024)} KB).`
      );
    }

    finalChunks.push(items);
    entries.push({
      docId: chunkDocId,
      storageKey,
      chunkHash,
      encodedBytes,
      payload: {
        ...payloadWithoutServerTs,
        updatedAt: serverTimestamp(),
      },
    });
    cursor += 1;
  }

  return { finalChunks, entries };
}

export async function persistPreparedGymChunks(
  userId: string,
  entries: PreparedGymChunkEntry[],
  db: Firestore
): Promise<void> {
  for (const entry of entries) {
    if (isCloudSyncSuspended()) {
      return;
    }
    const prevHash = typeof localStorage !== 'undefined' ? localStorage.getItem(entry.storageKey) : null;
    if (prevHash === entry.chunkHash) {
      continue;
    }
    try {
      if (isCloudSyncSuspended()) {
        return;
      }
      if (chunkWriterForTesting) {
        await chunkWriterForTesting(entry.docId, entry.payload);
      } else {
        await setDoc(doc(modulesCollection(userId, db), entry.docId), entry.payload);
      }
      if (!isCloudSyncSuspended() && typeof localStorage !== 'undefined') {
        localStorage.setItem(entry.storageKey, entry.chunkHash);
      }
    } catch (err) {
      console.error(`Error persistiendo ${entry.docId}:`, err);
      throw err;
    }
  }
}

export async function persistGymHistoryChunks(
  userId: string,
  chunks: any[][],
  db: Firestore,
  sessionKey: CryptoKey | null,
  deviceId: string,
  clientUpdatedAt: number,
  propName: 'sessions' | 'weight' | 'measurements' = 'sessions',
  prefix: string = 'gym_history_chunk'
): Promise<void> {
  if (isCloudSyncSuspended()) {
    return;
  }
  const { entries } = await prepareEncodedGymChunks(
    userId,
    chunks,
    sessionKey,
    deviceId,
    clientUpdatedAt,
    propName,
    prefix
  );
  await persistPreparedGymChunks(userId, entries, db);
}

export interface CloudGymChunkDoc {
  docId: string;
  kind: 'history' | 'weight' | 'measurements';
  index: number;
  data: unknown;
  revision: string;
  isEncrypted?: boolean;
  syncProtocolVersion?: number;
}

const GYM_CHUNK_DOC_ID_RE = /^gym_(history|weight|measurements?)_chunk_([0-9]+)$/;

export function parseGymChunkDocId(
  docId: string
): { kind: 'history' | 'weight' | 'measurements'; index: number } | null {
  const match = GYM_CHUNK_DOC_ID_RE.exec(docId);
  if (!match) return null;
  const rawKind = match[1];
  const index = Number(match[2]);
  if (!Number.isSafeInteger(index) || index < 0) return null;
  const kind: 'history' | 'weight' | 'measurements' =
    rawKind === 'history' ? 'history' : rawKind === 'weight' ? 'weight' : 'measurements';
  return { kind, index };
}

export function isGymChunkDocId(docId: string): boolean {
  return parseGymChunkDocId(docId) !== null;
}

export type RehydrateGymResult =
  | { status: 'ok'; data: unknown }
  | { status: 'locked' }
  | { status: 'corrupted'; docId: string; reasonCode?: string }
  | { status: 'incomplete'; missingDocIds: string[] };

function parseGymChunkManifest(gymObj: Record<string, unknown>): GymChunkManifest | null {
  const raw = gymObj._gymChunks;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const cand = raw as Record<string, unknown>;
  if (
    cand.v !== 1 ||
    !Number.isSafeInteger(cand.historyCount) || Number(cand.historyCount) < 0 ||
    !Number.isSafeInteger(cand.weightCount) || Number(cand.weightCount) < 0 ||
    !Number.isSafeInteger(cand.measurementCount) || Number(cand.measurementCount) < 0
  ) {
    return null;
  }
  return {
    v: 1,
    historyCount: Number(cand.historyCount),
    weightCount: Number(cand.weightCount),
    measurementCount: Number(cand.measurementCount),
  };
}

function mergeUniqueById<T extends { id?: unknown }>(lists: T[][]): T[] {
  const result: T[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item && typeof item === 'object' && typeof item.id === 'string' && item.id) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
      }
      result.push(item);
    }
  }
  return result;
}

function mergeUniqueByDate<T extends { date?: unknown }>(lists: T[][]): T[] {
  const result: T[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item && typeof item === 'object' && typeof item.date === 'string' && item.date) {
        if (seen.has(item.date)) continue;
        seen.add(item.date);
      }
      result.push(item);
    }
  }
  return result;
}

/**
 * Reassembles a full `gym` module payload from its primary head document + encrypted/plaintext chunks.
 * - Backward compatible with legacy inline accounts (no `_gymChunks`, no chunk docs).
 * - Backward compatible with legacy chunked accounts (no `_gymChunks`, existing `gym_history_chunk_*`).
 * - Manifest-exact for chunked accounts (`_gymChunks` ignores stale trailing chunks when sessions were deleted).
 */
export async function rehydrateGymModuleFromChunks(
  decodedGymModuleData: unknown,
  chunkDocs: CloudGymChunkDoc[],
  userId: string,
  sessionKey: CryptoKey | null | undefined,
  missingChunkFetcher?: (docId: string) => Promise<CloudGymChunkDoc | null>
): Promise<RehydrateGymResult> {
  if (!decodedGymModuleData || typeof decodedGymModuleData !== 'object' || Array.isArray(decodedGymModuleData)) {
    return { status: 'ok', data: decodedGymModuleData };
  }
  const moduleRecord = decodedGymModuleData as Record<string, unknown>;
  const rawGym = moduleRecord.gym;
  if (!rawGym || typeof rawGym !== 'object' || Array.isArray(rawGym)) {
    return { status: 'ok', data: decodedGymModuleData };
  }

  const gymObj = { ...(rawGym as Record<string, unknown>) };
  const manifest = parseGymChunkManifest(gymObj);
  delete gymObj._gymChunks;

  const byDocId = new Map<string, CloudGymChunkDoc>();
  for (const docItem of chunkDocs) {
    byDocId.set(docItem.docId, docItem);
  }

  const selectChunks = async (
    kind: 'history' | 'weight' | 'measurements',
    expectedCount: number | null,
    docIdCandidates: (idx: number) => string[]
  ): Promise<
    | { ok: true; items: any[][] }
    | { ok: false; result: RehydrateGymResult }
  > => {
    const selectedDocs: CloudGymChunkDoc[] = [];
    if (expectedCount !== null) {
      const missing: string[] = [];
      for (let idx = 0; idx < expectedCount; idx++) {
        const candidates = docIdCandidates(idx);
        let found: CloudGymChunkDoc | null = null;
        for (const id of candidates) {
          const hit = byDocId.get(id);
          if (hit) {
            found = hit;
            break;
          }
        }
        if (!found && missingChunkFetcher) {
          for (const id of candidates) {
            try {
              const fetched = await missingChunkFetcher(id);
              if (fetched) {
                found = fetched;
                byDocId.set(fetched.docId, fetched);
                break;
              }
            } catch {
              // keep trying fallback candidate
            }
          }
        }
        if (!found) {
          missing.push(candidates[0]);
        } else {
          selectedDocs.push(found);
        }
      }
      if (missing.length > 0) {
        return { ok: false, result: { status: 'incomplete', missingDocIds: missing } };
      }
    } else {
      const legacyDocs = chunkDocs
        .filter((d) => d.kind === kind)
        .sort((a, b) => a.index - b.index);
      selectedDocs.push(...legacyDocs);
    }

    const decodedLists: any[][] = [];
    const propName = kind === 'history' ? 'sessions' : kind === 'weight' ? 'weight' : 'measurements';
    for (const chunkDoc of selectedDocs) {
      if (chunkDoc.isEncrypted && !sessionKey) {
        return { ok: false, result: { status: 'locked' } };
      }
      const decoded = await decodeCloudModuleData(chunkDoc.data, chunkDoc.docId, userId, sessionKey);
      if (decoded.mode === 'locked') {
        return { ok: false, result: { status: 'locked' } };
      }
      if (decoded.mode === 'corrupted') {
        return {
          ok: false,
          result: { status: 'corrupted', docId: chunkDoc.docId, reasonCode: decoded.reasonCode },
        };
      }
      const rawContent = decoded.data as Record<string, unknown> | unknown[];
      const arr = Array.isArray(rawContent)
        ? rawContent
        : (rawContent && Array.isArray(rawContent[propName]) ? (rawContent[propName] as unknown[]) : []);
      decodedLists.push(arr);
    }

    return { ok: true, items: decodedLists };
  };

  if (!manifest && chunkDocs.length === 0) {
    return { status: 'ok', data: { ...moduleRecord, gym: gymObj } };
  }

  const historyRes = await selectChunks(
    'history',
    manifest ? manifest.historyCount : null,
    (idx) => [`gym_history_chunk_${idx}`]
  );
  if (historyRes.ok === false) return historyRes.result;

  const weightRes = await selectChunks(
    'weight',
    manifest ? manifest.weightCount : null,
    (idx) => [`gym_weight_chunk_${idx}`]
  );
  if (weightRes.ok === false) return weightRes.result;

  const measurementRes = await selectChunks(
    'measurements',
    manifest ? manifest.measurementCount : null,
    (idx) => [`gym_measurements_chunk_${idx}`, `gym_measurement_chunk_${idx}`]
  );
  if (measurementRes.ok === false) return measurementRes.result;

  const primarySessions = Array.isArray(gymObj.sessions) ? gymObj.sessions : [];
  const primaryWeights = Array.isArray(gymObj.weight) ? gymObj.weight : [];
  const primaryMeasurements = Array.isArray(gymObj.measurements) ? gymObj.measurements : [];

  gymObj.sessions = historyRes.items.length > 0
    ? mergeUniqueById([primarySessions, ...historyRes.items])
    : primarySessions;
  gymObj.weight = weightRes.items.length > 0
    ? mergeUniqueByDate([primaryWeights, ...weightRes.items])
    : primaryWeights;
  gymObj.measurements = measurementRes.items.length > 0
    ? mergeUniqueByDate([primaryMeasurements, ...measurementRes.items])
    : primaryMeasurements;

  return {
    status: 'ok',
    data: {
      ...moduleRecord,
      gym: gymObj,
    },
  };
}

export interface GymHistoryChunkResult {
  status: 'success' | 'locked' | 'error';
  sessions?: any[];
  message?: string;
}

export async function fetchGymHistoryChunk(
  userId: string,
  chunkIndex: number,
  sessionKey?: CryptoKey | null
): Promise<GymHistoryChunkResult> {
  if (!cloudSyncConfigured) {
    return { status: 'error', message: 'Sincronización en la nube no configurada.' };
  }
  try {
    const { db } = services();
    const docId = `gym_history_chunk_${chunkIndex}`;
    const snap = await getDoc(doc(modulesCollection(userId, db), docId));
    if (!snap.exists()) {
      return { status: 'success', sessions: [] };
    }
    const docData = snap.data();
    const activeKey = sessionKey !== undefined ? sessionKey : cryptoSession.getKey(userId);
    if (docData?.isEncrypted && !activeKey) {
      return { status: 'locked', message: 'Desbloqueá la sesión para ver el historial completo.' };
    }

    const decoded = await decodeCloudModuleData(docData?.data, docId, userId, activeKey);
    if (decoded.mode === 'locked') {
      return { status: 'locked', message: 'Desbloqueá la sesión para ver el historial completo.' };
    }
    if (decoded.mode === 'corrupted') {
      return { status: 'error', message: 'Error de integridad al descifrar el fragmento de historial.' };
    }

    const rawContent = decoded.data as { sessions?: any[] } | any[];
    const sessions = Array.isArray(rawContent)
      ? rawContent
      : (rawContent && Array.isArray(rawContent.sessions) ? rawContent.sessions : []);

    return { status: 'success', sessions };
  } catch (err: any) {
    return { status: 'error', message: err?.message || 'Error al obtener el fragmento de historial.' };
  }
}

export interface CloudUser {
  uid: string;
  name: string;
  email: string;
  photoURL: string;
}

export interface CloudModuleHead {
  module: SyncModuleKey;
  data: unknown;
  revision: string;
  parentRevision: string | null;
  deviceId: string;
  clientUpdatedAt: number;
  fromCache: boolean;
  pendingWrites: boolean;
  syncProtocolVersion?: number;
  commercialProtocolVersion?: unknown;
  isEncrypted?: boolean;
}

export interface CloudModulesSnapshot {
  heads: CloudModuleHead[];
  gymChunks?: CloudGymChunkDoc[];
  fromCache: boolean;
  pendingWrites: boolean;
}

export interface PreparedCloudWrite {
  module: SyncModuleKey;
  revision: string;
  parentRevision: string | null;
}

export interface CloudWriteBatch {
  writes: PreparedCloudWrite[];
  completion: Promise<void>;
}

export class ResaleRevisionConflict extends Error {
  constructor(readonly modules: SyncModuleKey[]) { super(`Divergencia transaccional: ${modules.join(', ')}`); }
}
export class ResaleProtocolConflict extends Error {
  constructor(readonly modules: SyncModuleKey[]) {
    super(`Mi negocio requiere una versión más reciente de Celestian para sincronizar. Los cambios locales siguen pendientes (${modules.join(', ')}).`);
  }
}
export class CloudRevisionConflict extends Error {
  constructor(readonly modules: SyncModuleKey[]) { super(`Divergencia transaccional: ${modules.join(', ')}`); }
}
export class CloudProtocolConflict extends Error {
  constructor(readonly modules: SyncModuleKey[]) { super(`Protocolo remoto incompatible: ${modules.join(', ')}`); }
}

/** Reject unsupported or damaged heads before they can be normalized into empty data. */
export function assertReadableCloudModule(module: SyncModuleKey, payload: Record<string, unknown>): void {
  const protocol = payload.syncProtocolVersion ?? 1;
  const commercial = payload.commercialProtocolVersion;
  const supportedProtocol = Number.isSafeInteger(protocol) && Number(protocol) >= 1
    && (Number(protocol) <= CURRENT_SYNC_PROTOCOL_VERSION
      || (protocol === 3 && commercial === 1 && (module === 'resale' || module === 'finance')));
  if (!supportedProtocol || (commercial !== undefined && (commercial !== 1 || !['resale', 'finance'].includes(module)))
    || typeof payload.revision !== 'string' || !payload.revision || !('data' in payload)
    || (payload.isEncrypted === true && !isCryptoEnvelope(payload.data))
    || (Number(protocol) >= 2 && payload.isEncrypted !== true)) {
    throw new CloudProtocolConflict([module]);
  }
}

export function isPermissionDenied(error: unknown): boolean {
  if (isFirestorePermissionDenied(error)) return true;
  if (error && typeof error === 'object') {
    const err = error as { code?: unknown; message?: unknown };
    if (err.code === 'permission-denied' || err.code === 'firestore/permission-denied') return true;
    if (typeof err.message === 'string' && (
      err.message.includes('permission-denied') ||
      err.message.includes('Missing or insufficient permissions')
    )) {
      return true;
    }
  }
  return false;
}

export function isFirestorePermissionDenied(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('code' in error)) return false;
  return error.code === 'permission-denied' || error.code === 'firestore/permission-denied';
}

export function classifyTransactionalRevisions(
  expected: Array<{ module: SyncModuleKey; revision: string | null }>,
  actual: Array<{ revision: string | null; protocol: unknown; commercialProtocol?: unknown }>,
): { diverged: SyncModuleKey[]; incompatible: SyncModuleKey[] } {
  return {
    diverged: expected.filter((entry, index) => entry.revision !== actual[index]?.revision).map((entry) => entry.module),
    incompatible: expected.filter((_, index) => {
      const protocol = actual[index]?.protocol;
      return typeof protocol !== 'number' || !Number.isSafeInteger(protocol) ||
        protocol < 1 || protocol > CURRENT_SYNC_PROTOCOL_VERSION ||
        actual[index]?.commercialProtocol !== undefined;
    }).map((entry) => entry.module),
  };
}

/**
 * Splits large module lists into transactional chunks (default max 5 modules) so
 * Firestore Security Rules never exceed the 20 exists()/get() service-call limit
 * or the 1000-expression evaluation limit when updating existing module documents.
 * Always keeps 'resale' and 'finance' in the same chunk to preserve atomic commercial/finance writes.
 */
export function chunkSyncModulesForTransaction(
  modules: SyncModuleKey[],
  maxChunkSize = 5,
): SyncModuleKey[][] {
  const unique = [...new Set<SyncModuleKey>(modules)];
  if (unique.length <= maxChunkSize) return unique.length > 0 ? [unique] : [];
  const remaining = [...unique];
  const chunks: SyncModuleKey[][] = [];
  if (remaining.includes('resale') && remaining.includes('finance')) {
    const pair: SyncModuleKey[] = [];
    for (const mod of [...remaining]) {
      if (mod === 'resale' || mod === 'finance') {
        pair.push(mod);
        remaining.splice(remaining.indexOf(mod), 1);
      }
    }
    chunks.push(pair);
  }
  while (remaining.length > 0) {
    chunks.push(remaining.splice(0, maxChunkSize));
  }
  return chunks;
}

const DEFAULT_FIREBASE_CONFIG = {
  projectId: 'lifeosanywhere',
  appId: '1:177511653491:web:e1242266f2b7620ae60a06',
  apiKey: 'AIzaSyAMZHa2xmHslOVKzxIp4SpBYeLJdT-aruQ',
  authDomain: 'lifeosanywhere.firebaseapp.com',
  storageBucket: 'lifeosanywhere.firebasestorage.app',
  messagingSenderId: '177511653491',
  measurementId: 'G-YST3MQ8V9R',
};

const metaEnv: Record<string, string | undefined> =
  typeof import.meta !== 'undefined' && (import.meta as any).env
    ? (import.meta as any).env
    : (typeof process !== 'undefined' && process.env ? (process.env as Record<string, string | undefined>) : {});

const config = {
  apiKey: metaEnv.VITE_FIREBASE_API_KEY || appletConfig.apiKey || DEFAULT_FIREBASE_CONFIG.apiKey,
  authDomain: metaEnv.VITE_FIREBASE_AUTH_DOMAIN || appletConfig.authDomain || DEFAULT_FIREBASE_CONFIG.authDomain,
  projectId: metaEnv.VITE_FIREBASE_PROJECT_ID || appletConfig.projectId || DEFAULT_FIREBASE_CONFIG.projectId,
  storageBucket: metaEnv.VITE_FIREBASE_STORAGE_BUCKET || appletConfig.storageBucket || DEFAULT_FIREBASE_CONFIG.storageBucket,
  messagingSenderId: metaEnv.VITE_FIREBASE_MESSAGING_SENDER_ID || appletConfig.messagingSenderId || DEFAULT_FIREBASE_CONFIG.messagingSenderId,
  appId: metaEnv.VITE_FIREBASE_APP_ID || appletConfig.appId || DEFAULT_FIREBASE_CONFIG.appId,
};

const isPortable = typeof __LIFEOS_PORTABLE__ !== 'undefined' && Boolean(__LIFEOS_PORTABLE__);

export const cloudSyncConfigured =
  !isPortable &&
  Boolean(config.apiKey && config.authDomain && config.projectId && config.appId);

const DEVICE_KEY = 'lifeos-device-id-v1';
const PAIRED_USER_KEY = 'lifeos-cloud-paired-user-v2';
const LAST_USER_KEY = 'lifeos-cloud-last-user-v2';
const REVISION_KEY = 'lifeos-cloud-revisions-v2';
const BASELINE_KEY = 'lifeos-cloud-baselines-v2';

let firestore: Firestore | null = null;
let persistenceReady: Promise<void> | null = null;
let authEmulatorConnected = false;
const useDevelopmentEmulators = metaEnv.DEV && metaEnv.VITE_FIREBASE_EMULATORS === '1';

function services() {
  // Node tests must never fall through to the public Firebase configuration.
  // Emulator suites connect these services explicitly after initialization.
  if (typeof window === 'undefined' && typeof process !== 'undefined' && process.env.NODE_TEST_CONTEXT
    && (config.projectId !== 'demo-lifeos'
      || !isExpectedLocalEndpoint(process.env.FIRESTORE_EMULATOR_HOST, 8080)
      || !isExpectedLocalEndpoint(process.env.FIREBASE_AUTH_EMULATOR_HOST, 9099))) {
    throw new Error('Las pruebas de Firebase requieren demo-lifeos y los emuladores locales de Auth y Firestore.');
  }
  if (!cloudSyncConfigured) throw new Error('LifeOS Anywhere todavía no está configurado.');

  if (useDevelopmentEmulators && (config.projectId !== 'demo-lifeos'
    || (typeof window !== 'undefined' && !['localhost', '127.0.0.1'].includes(window.location.hostname))))
    throw new Error('Los emuladores requieren demo-lifeos en localhost.');
  const app = getApps().some(candidate => candidate.name === '[DEFAULT]') ? getApp() : initializeApp(config);
  const auth = getAuth(app);
  if (useDevelopmentEmulators && !authEmulatorConnected) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    authEmulatorConnected = true;
  }
  persistenceReady ||= setPersistence(auth, browserLocalPersistence).catch(() => undefined);

  if (!firestore) {
    try {
      firestore = initializeFirestore(app, {
        localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
        ignoreUndefinedProperties: true,
      });
    } catch {
      firestore = getFirestore(app);
    }
    if (useDevelopmentEmulators) connectFirestoreEmulator(firestore, '127.0.0.1', 8080);
  }

  return { auth, db: firestore };
}

export function getFirestoreDb(): Firestore {
  return services().db;
}

function toCloudUser(user: User | null): CloudUser | null {
  if (!user) return null;
  return {
    uid: user.uid,
    name: user.displayName || '',
    email: user.email || '',
    photoURL: user.photoURL || '',
  };
}

export function getOrCreateDeviceId(): string {
  const current = localStorage.getItem(DEVICE_KEY);
  if (current) return current;
  const generated = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `device-${uid()}-${uid()}`;
  localStorage.setItem(DEVICE_KEY, generated);
  return generated;
}

export function getLastCloudUserId(): string | null {
  return localStorage.getItem(LAST_USER_KEY);
}

export function markLastCloudUserId(userId: string): void {
  localStorage.setItem(LAST_USER_KEY, userId);
}

export function isCloudPaired(userId: string): boolean {
  return localStorage.getItem(`${PAIRED_USER_KEY}:${userId}`) === 'true';
}

export function markCloudPaired(userId: string): void {
  localStorage.setItem(`${PAIRED_USER_KEY}:${userId}`, 'true');
}

export function loadCloudRevisions(userId: string): SyncRevisionMap {
  try {
    const parsed = JSON.parse(localStorage.getItem(`${REVISION_KEY}:${userId}`) || '{}') as Record<string, unknown>;
    return Object.fromEntries(Object.entries(parsed).filter(([key, value]) => isSyncModuleKey(key) && typeof value === 'string')) as SyncRevisionMap;
  } catch {
    return {};
  }
}

export function saveCloudRevisions(userId: string, revisions: SyncRevisionMap): void {
  localStorage.setItem(`${REVISION_KEY}:${userId}`, JSON.stringify(revisions));
}

export function loadCloudBaselines(userId: string): SyncBaselineMap {
  try {
    const parsed = JSON.parse(localStorage.getItem(`${BASELINE_KEY}:${userId}`) || '{}') as Record<string, unknown>;
    return Object.fromEntries(Object.entries(parsed).filter(([key, value]) => isSyncModuleKey(key) && typeof value === 'string')) as SyncBaselineMap;
  } catch {
    return {};
  }
}

export function saveCloudBaselines(userId: string, baselines: SyncBaselineMap): void {
  localStorage.setItem(`${BASELINE_KEY}:${userId}`, JSON.stringify(baselines));
}

const BASELINE_DATA_KEY = 'lifeos-cloud-baselinedata-v2';

export function loadCloudBaselineData(userId: string): Partial<Record<SyncModuleKey, unknown>> {
  try {
    const parsed = JSON.parse(localStorage.getItem(`${BASELINE_DATA_KEY}:${userId}`) || '{}') as Record<string, unknown>;
    return Object.fromEntries(Object.entries(parsed).filter(([key]) => isSyncModuleKey(key))) as Partial<Record<SyncModuleKey, unknown>>;
  } catch {
    return {};
  }
}

export function saveCloudBaselineData(userId: string, data: Partial<Record<SyncModuleKey, unknown>>): void {
  try {
    let toStore = data;
    const rawGymWrapper = data.gym as { gym?: LifeOSState['gym'] } | undefined;
    if (rawGymWrapper?.gym?._sync) {
      const compacted = compactGymSyncMetadata(rawGymWrapper.gym, rawGymWrapper.gym._sync);
      toStore = {
        ...data,
        gym: {
          ...rawGymWrapper,
          gym: compacted
            ? { ...rawGymWrapper.gym, _sync: compacted }
            : (() => {
                const copy = { ...rawGymWrapper.gym };
                delete copy._sync;
                return copy;
              })(),
        },
      };
    }
    localStorage.setItem(`${BASELINE_DATA_KEY}:${userId}`, JSON.stringify(toStore));
  } catch {
    // Ignore quota issues
  }
}

const SNAPSHOT_PREFIX = 'lifeos-sync-snapshot-';

export function saveSyncRecoverySnapshot(
  userId: string,
  type: 'local' | 'remote' | 'base',
  state: LifeOSState,
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage
): boolean {
  const key = `${SNAPSHOT_PREFIX}${type}:${userId}`;
  try {
    const serialized = JSON.stringify(state);
    storage.setItem(key, serialized);
    return storage.getItem(key) === serialized;
  } catch {
    // Retry once without internal gym._sync Lamport metadata (zero user data loss)
    // in case localStorage quota was tight due to historical sync metadata.
    if (state?.gym?._sync) {
      try {
        const leanGym = { ...state.gym };
        delete leanGym._sync;
        const leanSerialized = JSON.stringify({ ...state, gym: leanGym });
        storage.setItem(key, leanSerialized);
        return storage.getItem(key) === leanSerialized;
      } catch {
        return false;
      }
    }
    return false;
  }
}

export function loadSyncRecoverySnapshot(
  userId: string,
  type: 'local' | 'remote' | 'base',
  storage: Pick<Storage, 'getItem'> = localStorage
): LifeOSState | null {
  try {
    const raw = storage.getItem(`${SNAPSHOT_PREFIX}${type}:${userId}`);
    if (!raw) return null;
    return normalizeStoredState(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function clearSyncRecoverySnapshots(userId: string): void {
  try {
    localStorage.removeItem(`${SNAPSHOT_PREFIX}local:${userId}`);
    localStorage.removeItem(`${SNAPSHOT_PREFIX}remote:${userId}`);
    localStorage.removeItem(`${SNAPSHOT_PREFIX}base:${userId}`);
  } catch {
    // Ignore
  }
}

export { hasMeaningfulData } from './storage';

export function observeCloudUser(onChange: (user: CloudUser | null) => void): () => void {
  if (!cloudSyncConfigured) {
    onChange(null);
    return () => undefined;
  }
  const { auth } = services();
  // Resuelve credenciales de redirect en móviles y PWAs standalone
  getRedirectResult(auth).catch((error) => {
    console.warn('Firebase redirect auth notice:', error);
  });
  return onAuthStateChanged(auth, (user) => onChange(toCloudUser(user)));
}

export async function signInToCloud(): Promise<void> {
  const { auth } = services();
  await persistenceReady;
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  // Intenta popup primero (más fluido en PC y navegadores modernos sin recargar la aplicación).
  // Si el navegador o PWA bloquea popups, recurre automáticamente a redirección.
  try {
    await signInWithPopup(auth, provider);
  } catch (error) {
    const code = typeof error === 'object' && error && 'code' in error ? String(error.code) : '';
    if (code.includes('popup-closed-by-user')) {
      return;
    }
    if (
      code.includes('popup-blocked') ||
      code.includes('cancelled-popup-request') ||
      code.includes('operation-not-supported-in-this-environment')
    ) {
      await signInWithRedirect(auth, provider);
      return;
    }
    throw error;
  }
}

export async function signOutFromCloud(): Promise<void> {
  const { auth } = services();
  await signOut(auth);
}

/**
 * Account deletion switch. While suspended, no queued or scheduled write may
 * reach Firestore, so a deletion cannot be undone by a late autosave.
 */
let cloudSyncSuspended = false;

export class CloudSyncSuspendedError extends Error {
  constructor() {
    super('La sincronización en la nube está suspendida.');
  }
}

export function isCloudSyncSuspended(): boolean {
  return cloudSyncSuspended;
}

export function suspendCloudSync(): void {
  cloudSyncSuspended = true;
}

export function resumeCloudSync(): void {
  cloudSyncSuspended = false;
}

export const DELETED_USER_MARKER_PREFIX = '__deleted__:';

export function markDeletedCloudUserId(userId: string): void {
  try {
    localStorage.setItem(LAST_USER_KEY, `${DELETED_USER_MARKER_PREFIX}${userId}`);
  } catch {
    // Storage may be unavailable (private mode).
  }
}

export const CLOUD_ACCOUNT_COLLECTIONS = ['lifeosModules', 'lifeosRevisions', 'lifeosAccount'] as const;
export type CloudAccountCollection = typeof CLOUD_ACCOUNT_COLLECTIONS[number];

const ACCOUNT_DELETE_BATCH_SIZE = 400;

export interface DeleteCloudAccountResult {
  deleted: number;
  legacyStateDeleted: boolean;
  collections: Record<CloudAccountCollection, number>;
}

export interface DeleteCloudAccountOps {
  createMarker: (userId: string, payload: { requestedAt: string; deviceId: string }) => Promise<void>;
  deleteMarker: (userId: string) => Promise<void>;
  hasLegacyState: (userId: string) => Promise<boolean>;
  deleteLegacyState: (userId: string) => Promise<void>;
  listCollectionDocIds: (userId: string, name: CloudAccountCollection) => Promise<string[]>;
  deleteCollectionBatch: (userId: string, name: CloudAccountCollection, docIds: string[]) => Promise<void>;
}

/**
 * Deletes every document owned by `userId`:
 * 1. Creates `users/{userId}/lifeosAccount/deletion` first to block concurrent
 *    writes in Firestore Security Rules and authorize deletions.
 * 2. Deletes the legacy monolithic doc `users/{userId}/lifeos/state` if present.
 * 3. Deletes `lifeosModules`, `lifeosRevisions`, and `lifeosAccount` (leaving
 *    the `deletion` marker for last) in batches of 400.
 * 4. Runs a second verification pass while the marker is still active, then
 *    removes the `deletion` marker itself.
 */
export async function deleteCloudAccountData(
  userId: string,
  database?: Firestore,
  customOps?: DeleteCloudAccountOps
): Promise<DeleteCloudAccountResult> {
  const result: DeleteCloudAccountResult = {
    deleted: 0,
    legacyStateDeleted: false,
    collections: { lifeosModules: 0, lifeosRevisions: 0, lifeosAccount: 0 },
  };
  let deviceId = 'unknown';
  try {
    if (typeof localStorage !== 'undefined') {
      deviceId = getOrCreateDeviceId();
    }
  } catch {
    // Ignore storage errors in private mode or test environments
  }

  const ops: DeleteCloudAccountOps = customOps ?? (() => {
    const db = database ?? services().db;
    const deletionMarkerRef = doc(db, 'users', userId, 'lifeosAccount', 'deletion');
    const legacyStateRef = doc(db, 'users', userId, 'lifeos', 'state');
    return {
      createMarker: async (_uid, payload) => {
        await setDoc(deletionMarkerRef, payload);
      },
      deleteMarker: async () => {
        await deleteDoc(deletionMarkerRef);
      },
      hasLegacyState: async () => {
        const snap = await getDocFromServer(legacyStateRef);
        return snap.exists();
      },
      deleteLegacyState: async () => {
        await deleteDoc(legacyStateRef);
      },
      listCollectionDocIds: async (uid, name) => {
        const snapshot = await getDocsFromServer(collection(db, 'users', uid, name));
        return snapshot.docs.map((entry) => entry.id);
      },
      deleteCollectionBatch: async (uid, name, docIds) => {
        const batch = writeBatch(db);
        for (const id of docIds) {
          batch.delete(doc(db, 'users', uid, name, id));
        }
        await batch.commit();
      },
    };
  })();

  await ops.createMarker(userId, {
    requestedAt: new Date().toISOString(),
    deviceId,
  });

  const runDeletePass = async () => {
    if (await ops.hasLegacyState(userId)) {
      await ops.deleteLegacyState(userId);
      result.legacyStateDeleted = true;
      result.deleted += 1;
    }
    for (const name of CLOUD_ACCOUNT_COLLECTIONS) {
      const docIds = (await ops.listCollectionDocIds(userId, name))
        .filter((id) => !(name === 'lifeosAccount' && id === 'deletion'));
      for (let index = 0; index < docIds.length; index += ACCOUNT_DELETE_BATCH_SIZE) {
        const slice = docIds.slice(index, index + ACCOUNT_DELETE_BATCH_SIZE);
        await ops.deleteCollectionBatch(userId, name, slice);
        result.collections[name] += slice.length;
        result.deleted += slice.length;
      }
    }
  };

  await runDeletePass();
  // Second verification pass while the deletion marker still blocks concurrent writes.
  await runDeletePass();

  await ops.deleteMarker(userId);
  return result;
}

const RECENT_LOGIN_MAX_AGE_MS = 4 * 60 * 1000;

export function isAuthRequiresRecentLoginError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error ? String((error as { code?: unknown }).code) : '';
  return code === 'auth/requires-recent-login';
}

export function isAuthPopupCancelledError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error ? String((error as { code?: unknown }).code) : '';
  return code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request';
}

export interface FullCloudAccountDeletionOps {
  getCurrentUser: () => { uid: string; lastSignInTime?: string | null } | null;
  reauthenticate: () => Promise<void>;
  deleteFirestoreData: (userId: string) => Promise<DeleteCloudAccountResult>;
  deleteAuthUser: () => Promise<void>;
  nowMs?: () => number;
}

export interface FullCloudAccountDeletionResult {
  firestore: DeleteCloudAccountResult;
  reauthenticated: boolean;
  authUserDeleted: boolean;
}

/**
 * Deletes both Firestore data and the Firebase Authentication user account:
 * 1. Verifies the authenticated user matches `userId`.
 * 2. If the session is older than 4 minutes (or lastSignInTime is unknown),
 *    proactively triggers `reauthenticateWithPopup` BEFORE touching Firestore so
 *    cancelling re-authentication aborts cleanly with zero data loss.
 * 3. Deletes all Firestore documents via `deleteCloudAccountData(userId)`.
 * 4. Calls `deleteUser(auth.currentUser)`. If Firebase still responds with
 *    `auth/requires-recent-login`, re-authenticates once and retries `deleteUser`.
 */
export async function deleteCloudAccountAndAuth(
  userId: string,
  customOps?: FullCloudAccountDeletionOps,
): Promise<FullCloudAccountDeletionResult> {
  const ops: FullCloudAccountDeletionOps = customOps ?? (() => {
    const { auth } = services();
    const runReauth = async () => {
      const current = auth.currentUser;
      if (!current) {
        throw new Error('No hay una sesión activa de Google para confirmar la eliminación.');
      }
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      await reauthenticateWithPopup(current, provider);
    };
    return {
      getCurrentUser: () => {
        const current = auth.currentUser;
        if (!current) return null;
        return {
          uid: current.uid,
          lastSignInTime: current.metadata?.lastSignInTime ?? null,
        };
      },
      reauthenticate: runReauth,
      deleteFirestoreData: (uid) => deleteCloudAccountData(uid),
      deleteAuthUser: async () => {
        const current = auth.currentUser;
        if (!current) {
          throw new Error('No hay una sesión activa de Google para eliminar la cuenta.');
        }
        await deleteUser(current);
      },
    };
  })();

  const currentUser = ops.getCurrentUser();
  if (!currentUser || currentUser.uid !== userId) {
    throw new Error('La sesión activa no coincide con la cuenta a eliminar. Volvé a iniciar sesión e intentá de nuevo.');
  }

  const now = ops.nowMs ? ops.nowMs() : Date.now();
  const lastSignInMs = currentUser.lastSignInTime ? Date.parse(currentUser.lastSignInTime) : Number.NaN;
  const sessionIsFresh = Number.isFinite(lastSignInMs) && (now - lastSignInMs) >= 0 && (now - lastSignInMs) < RECENT_LOGIN_MAX_AGE_MS;

  let reauthenticated = false;
  if (!sessionIsFresh) {
    try {
      await ops.reauthenticate();
      reauthenticated = true;
    } catch (error) {
      if (isAuthPopupCancelledError(error)) {
        throw new Error('Se canceló la verificación de identidad con Google. No se eliminó ningún dato.');
      }
      throw error;
    }
  }

  const firestore = await ops.deleteFirestoreData(userId);

  try {
    await ops.deleteAuthUser();
  } catch (error) {
    if (isAuthRequiresRecentLoginError(error)) {
      try {
        await ops.reauthenticate();
        reauthenticated = true;
      } catch (reauthError) {
        if (isAuthPopupCancelledError(reauthError)) {
          throw new Error('Los datos de la nube se eliminaron, pero se canceló la verificación para cerrar definitivamente la cuenta en Firebase Auth. Volvé a intentarlo para completar el borrado.');
        }
        throw reauthError;
      }
      await ops.deleteAuthUser();
    } else {
      throw error;
    }
  }

  return {
    firestore,
    reauthenticated,
    authUserDeleted: true,
  };
}

/** Removes all local sync bookkeeping and per-account caches associated with a deleted account. */
export function clearCloudAccountLocalState(userId: string): void {
  const keys = [
    `${REVISION_KEY}:${userId}`,
    `${BASELINE_KEY}:${userId}`,
    `${BASELINE_DATA_KEY}:${userId}`,
    `${SNAPSHOT_PREFIX}local:${userId}`,
    `${SNAPSHOT_PREFIX}remote:${userId}`,
    `${SNAPSHOT_PREFIX}base:${userId}`,
    `${PAIRED_USER_KEY}:${userId}`,
    `lifeos-cloud-tombstones-v2:${userId}`,
    `lifeos-rotation-pending-v1:${userId}`,
    `lifeos-resale-conflict-v1:${userId}`,
    `celestea-note-placements-v1:${encodeURIComponent(userId)}`,
    LAST_USER_KEY,
  ];
  for (const key of keys) {
    try {
      localStorage.removeItem(key);
    } catch {
      // Storage may be unavailable (private mode); nothing else to clean.
    }
  }
  const gymChunkPrefixes = [
    `lifeos_gym_chunk_hash_${userId}_`,
    `lifeos_gym_weight_chunk_hash_${userId}_`,
    `lifeos_gym_measurements_chunk_hash_${userId}_`,
  ];
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && gymChunkPrefixes.some((prefix) => key.startsWith(prefix))) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      localStorage.removeItem(key);
    }
  } catch {
    // Storage may be unavailable (private mode); nothing else to clean.
  }
}

function modulesCollection(userId: string, database?: Firestore) {
  return collection(database ?? services().db, 'users', userId, 'lifeosModules');
}

function revisionsCollection(userId: string, database?: Firestore) {
  return collection(database ?? services().db, 'users', userId, 'lifeosRevisions');
}

export function subscribeCloudModules(
  userId: string,
  handlers: {
    onSnapshot: (snapshot: CloudModulesSnapshot) => void;
    onError: (error: Error) => void;
  }
): () => void {
  return onSnapshot(
    modulesCollection(userId),
    { includeMetadataChanges: true },
    (snapshot) => {
      const heads: CloudModuleHead[] = [];
      const gymChunks: CloudGymChunkDoc[] = [];
      for (const moduleDoc of snapshot.docs) {
        const chunkMeta = parseGymChunkDocId(moduleDoc.id);
        if (chunkMeta) {
          const data = moduleDoc.data();
          gymChunks.push({
            docId: moduleDoc.id,
            kind: chunkMeta.kind,
            index: chunkMeta.index,
            data: data.data,
            revision: typeof data.revision === 'string' ? data.revision : '',
            isEncrypted: Boolean(data.isEncrypted),
            syncProtocolVersion: typeof data.syncProtocolVersion === 'number' ? data.syncProtocolVersion : 1,
          });
          continue;
        }
        if (!isSyncModuleKey(moduleDoc.id)) continue;
        const data = moduleDoc.data();
        try { assertReadableCloudModule(moduleDoc.id, data); }
        catch (error) { handlers.onError(error as Error); return; }
        heads.push({
          module: moduleDoc.id,
          data: data.data,
          revision: data.revision,
          parentRevision: typeof data.parentRevision === 'string' ? data.parentRevision : null,
          deviceId: typeof data.deviceId === 'string' ? data.deviceId : '',
          clientUpdatedAt: Number(data.clientUpdatedAt || 0),
          fromCache: moduleDoc.metadata.fromCache,
          pendingWrites: moduleDoc.metadata.hasPendingWrites,
          syncProtocolVersion: typeof data.syncProtocolVersion === 'number' ? data.syncProtocolVersion : 1,
          commercialProtocolVersion: data.commercialProtocolVersion,
          isEncrypted: Boolean(data.isEncrypted),
        });
      }
      handlers.onSnapshot({
        heads,
        gymChunks,
        fromCache: snapshot.metadata.fromCache,
        pendingWrites: snapshot.metadata.hasPendingWrites,
      });
    },
    (error) => handlers.onError(error)
  );
}

export async function fetchSingleGymChunkDoc(
  userId: string,
  docId: string
): Promise<CloudGymChunkDoc | null> {
  if (!cloudSyncConfigured) return null;
  const parsed = parseGymChunkDocId(docId);
  if (!parsed) return null;
  try {
    const db = firestoreDbForTesting ?? services().db;
    const snap = await getDoc(doc(modulesCollection(userId, db), docId));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      docId,
      kind: parsed.kind,
      index: parsed.index,
      data: data.data,
      revision: typeof data.revision === 'string' ? data.revision : '',
      isEncrypted: Boolean(data.isEncrypted),
      syncProtocolVersion: typeof data.syncProtocolVersion === 'number' ? data.syncProtocolVersion : 1,
    };
  } catch {
    return null;
  }
}

function cleanForFirestore<T>(data: T): T {
  try {
    return JSON.parse(JSON.stringify(data));
  } catch {
    return data;
  }
}

function assertCommercialPublicationDisabled(state: LifeOSState, modules: SyncModuleKey[]): void {
  if (modules.includes('resale') && Object.prototype.hasOwnProperty.call(state.resale, 'commercial')) {
    throw new ResaleProtocolConflict(['resale']);
  }
}

export interface CommercialWriteCapability {
  enabled: true;
  commercialProtocolVersion: 1;
  minimumSyncProtocolVersion: 3;
}

export function isCommercialWriteCapabilityEnabled(value: unknown, fromCache = false): value is CommercialWriteCapability {
  if (fromCache || !value || typeof value !== 'object' || Array.isArray(value)) return false;
  const capability = value as Record<string, unknown>;
  return Object.keys(capability).length === 3
    && capability.enabled === true
    && capability.commercialProtocolVersion === 1
    && capability.minimumSyncProtocolVersion === 3;
}

export interface CommercialCapabilityServerRead {
  exists: boolean;
  data?: unknown;
  fromCache: boolean;
}

export async function assertFreshCommercialWriteCapability(
  readFromServer: () => Promise<CommercialCapabilityServerRead>,
): Promise<void> {
  let result: CommercialCapabilityServerRead;
  try { result = await readFromServer(); }
  catch { throw new CommercialWriteCapabilityUnavailable(); }
  if (!result.exists || !isCommercialWriteCapabilityEnabled(result.data, result.fromCache))
    throw new CommercialWriteCapabilityUnavailable();
}

export class CommercialWriteCapabilityUnavailable extends Error {
  constructor() {
    super('Función temporalmente no disponible. Tus datos se conservan; reintentá cuando se habiliten las operaciones comerciales.');
  }
}

async function requireCommercialWriteCapability(db: Firestore): Promise<void> {
  await assertFreshCommercialWriteCapability(async () => {
    const capability = await getDocFromServer(doc(db, 'systemCapabilities', 'commercial'));
    return { exists: capability.exists(), data: capability.exists() ? capability.data() : undefined,
      fromCache: capability.metadata.fromCache };
  });
}

function assertDurableCommercialState(state: LifeOSState, modules: SyncModuleKey[]): void {
  if (!modules.includes('resale')) return;
  const commercial = state.resale.commercial;
  if (!commercial || !commercial.business) throw new ResaleProtocolConflict(['resale']);

  // A durable money event is only publishable when the matching Finance transaction
  // is already present in this state and its origin link can be verified. Events
  // that introduce a new transaction must travel in the same guarded publication.
  const business = commercial.business;
  const validation = validateDurableCommercial(commercial, {
    finance: state.finance,
    resaleInventory: state.resale.inventory,
  });
  const hasMissingOrDuplicateLinks = business.moneyEvents.some((event) => {
    const originKey = `commercial:${event.purpose}:${event.id}`;
    return business.financeLinks.filter((link) => link.originKey === originKey).length !== 1;
  });
  const hasUnpublishedFinanceEvents = business.moneyEvents.some((event) =>
    event.finance.mode === 'new' && !modules.includes('finance'));

  if (!validation.valid || hasMissingOrDuplicateLinks || hasUnpublishedFinanceEvents)
    throw new ResaleProtocolConflict(['resale']);
}

export async function writeCloudModulesAsync(
  userId: string,
  state: LifeOSState,
  modules: SyncModuleKey[],
  deviceId: string,
  baseRevisions: SyncRevisionMap,
  tombstones: Record<string, number> = {},
  mdekOverride?: CryptoKey | null,
  existingWrites?: PreparedCloudWrite[]
): Promise<CloudWriteBatch> {
  assertCommercialPublicationDisabled(state, modules);
  const { db } = services();
  const clientUpdatedAt = Date.now();
  const sessionKey = mdekOverride !== undefined ? mdekOverride : cryptoSession.getKey(userId);

  const preparedWrites: PreparedCloudWrite[] = [];
  const payloadByModule = new Map<SyncModuleKey, { revision: string; payload: Record<string, unknown> }>();
  let preparedGymChunkEntries: PreparedGymChunkEntry[] = [];

  for (let index = 0; index < modules.length; index++) {
    const module = modules[index];
    const existing = existingWrites?.[index];
    const revision = existing && existing.module === module
      ? existing.revision
      : `${clientUpdatedAt + index}-${deviceId}-${uid()}`;
    const parentRevision = existing && existing.module === module
      ? existing.parentRevision
      : (baseRevisions[module] || null);
    let rawData = syncModuleData(state, module) as Record<string, unknown>;
    if (module === 'gym') {
      const split = splitGymData(rawData, { includeManifest: true });
      const [historyPrepared, weightPrepared, measurementPrepared] = await Promise.all([
        prepareEncodedGymChunks(userId, split.historyChunks, sessionKey, deviceId, clientUpdatedAt, 'sessions', 'gym_history_chunk'),
        prepareEncodedGymChunks(userId, split.weightChunks, sessionKey, deviceId, clientUpdatedAt, 'weight', 'gym_weight_chunk'),
        prepareEncodedGymChunks(userId, split.measurementChunks, sessionKey, deviceId, clientUpdatedAt, 'measurements', 'gym_measurements_chunk'),
      ]);
      preparedGymChunkEntries = [
        ...historyPrepared.entries,
        ...weightPrepared.entries,
        ...measurementPrepared.entries,
      ];
      if (split.primaryGym.gym && typeof split.primaryGym.gym === 'object' && !Array.isArray(split.primaryGym.gym)) {
        (split.primaryGym.gym as Record<string, unknown>)._gymChunks = {
          v: 1,
          historyCount: historyPrepared.finalChunks.length,
          weightCount: weightPrepared.finalChunks.length,
          measurementCount: measurementPrepared.finalChunks.length,
        };
      }
      rawData = split.primaryGym;
    }
    const withTombstones = Object.keys(tombstones).length > 0
      ? { ...rawData, _tombstones: tombstones }
      : rawData;
    const cleanData = cleanForFirestore(withTombstones);

    // Encode data: if sessionKey is active, encrypts module into CryptoEnvelope
    const { data: cloudData, isEncrypted } = await encodeCloudModuleData(
      cleanData,
      module,
      userId,
      sessionKey
    );

    const payload = {
      schemaVersion: Math.round(Number(state.schemaVersion || CURRENT_SCHEMA_VERSION)),
      syncProtocolVersion: isEncrypted ? CURRENT_SYNC_PROTOCOL_VERSION : 1,
      isEncrypted,
      module,
      data: cloudData,
      revision,
      parentRevision,
      deviceId,
      clientUpdatedAt: clientUpdatedAt + index,
      updatedAt: serverTimestamp(),
    };

    payloadByModule.set(module, { revision, payload });
    preparedWrites.push({ module, revision, parentRevision });
  }

  const moduleChunks = chunkSyncModulesForTransaction(modules, 5);
  const completion = (async () => {
    if (preparedGymChunkEntries.length > 0 && !isCloudSyncSuspended()) {
      await persistPreparedGymChunks(userId, preparedGymChunkEntries, db);
    }
    for (const chunk of moduleChunks) {
      if (isCloudSyncSuspended()) throw new CloudSyncSuspendedError();
      const batch = writeBatch(db);
      for (const module of chunk) {
        const entry = payloadByModule.get(module);
        if (!entry) continue;
        batch.set(doc(modulesCollection(userId), module), entry.payload);
        batch.set(doc(revisionsCollection(userId), entry.revision), entry.payload);
      }
      if (isCloudSyncSuspended()) throw new CloudSyncSuspendedError();
      await batch.commit();
    }
  })();

  return { writes: preparedWrites, completion };
}

export function writeCloudModules(
  userId: string,
  state: LifeOSState,
  modules: SyncModuleKey[],
  deviceId: string,
  baseRevisions: SyncRevisionMap,
  tombstones: Record<string, number> = {}
): CloudWriteBatch {
  assertCommercialPublicationDisabled(state, modules);
  // Sync wrapper for legacy callers: handles sync write or returns promise-based completion
  const sessionKey = cryptoSession.getKey(userId);
  if (sessionKey) {
    // When sessionKey is active, execute async encryption flow
    let resolveCompletion: () => void;
    let rejectCompletion: (err: any) => void;
    const completionPromise = new Promise<void>((resolve, reject) => {
      resolveCompletion = resolve;
      rejectCompletion = reject;
    });

    const clientUpdatedAt = Date.now();

    const writes = modules.map((module, index) => ({
      module,
      revision: `${clientUpdatedAt + index}-${deviceId}-${uid()}`,
      parentRevision: baseRevisions[module] || null,
    }));

    void writeCloudModulesAsync(userId, state, modules, deviceId, baseRevisions, tombstones, sessionKey, writes)
      .then((res) => res.completion)
      .then(() => resolveCompletion())
      .catch(rejectCompletion);

    return { writes, completion: completionPromise };
  }

  // Plaintext fast-path
  const { db } = services();
  const clientUpdatedAt = Date.now();
  const payloadByModule = new Map<SyncModuleKey, { revision: string; payload: Record<string, unknown> }>();
  let plaintextGymSplit: SplitGymResult | null = null;
  const writes = modules.map((module, index) => {
    const revision = `${clientUpdatedAt + index}-${deviceId}-${uid()}`;
    const parentRevision = baseRevisions[module] || null;
    let rawData = syncModuleData(state, module) as Record<string, unknown>;
    if (module === 'gym') {
      plaintextGymSplit = splitGymData(rawData, { includeManifest: true });
      rawData = plaintextGymSplit.primaryGym;
    }
    const withTombstones = Object.keys(tombstones).length > 0
      ? { ...rawData, _tombstones: tombstones }
      : rawData;
    const cleanData = cleanForFirestore(withTombstones);

    const payload = {
      schemaVersion: Math.round(Number(state.schemaVersion || CURRENT_SCHEMA_VERSION)),
      syncProtocolVersion: 1,
      isEncrypted: false,
      module,
      data: cleanData,
      revision,
      parentRevision,
      deviceId,
      clientUpdatedAt: clientUpdatedAt + index,
      updatedAt: serverTimestamp(),
    };
    payloadByModule.set(module, { revision, payload });
    return { module, revision, parentRevision };
  });
  const moduleChunks = chunkSyncModulesForTransaction(modules, 5);
  const completion = (async () => {
    if (plaintextGymSplit && !isCloudSyncSuspended()) {
      if (plaintextGymSplit.historyChunks.length > 0) {
        await persistGymHistoryChunks(userId, plaintextGymSplit.historyChunks, db, null, deviceId, clientUpdatedAt, 'sessions', 'gym_history_chunk');
      }
      if (plaintextGymSplit.weightChunks.length > 0) {
        await persistGymHistoryChunks(userId, plaintextGymSplit.weightChunks, db, null, deviceId, clientUpdatedAt, 'weight', 'gym_weight_chunk');
      }
      if (plaintextGymSplit.measurementChunks.length > 0) {
        await persistGymHistoryChunks(userId, plaintextGymSplit.measurementChunks, db, null, deviceId, clientUpdatedAt, 'measurements', 'gym_measurements_chunk');
      }
    }
    for (const chunk of moduleChunks) {
      if (isCloudSyncSuspended()) throw new CloudSyncSuspendedError();
      const batch = writeBatch(db);
      for (const module of chunk) {
        const entry = payloadByModule.get(module);
        if (!entry) continue;
        batch.set(doc(modulesCollection(userId), module), entry.payload);
        batch.set(doc(revisionsCollection(userId), entry.revision), entry.payload);
      }
      if (isCloudSyncSuspended()) throw new CloudSyncSuspendedError();
      await batch.commit();
    }
  })();
  return { writes, completion };
}

export function writeAllCloudModules(
  userId: string,
  state: LifeOSState,
  deviceId: string,
  baseRevisions: SyncRevisionMap,
  tombstones: Record<string, number> = {}
): CloudWriteBatch {
  return writeCloudModules(userId, state, [...SYNC_MODULES], deviceId, baseRevisions, tombstones);
}

export async function verifyRemoteRevisions(
  userId: string,
  modules: SyncModuleKey[],
  baseRevisions: SyncRevisionMap
): Promise<{
  matches: boolean;
  divergedModules: SyncModuleKey[];
  remoteRevisions: SyncRevisionMap;
  incompatibleProtocolModules: SyncModuleKey[];
}> {
  if (!cloudSyncConfigured) return { matches: true, divergedModules: [], remoteRevisions: {}, incompatibleProtocolModules: [] };
  const { db } = services();
  const divergedModules: SyncModuleKey[] = [];
  const incompatibleProtocolModules: SyncModuleKey[] = [];
  const remoteRevisions: SyncRevisionMap = {};

  for (const module of modules) {
    const expectedRev = baseRevisions[module];
    try {
      const snap = await getDoc(doc(db, 'users', userId, 'lifeosModules', module));
      if (snap.exists()) {
        const data = snap.data();
        const currentRev = typeof data?.revision === 'string' ? data.revision : '';
        remoteRevisions[module] = currentRev;

        // Protocol guard: if remote doc requires a higher sync protocol than client supports
        const remoteProtocol = typeof data?.syncProtocolVersion === 'number' ? data.syncProtocolVersion : 1;
        if (remoteProtocol > CURRENT_SYNC_PROTOCOL_VERSION) {
          incompatibleProtocolModules.push(module);
        }

        if (expectedRev && currentRev && currentRev !== expectedRev) {
          divergedModules.push(module);
        }
      }
    } catch {
      // Ignore network errors in verification; batch commit will handle
    }
  }

  return {
    matches: divergedModules.length === 0 && incompatibleProtocolModules.length === 0,
    divergedModules,
    remoteRevisions,
    incompatibleProtocolModules,
  };
}

async function writeCloudModulesGuardedInternal(
  userId: string,
  state: LifeOSState,
  modules: SyncModuleKey[],
  deviceId: string,
  baseRevisions: SyncRevisionMap,
  tombstones: Record<string, number> = {},
  customVerifier?: (userId: string, modules: SyncModuleKey[], baseRevisions: SyncRevisionMap) => Promise<{
    matches: boolean;
    divergedModules: SyncModuleKey[];
    remoteRevisions: SyncRevisionMap;
    incompatibleProtocolModules?: SyncModuleKey[];
  }>,
  commercialWriteContext?: { db: Firestore; mode: 'pilot' | 'production' },
  migrationKey?: CryptoKey,
): Promise<{
  writes: PreparedCloudWrite[];
  diverged: boolean;
  divergedModules?: SyncModuleKey[];
  incompatibleProtocol?: boolean;
  incompatibleModules?: SyncModuleKey[];
  completion: Promise<void>;
}> {
  if (isCloudSyncSuspended()) {
    throw new CloudSyncSuspendedError();
  }
  const isCommercialPilot = commercialWriteContext?.mode === 'pilot';
  const isCommercialPublication = commercialWriteContext !== undefined;
  if (isCommercialPublication) {
    if ((isCommercialPilot && (modules.length !== 1 || modules[0] !== 'resale'))
      || !Object.prototype.hasOwnProperty.call(state.resale, 'commercial'))
      throw new ResaleProtocolConflict(['resale']);
    if (!isCommercialPilot) assertDurableCommercialState(state, modules);
  } else assertCommercialPublicationDisabled(state, modules);

  // Validación de tamaño de payload (> 900 KB) con chunking previo para gym
  for (const module of modules) {
    let rawData = syncModuleData(state, module) as Record<string, unknown>;
    if (module === 'gym') {
      const split = splitGymData(rawData, { includeManifest: true });
      rawData = split.primaryGym;
    }
    const withTombstones = Object.keys(tombstones).length > 0 ? { ...rawData, _tombstones: tombstones } : rawData;
    const cleanData = cleanForFirestore(withTombstones);
    const dataSizeBytes = measureSerializedBytes(cleanData);
    if (dataSizeBytes > GYM_MAX_PRIMARY_RAW_BYTES) {
      throw new Error('La sesión de gimnasio es demasiado grande. Archiva o elimina sesiones antiguas para poder sincronizar.');
    }
  }
  // The revision check and publication must be one atomic Firestore operation.
  // customVerifier is kept for isolated compatibility tests only.
  if (!customVerifier) {
    const db = commercialWriteContext?.db ?? firestoreDbForTesting ?? services().db;
    const sessionKey = isCommercialPilot ? null : migrationKey ?? cryptoSession.getKey(userId);
    if (isCommercialPublication && !isCommercialPilot && !sessionKey)
      throw new VaultLockedSyncError('Desbloqueá el cifrado antes de sincronizar Mi negocio.');
    let isEncryptedAccount = false;
    let encryptedModulesList: string[] = [];
    if (!isCommercialPilot) {
      const isTestOrDev = Boolean(
        (typeof import.meta !== 'undefined' && (import.meta as any).env?.DEV === true) ||
        (typeof process !== 'undefined' && (process.env?.NODE_ENV === 'test' || Boolean(process.env?.NODE_TEST_CONTEXT)))
      );
      const syntheticCaps = typeof globalThis !== 'undefined'
        ? (globalThis as any).__LIFEOS_SYNTHETIC_CAPABILITY__
        : undefined;
      if (isTestOrDev && syntheticCaps?.[userId]) {
        const syntheticCap = syntheticCaps[userId];
        isEncryptedAccount = syntheticCap?.encryptionState === 'encrypted';
        if (Array.isArray(syntheticCap?.encryptedModules)) {
          encryptedModulesList = syntheticCap.encryptedModules;
        }
      } else {
        try {
          const capSnap = await getDoc(doc(db, 'users', userId, 'lifeosAccount', 'capability'));
          if (capSnap.exists()) {
            const capData = capSnap.data();
            isEncryptedAccount = capData?.encryptionState === 'encrypted';
            if (Array.isArray(capData?.encryptedModules)) {
              encryptedModulesList = capData.encryptedModules;
            }
          }
        } catch {
          // Si falla la lectura, se mantiene false
        }
      }
    }

    if (isEncryptedAccount && !sessionKey) {
      throw new VaultLockedSyncError('Desbloqueá la sesión para sincronizar');
    }
    if (!sessionKey && modules.includes('gym') && encryptedModulesList.includes('gym')) {
      throw new VaultLockedSyncError('Desbloqueá la sesión para sincronizar');
    }

    const clientUpdatedAt = Date.now();

    // Encryption and IDs are prepared once, outside the retryable transaction callback.
    let gymChunkEntriesToPersist: PreparedGymChunkEntry[] = [];
    let unsplitGymForFallback: Record<string, unknown> | null = null;
    const payloads = await Promise.all(modules.map(async (module, index) => {
      const revision = `${clientUpdatedAt + index}-${deviceId}-${uid()}`;
      const parentRevision = baseRevisions[module] || null;
      const rawData = syncModuleData(state, module) as Record<string, unknown>;

      if (module === 'gym') {
        unsplitGymForFallback = rawData;
        const split = splitGymData(rawData, { includeManifest: true });
        let historyPrepared = await prepareEncodedGymChunks(
          userId, split.historyChunks, sessionKey, deviceId, clientUpdatedAt, 'sessions', 'gym_history_chunk'
        );
        const weightPrepared = await prepareEncodedGymChunks(
          userId, split.weightChunks, sessionKey, deviceId, clientUpdatedAt, 'weight', 'gym_weight_chunk'
        );
        const measurementPrepared = await prepareEncodedGymChunks(
          userId, split.measurementChunks, sessionKey, deviceId, clientUpdatedAt, 'measurements', 'gym_measurements_chunk'
        );

        let primaryGymCandidate = split.primaryGym;
        const updateManifest = (target: Record<string, unknown>, histCount: number) => {
          if (target.gym && typeof target.gym === 'object' && !Array.isArray(target.gym)) {
            (target.gym as Record<string, unknown>)._gymChunks = {
              v: 1,
              historyCount: histCount,
              weightCount: weightPrepared.finalChunks.length,
              measurementCount: measurementPrepared.finalChunks.length,
            };
          }
        };
        updateManifest(primaryGymCandidate, historyPrepared.finalChunks.length);

        const buildPrimaryPayload = async (candidate: Record<string, unknown>) => {
          const withTomb = Object.keys(tombstones).length > 0 ? { ...candidate, _tombstones: tombstones } : candidate;
          const cleaned = cleanForFirestore(withTomb);
          if (measureSerializedBytes(cleaned) > GYM_MAX_PRIMARY_RAW_BYTES) {
            throw new Error('La sesión de gimnasio es demasiado grande. Archiva o elimina sesiones antiguas para poder sincronizar.');
          }
          const encoded = await encodeCloudModuleData(cleaned, module, userId, sessionKey);
          const docNoTs = {
            schemaVersion: Math.round(Number(state.schemaVersion || CURRENT_SCHEMA_VERSION)),
            syncProtocolVersion: encoded.isEncrypted ? CURRENT_SYNC_PROTOCOL_VERSION : 1,
            isEncrypted: Boolean(encoded.isEncrypted),
            module,
            data: encoded.data,
            revision,
            parentRevision: parentRevision ?? null,
            deviceId,
            clientUpdatedAt: clientUpdatedAt + index,
          };
          return { encoded, docNoTs, encodedBytes: measureSerializedBytes(docNoTs) };
        };

        let primaryAttempt = await buildPrimaryPayload(primaryGymCandidate);
        // If post-encryption primary gym exceeds GYM_MAX_DOC_ENCODED_BYTES, offload remaining primary sessions into chunks.
        if (
          primaryAttempt.encodedBytes > GYM_MAX_DOC_ENCODED_BYTES &&
          primaryGymCandidate.gym &&
          typeof primaryGymCandidate.gym === 'object' &&
          !Array.isArray(primaryGymCandidate.gym) &&
          Array.isArray((primaryGymCandidate.gym as Record<string, unknown>).sessions) &&
          ((primaryGymCandidate.gym as Record<string, unknown>).sessions as unknown[]).length > 0
        ) {
          const innerGym = { ...(primaryGymCandidate.gym as Record<string, unknown>) };
          const remainingPrimarySessions = innerGym.sessions as any[];
          innerGym.sessions = [];
          const allOverflowSessions = [...remainingPrimarySessions, ...split.historyChunks.flat()];
          const repackedHistory = divideArrayByCountAndBytes(
            allOverflowSessions,
            GYM_CHUNK_SIZE,
            GYM_TARGET_CHUNK_RAW_BYTES,
            'sessions'
          ).filter((c) => c.length > 0);
          historyPrepared = await prepareEncodedGymChunks(
            userId, repackedHistory, sessionKey, deviceId, clientUpdatedAt, 'sessions', 'gym_history_chunk'
          );
          primaryGymCandidate = { ...primaryGymCandidate, gym: innerGym };
          updateManifest(primaryGymCandidate, historyPrepared.finalChunks.length);
          primaryAttempt = await buildPrimaryPayload(primaryGymCandidate);
        }

        if (primaryAttempt.encodedBytes > GYM_MAX_DOC_ENCODED_BYTES) {
          throw new Error('La sesión de gimnasio es demasiado grande. Archiva o elimina sesiones antiguas para poder sincronizar.');
        }

        if (isEncryptedAccount || encryptedModulesList.includes('gym')) {
          if (!primaryAttempt.encoded.isEncrypted || !isCryptoEnvelope(primaryAttempt.encoded.data)) {
            if (!sessionKey) {
              throw new VaultLockedSyncError('Desbloqueá la sesión para sincronizar');
            }
            throw new Error('El módulo gym debe enviarse cifrado con un CryptoEnvelope válido.');
          }
        }

        gymChunkEntriesToPersist = [
          ...historyPrepared.entries,
          ...weightPrepared.entries,
          ...measurementPrepared.entries,
        ];

        return {
          module,
          revision,
          parentRevision,
          payload: {
            ...primaryAttempt.docNoTs,
            updatedAt: serverTimestamp(),
          },
        };
      }

      const withTombstones = Object.keys(tombstones).length > 0 ? { ...rawData, _tombstones: tombstones } : rawData;
      const cleanData = cleanForFirestore(withTombstones);

      const dataSizeBytes = measureSerializedBytes(cleanData);
      if (dataSizeBytes > GYM_MAX_PRIMARY_RAW_BYTES) {
        throw new Error('La sesión de gimnasio es demasiado grande. Archiva o elimina sesiones antiguas para poder sincronizar.');
      }

      const { data, isEncrypted } = await encodeCloudModuleData(cleanData, module, userId, sessionKey);

      return { module, revision, parentRevision, payload: {
        schemaVersion: Math.round(Number(state.schemaVersion || CURRENT_SCHEMA_VERSION)),
        syncProtocolVersion: isCommercialPublication && (module === 'resale' || module === 'finance')
          ? 3
          : isEncrypted
            ? CURRENT_SYNC_PROTOCOL_VERSION
            : 1,
        isEncrypted: Boolean(isEncrypted),
        module,
        data,
        revision,
        parentRevision: parentRevision ?? null,
        deviceId,
        clientUpdatedAt: clientUpdatedAt + index,
        updatedAt: serverTimestamp(),
        ...(isCommercialPublication && (module === 'resale' || module === 'finance') ? { commercialProtocolVersion: 1 } : {}),
      } };
    }));
    const payloadByModule = new Map(payloads.map((entry) => [entry.module, entry]));
    const payloadChunks = chunkSyncModulesForTransaction(modules, 5).map((chunk) =>
      chunk.map((module) => payloadByModule.get(module)!).filter(Boolean),
    );
    const validateGroupSnapshots = (
      group: typeof payloads,
      snapshots: Array<{ exists: () => boolean; data: () => Record<string, any> | undefined }>,
    ) => {
      if (!isCommercialPilot) group.forEach(({ module }, index) => {
        if (snapshots[index].exists()) assertReadableCloudModule(module, snapshots[index].data()!);
      });
      const check = isCommercialPublication ? {
        diverged: group.filter(({ parentRevision }, index) =>
          parentRevision !== (snapshots[index].exists() ? snapshots[index].data()?.revision : null)).map(({ module }) => module),
        incompatible: group.flatMap(({ module }, index) => {
          const snapshot = snapshots[index];
          if (!snapshot.exists()) return [];
          const data = snapshot.data()!;
          const syncProtocol = data.syncProtocolVersion ?? 1;
          const commercialProtocol = data.commercialProtocolVersion;
          const validCommercialProtocol = commercialProtocol === undefined
            || (Number.isSafeInteger(commercialProtocol) && commercialProtocol >= 1 && commercialProtocol <= 1);
          const invalid = module === 'resale' || (isCommercialPublication && module === 'finance')
            ? (isCommercialPilot && data.isEncrypted === true) || !Number.isSafeInteger(syncProtocol)
              || syncProtocol < 1 || syncProtocol > 3 || !validCommercialProtocol
            : !Number.isSafeInteger(syncProtocol) || syncProtocol < 1 || syncProtocol > CURRENT_SYNC_PROTOCOL_VERSION;
          return invalid ? [module] : [];
        }),
      } : classifyTransactionalRevisions(
        group.map(({ module, parentRevision }) => ({ module, revision: parentRevision })),
        snapshots.map((snapshot) => ({ revision: snapshot.exists() ? snapshot.data()?.revision ?? null : null,
          protocol: snapshot.exists() ? snapshot.data()?.syncProtocolVersion ?? 1 : 1,
          commercialProtocol: snapshot.exists() ? snapshot.data()?.commercialProtocolVersion : undefined })),
      );
      const incompatible = check.incompatible;
      if (incompatible.length) throw modules.includes('resale')
        ? new ResaleProtocolConflict(incompatible) : new CloudProtocolConflict(incompatible);
      const diverged = check.diverged;
      if (diverged.length) throw modules.includes('resale')
        ? new ResaleRevisionConflict(diverged) : new CloudRevisionConflict(diverged);
    };
    const runChunkTransaction = (group: typeof payloads) => {
      if (isCloudSyncSuspended()) {
        return Promise.reject(new CloudSyncSuspendedError());
      }
      const runner = transactionRunnerForTesting || runTransaction;
      return runner(db, async (transaction) => {
        if (isCloudSyncSuspended()) {
          throw new CloudSyncSuspendedError();
        }
        // Read all documents in the chunk before scheduling writes; the group commits or none does.
        const snapshots = await Promise.all(group.map(({ module }) =>
          transaction.get(doc(modulesCollection(userId, db), module))));
        validateGroupSnapshots(group, snapshots);
        if (isCloudSyncSuspended()) {
          throw new CloudSyncSuspendedError();
        }
        for (const { module, revision, payload } of group) {
          transaction.set(doc(modulesCollection(userId, db), module), payload);
          transaction.set(doc(revisionsCollection(userId, db), revision), payload);
        }
      });
    };
    const writes: PreparedCloudWrite[] = payloads.map(({ module, revision, parentRevision }) => ({
      module,
      revision,
      parentRevision,
    }));

    const executeAll = async () => {
      if (isCloudSyncSuspended()) {
        throw new CloudSyncSuspendedError();
      }
      if (payloadChunks.length <= 1) {
        await runChunkTransaction(payloadChunks[0] ?? []);
      } else {
        const preSnapshots = await Promise.all(payloads.map(({ module }) =>
          getDoc(doc(modulesCollection(userId, db), module))));
        validateGroupSnapshots(payloads, preSnapshots);
        for (const chunk of payloadChunks) {
          if (isCloudSyncSuspended()) {
            throw new CloudSyncSuspendedError();
          }
          await runChunkTransaction(chunk);
        }
      }
    };

    const persistChunksOrFallback = async (): Promise<void> => {
      if (gymChunkEntriesToPersist.length === 0 || isCloudSyncSuspended()) return;
      try {
        await persistPreparedGymChunks(userId, gymChunkEntriesToPersist, db);
      } catch (chunkErr) {
        console.error('Error persistiendo fragmentos de gimnasio antes de confirmar gym:', chunkErr);
        // If full unsplit gym fits safely in a single Firestore doc, commit unsplit so ZERO data is lost
        // and transient archive chunk failures do not block syncing small histories.
        const gymEntry = payloadByModule.get('gym');
        if (gymEntry && unsplitGymForFallback) {
          const withTomb = Object.keys(tombstones).length > 0
            ? { ...unsplitGymForFallback, _tombstones: tombstones }
            : unsplitGymForFallback;
          const cleanUnsplit = cleanForFirestore(withTomb);
          if (measureSerializedBytes(cleanUnsplit) <= GYM_MAX_PRIMARY_RAW_BYTES) {
            const encodedUnsplit = await encodeCloudModuleData(cleanUnsplit, 'gym', userId, sessionKey);
            const fallbackNoTs = {
              schemaVersion: Math.round(Number(state.schemaVersion || CURRENT_SCHEMA_VERSION)),
              syncProtocolVersion: encodedUnsplit.isEncrypted ? CURRENT_SYNC_PROTOCOL_VERSION : 1,
              isEncrypted: Boolean(encodedUnsplit.isEncrypted),
              module: 'gym' as const,
              data: encodedUnsplit.data,
              revision: gymEntry.revision,
              parentRevision: gymEntry.parentRevision ?? null,
              deviceId,
              clientUpdatedAt: (gymEntry.payload as Record<string, unknown>).clientUpdatedAt,
            };
            if (measureSerializedBytes(fallbackNoTs) <= GYM_MAX_DOC_ENCODED_BYTES) {
              gymEntry.payload = {
                ...fallbackNoTs,
                updatedAt: serverTimestamp(),
              } as typeof gymEntry.payload;
              return;
            }
          }
        }
        throw new Error(
          'No se pudieron guardar los fragmentos del historial de gimnasio. Tus datos siguen seguros en este dispositivo; reintentá la sincronización.'
        );
      }
    };

    const completion = (async () => {
      try {
        // Persist chunks BEFORE committing lifeosModules/gym so readers/onSnapshot never observe a manifest pointing to unwritten chunks.
        await persistChunksOrFallback();
        await executeAll();
      } catch (err) {
        if (err instanceof CloudSyncSuspendedError || isCloudSyncSuspended()) {
          throw err;
        }
        if (isPermissionDenied(err) && !modules.includes('resale') && !modules.includes('finance')) {
          for (const entry of payloads) {
            try {
              const snap = await getDoc(doc(modulesCollection(userId, db), entry.module));
              const currentRev = snap.exists() && typeof snap.data()?.revision === 'string'
                ? snap.data().revision
                : null;
              entry.parentRevision = currentRev;
              (entry.payload as Record<string, unknown>).parentRevision = currentRev;
              const matchingWrite = writes.find((w) => w.module === entry.module);
              if (matchingWrite) {
                matchingWrite.parentRevision = currentRev;
              }
            } catch {
              // Ignorar fallo de lectura
            }
          }
          await persistChunksOrFallback();
          await executeAll();
          return;
        }
        throw err;
      }
    })();

    return { writes, diverged: false, completion };
  }
  const verifier = customVerifier || verifyRemoteRevisions;
  const check = await verifier(userId, modules, baseRevisions);

  if (check.incompatibleProtocolModules && check.incompatibleProtocolModules.length > 0) {
    return {
      writes: [],
      diverged: false,
      incompatibleProtocol: true,
      incompatibleModules: check.incompatibleProtocolModules,
      completion: Promise.reject(
        new Error(
          `Protocolo remoto superior detectado en: ${check.incompatibleProtocolModules.join(
            ', '
          )}. Se aborta la escritura para no sobrescribir datos incompatibles.`
        )
      ),
    };
  }

  if (!check.matches) {
    return {
      writes: [],
      diverged: true,
      divergedModules: check.divergedModules,
      completion: Promise.reject(new Error(`Divergencia de revisiones remotas detectada en: ${check.divergedModules.join(', ')}`)),
    };
  }
  const batch = writeCloudModules(userId, state, modules, deviceId, baseRevisions, tombstones);
  const completion = (async () => {
    try {
      await batch.completion;
    } catch (err) {
      if (isPermissionDenied(err) && !modules.includes('resale') && !modules.includes('finance')) {
        const healedRevisions: SyncRevisionMap = { ...baseRevisions };
        try {
          const { db } = services();
          for (const mod of modules) {
            try {
              const snap = await getDoc(doc(modulesCollection(userId, db), mod));
              if (snap.exists() && typeof snap.data()?.revision === 'string') {
                healedRevisions[mod] = snap.data().revision;
              }
            } catch {}
          }
        } catch {}
        const retryBatch = writeCloudModules(userId, state, modules, deviceId, healedRevisions, tombstones);
        await retryBatch.completion;
        return;
      }
      throw err;
    }
  })();
  return {
    writes: batch.writes,
    diverged: false,
    completion,
  };
}

/** Encrypt a migration module only if its freshly read revision still matches. */
export async function writeCloudMigrationModule(
  userId: string, state: LifeOSState, modules: SyncModuleKey[], deviceId: string,
  baseRevisions: SyncRevisionMap, tombstones: Record<string, number>, sessionKey: CryptoKey,
): Promise<CloudWriteBatch> {
  if (!sessionKey) throw new Error('Desbloqueá el cifrado antes de migrar.');
  return writeCloudModulesGuardedInternal(userId, state, modules, deviceId, baseRevisions,
    tombstones, undefined, undefined, sessionKey);
}

export function diagnoseCommercialAccessBlock(params: {
  requestedUserId?: string;
  authenticatedUserId?: string | null;
  hasUnlockedSessionKey: boolean;
  hasLocalKeyEnvelope: boolean;
}): { code: 'unauthenticated' | 'e2ee_not_configured' | 'e2ee_locked'; status: string; message: string } | null {
  const { requestedUserId, authenticatedUserId, hasUnlockedSessionKey, hasLocalKeyEnvelope } = params;
  if (!requestedUserId || authenticatedUserId !== requestedUserId) {
    return {
      code: 'unauthenticated',
      status: 'Sesión requerida para operar',
      message: 'Iniciá sesión para trabajar con tu negocio.',
    };
  }
  if (!hasUnlockedSessionKey) {
    return hasLocalKeyEnvelope
      ? {
          code: 'e2ee_locked',
          status: 'Cifrado E2EE requerido para operar',
          message: 'Desbloqueá el cifrado E2EE en Configuración → Privacidad y Seguridad para utilizar Mi negocio.',
        }
      : {
          code: 'e2ee_not_configured',
          status: 'Cifrado E2EE requerido para operar',
          message: 'Activá o desbloqueá el cifrado E2EE en Configuración → Privacidad y Seguridad para utilizar Mi negocio.',
        };
  }
  return null;
}

export async function checkCommercialAccess(userId: string): Promise<void> {
  const { auth, db } = services();
  const block = diagnoseCommercialAccessBlock({
    requestedUserId: userId,
    authenticatedUserId: auth.currentUser?.uid ?? null,
    hasUnlockedSessionKey: Boolean(cryptoSession.getKey(userId)),
    hasLocalKeyEnvelope: Boolean(loadWrappedKeyEnvelope(userId)),
  });
  if (block) throw new Error(block.message);
  await requireCommercialWriteCapability(db);
}

export async function writeCloudModulesGuarded(
  userId: string,
  state: LifeOSState,
  modules: SyncModuleKey[],
  deviceId: string,
  baseRevisions: SyncRevisionMap,
  tombstones: Record<string, number> = {},
  customVerifier?: (userId: string, modules: SyncModuleKey[], baseRevisions: SyncRevisionMap) => Promise<{
    matches: boolean;
    divergedModules: SyncModuleKey[];
    remoteRevisions: SyncRevisionMap;
    incompatibleProtocolModules?: SyncModuleKey[];
  }>
) {
  const attemptWrite = async (currentBaseRevisions: SyncRevisionMap) => {
    const hasCommercial = Object.prototype.hasOwnProperty.call(state.resale, 'commercial') && Boolean(state.resale.commercial); const commercialPublication = (modules.includes('resale') || (modules.includes('finance') && hasCommercial))
      && hasCommercial;
    if (commercialPublication) {
      if (customVerifier) throw new CommercialWriteCapabilityUnavailable();
      assertDurableCommercialState(state, modules);
      const { db } = services();
      await requireCommercialWriteCapability(db);
      return writeCloudModulesGuardedInternal(userId, state, modules, deviceId, currentBaseRevisions, tombstones,
        undefined, { db, mode: 'production' });
    }
    return writeCloudModulesGuardedInternal(userId, state, modules, deviceId, currentBaseRevisions, tombstones, customVerifier);
  };

  try {
    return await attemptWrite(baseRevisions);
  } catch (err) {
    if (err instanceof CloudSyncSuspendedError || isCloudSyncSuspended()) {
      throw err;
    }
    if (isPermissionDenied(err) && !modules.includes('resale') && !modules.includes('finance')) {
      const healedRevisions: SyncRevisionMap = { ...baseRevisions };
      try {
        const { db } = services();
        for (const mod of modules) {
          try {
            const snap = await getDoc(doc(modulesCollection(userId, db), mod));
            if (snap.exists() && typeof snap.data()?.revision === 'string') {
              healedRevisions[mod] = snap.data().revision;
            }
          } catch {}
        }
      } catch {}
      return await attemptWrite(healedRevisions);
    }
    throw err;
  }
}

const COMMERCIAL_PILOT_PROJECT = 'demo-lifeos';
const COMMERCIAL_PILOT_FIRESTORE = { host: '127.0.0.1', port: 8080 };
const COMMERCIAL_PILOT_AUTH = { host: '127.0.0.1', port: 9099 };
const COMMERCIAL_PILOT_PASSWORD = 'demo-lifeos-commercial-pilot-only';
let commercialPilotClientSequence = 0;

export interface CommercialPilotEmulatorClient {
  readonly userId: string;
  readonly appName: string;
  read(): Promise<{ revision: string | null; snapshot: CommercialPilotSnapshot | null }>;
  publish(snapshot: CommercialPilotSnapshot, parentRevision: string | null): Promise<string>;
  close(): Promise<void>;
}

export interface CommercialPilotEmulatorGuardInput {
  dev?: boolean;
  pilotEnabled?: string;
  pilotSyncEnabled?: string;
  nodeEnv?: string;
  testIndicator?: string;
  gcloudProject?: string;
  googleCloudProject?: string;
  firebaseConfig?: string;
  firestoreEmulatorHost?: string;
  authEmulatorHost?: string;
  protocol?: string;
  hostname?: string;
}

function isExpectedLocalEndpoint(value: string | undefined, port: number): boolean {
  return typeof value === 'string' && new Set([
    `127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`,
  ]).has(value.toLowerCase());
}

function projectMatchesDemo(input: CommercialPilotEmulatorGuardInput): boolean {
  const projects = [input.gcloudProject, input.googleCloudProject].filter((value): value is string => value !== undefined);
  if (input.firebaseConfig !== undefined) {
    try {
      const config: unknown = JSON.parse(input.firebaseConfig);
      if (!config || typeof config !== 'object' || Array.isArray(config)
        || typeof (config as { projectId?: unknown }).projectId !== 'string') return false;
      projects.push((config as { projectId: string }).projectId);
    } catch { return false; }
  }
  return projects.length > 0 && projects.every((projectId) => projectId === COMMERCIAL_PILOT_PROJECT);
}

/** Pure gate shared by browser setup and emulator tests; host/project checks are mandatory in both. */
export function commercialPilotEmulatorConfigAllowed(
  input: CommercialPilotEmulatorGuardInput,
  context: 'development' | 'test',
): boolean {
  if (!projectMatchesDemo(input)
    || !isExpectedLocalEndpoint(input.firestoreEmulatorHost, COMMERCIAL_PILOT_FIRESTORE.port)
    || !isExpectedLocalEndpoint(input.authEmulatorHost, COMMERCIAL_PILOT_AUTH.port)) return false;
  if (context === 'test') {
    return input.nodeEnv === 'test' && input.testIndicator === '1'
      && (input.pilotEnabled === undefined || input.pilotEnabled === '1')
      && (input.pilotSyncEnabled === undefined || input.pilotSyncEnabled === '1');
  }
  return input.dev === true && input.pilotEnabled === '1' && input.pilotSyncEnabled === '1'
    && input.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(input.hostname || '');
}

function assertCommercialPilotEmulatorEnvironment(): void {
  const vite = (import.meta as ImportMeta & { env?: Record<string, unknown> }).env;
  const inBrowser = typeof window !== 'undefined';
  const processEnv = typeof process !== 'undefined' ? process.env : {};
  let firebaseConfig: string | undefined;
  if (processEnv.FIREBASE_CONFIG !== undefined) {
    if (typeof processEnv.FIREBASE_CONFIG !== 'string')
      throw new Error('FIREBASE_CONFIG del emulador no tiene un formato válido.');
    firebaseConfig = processEnv.FIREBASE_CONFIG;
  }
  const input: CommercialPilotEmulatorGuardInput = inBrowser ? {
    dev: vite?.DEV === true,
    pilotEnabled: typeof vite?.VITE_COMMERCIAL_PILOT === 'string' ? vite.VITE_COMMERCIAL_PILOT : undefined,
    pilotSyncEnabled: typeof vite?.VITE_COMMERCIAL_PILOT_SYNC === 'string' ? vite.VITE_COMMERCIAL_PILOT_SYNC : undefined,
    gcloudProject: COMMERCIAL_PILOT_PROJECT,
    firestoreEmulatorHost: `${COMMERCIAL_PILOT_FIRESTORE.host}:${COMMERCIAL_PILOT_FIRESTORE.port}`,
    authEmulatorHost: `${COMMERCIAL_PILOT_AUTH.host}:${COMMERCIAL_PILOT_AUTH.port}`,
    protocol: window.location.protocol,
    hostname: window.location.hostname,
  } : {
    nodeEnv: processEnv.NODE_ENV,
    testIndicator: processEnv.LIFEOS_COMMERCIAL_PILOT_EMULATOR_TEST,
    pilotEnabled: processEnv.VITE_COMMERCIAL_PILOT,
    pilotSyncEnabled: processEnv.VITE_COMMERCIAL_PILOT_SYNC,
    gcloudProject: processEnv.GCLOUD_PROJECT,
    googleCloudProject: processEnv.GOOGLE_CLOUD_PROJECT,
    firebaseConfig,
    firestoreEmulatorHost: processEnv.FIRESTORE_EMULATOR_HOST,
    authEmulatorHost: processEnv.FIREBASE_AUTH_EMULATOR_HOST,
  };
  if (!commercialPilotEmulatorConfigAllowed(input, inBrowser ? 'development' : 'test')) {
    throw new Error('El piloto solo permite desarrollo explícito o pruebas en demo-lifeos con Auth y Firestore Emulator locales.');
  }
}

/**
 * Creates a test-only Firebase app. It has a fixed demo project, fixed emulator
 * endpoints, in-memory Auth and no fallback to the app's configured Firebase app.
 */
export async function connectCommercialPilotEmulator(clientName: string): Promise<CommercialPilotEmulatorClient> {
  assertCommercialPilotEmulatorEnvironment();
  if (!/^[A-Za-z0-9_-]{1,24}$/.test(clientName)) throw new Error('Nombre de cliente de prueba inválido.');
  const app = initializeApp({
    apiKey: 'demo-api-key',
    authDomain: `${COMMERCIAL_PILOT_PROJECT}.firebaseapp.com`,
    projectId: COMMERCIAL_PILOT_PROJECT,
    appId: '1:1:web:commercial-pilot',
  }, `commercial-pilot-${clientName}-${++commercialPilotClientSequence}`);
  const identityKey = clientName.replace(/-[AB]$/i, '').toLowerCase();
  const testEmail = `commercial-pilot-${identityKey}@demo.invalid`;
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${COMMERCIAL_PILOT_AUTH.host}:${COMMERCIAL_PILOT_AUTH.port}`, { disableWarnings: true });
  await setPersistence(auth, inMemoryPersistence);
  try {
    await createUserWithEmailAndPassword(auth, testEmail, COMMERCIAL_PILOT_PASSWORD);
  } catch (error) {
    const code = typeof error === 'object' && error && 'code' in error ? String(error.code) : '';
    if (code !== 'auth/email-already-in-use') throw error;
    await signInWithEmailAndPassword(auth, testEmail, COMMERCIAL_PILOT_PASSWORD);
  }
  const db = getFirestore(app);
  connectFirestoreEmulator(db, COMMERCIAL_PILOT_FIRESTORE.host, COMMERCIAL_PILOT_FIRESTORE.port);
  const userId = auth.currentUser?.uid;
  if (!userId) throw new Error('El emulador de autenticación no entregó una identidad de prueba.');
  let closed = false;

  const read = async () => {
    // This first server read confirms the fixed Firestore Emulator endpoint is reachable.
    const snapshot = await getDocFromServer(doc(db, 'users', userId, 'lifeosModules', 'resale'));
    if (!snapshot.exists()) return { revision: null, snapshot: null };
    const remote = snapshot.data();
    if (remote.module !== 'resale' || remote.isEncrypted === true
      || remote.commercialProtocolVersion !== 1 || remote.syncProtocolVersion !== 3
      || typeof remote.revision !== 'string' || !remote.data || typeof remote.data !== 'object') {
      throw new Error('El documento remoto no pertenece al protocolo de prueba legible esperado.');
    }
    const decoded = await decodeCloudModuleData(remote.data, 'resale', userId, null);
    if (decoded.mode !== 'plaintext') throw new Error('El documento comercial no puede leerse de forma segura en el piloto.');
    const data = decoded.data as { resale?: { commercial?: unknown } };
    if (!data?.resale || !Object.prototype.hasOwnProperty.call(data.resale, 'commercial'))
      throw new Error('El documento remoto no contiene la colección comercial protegida.');
    const recovered = recoverDurableCommercial(JSON.stringify(data.resale.commercial));
    if (recovered.status !== 'valid') throw new Error('El historial comercial remoto es inválido y quedó sin adoptar.');
    const business = recovered.reconstructed;
    return {
      revision: remote.revision,
      snapshot: {
        currency: recovered.set.business!.currency,
        session: business.session,
        recipes: business.recipes,
        eventOrder: business.eventOrder,
        refundSources: business.refundSources,
      },
    };
  };

  return {
    userId,
    appName: app.name,
    read,
    publish: async (pilotSnapshot, parentRevision) => {
      assertCommercialPilotEmulatorEnvironment();
      const captured = captureDurableCommercial(pilotSnapshot);
      if (captured.status !== 'valid') throw new Error('El estado comercial de prueba no supera el contrato durable.');
      const state = defaultState();
      state.resale.commercial = captured.set;
      const result = await writeCloudModulesGuardedInternal(userId, state, ['resale'], `pilot-${clientName}`,
        { resale: parentRevision ?? undefined }, {}, undefined, { db, mode: 'pilot' });
      await result.completion;
      const revision = result.writes[0]?.revision;
      if (!revision) throw new Error('Firestore no devolvió una revisión para la publicación.');
      return revision;
    },
    close: async () => {
      if (closed) return;
      closed = true;
      await terminate(db);
      await deleteApp(app);
    },
  };
}

export async function readLegacyCloudState(userId: string): Promise<LifeOSState | null> {
  if (!cloudSyncConfigured) return null;
  const { db } = services();
  try {
    const snapshot = await getDoc(doc(db, 'users', userId, 'lifeos', 'state'));
    if (!snapshot.exists()) return null;
    const data = snapshot.data();
    return normalizeStoredState(data?.state);
  } catch (error) {
    console.warn('[CloudSync] Could not read legacy state:', error);
    return null;
  }
}

export async function fetchFreshCloudModules(
  userId: string,
  sessionKey?: CryptoKey | null
): Promise<{
  moduleData: Partial<Record<SyncModuleKey, unknown>>;
  remoteRevisions: SyncRevisionMap;
  lockedModules: SyncModuleKey[];
  corruptedModules: SyncModuleKey[];
  tombstones: Record<string, number>;
}> {
  if (!cloudSyncConfigured) {
    return { moduleData: {}, remoteRevisions: {}, lockedModules: [], corruptedModules: [], tombstones: {} };
  }

  const snapshot = await getDocsFromServer(modulesCollection(userId));
  const activeKey = sessionKey !== undefined ? sessionKey : cryptoSession.getKey(userId);
  const moduleData: Partial<Record<SyncModuleKey, unknown>> = {};
  const remoteRevisions: SyncRevisionMap = {};
  const lockedModules: SyncModuleKey[] = [];
  const corruptedModules: SyncModuleKey[] = [];
  const tombstones: Record<string, number> = {};
  const gymChunkDocs: CloudGymChunkDoc[] = [];
  let rawDecodedGym: unknown = undefined;

  for (const moduleDoc of snapshot.docs) {
    const chunkMeta = parseGymChunkDocId(moduleDoc.id);
    if (chunkMeta) {
      const docData = moduleDoc.data();
      gymChunkDocs.push({
        docId: moduleDoc.id,
        kind: chunkMeta.kind,
        index: chunkMeta.index,
        data: docData.data,
        revision: typeof docData.revision === 'string' ? docData.revision : '',
        isEncrypted: Boolean(docData.isEncrypted),
        syncProtocolVersion: typeof docData.syncProtocolVersion === 'number' ? docData.syncProtocolVersion : 1,
      });
      continue;
    }
    if (!isSyncModuleKey(moduleDoc.id)) continue;
    const module = moduleDoc.id;
    const docData = moduleDoc.data();
    try { assertReadableCloudModule(module, docData); }
    catch { corruptedModules.push(module); continue; }

    remoteRevisions[module] = docData.revision;
    if (module === 'resale' && docData.commercialProtocolVersion !== undefined && docData.commercialProtocolVersion !== 1) {
      corruptedModules.push(module); continue;
    }

    const decodeRes = await decodeCloudModuleData(docData.data, module, userId, activeKey);
    if (decodeRes.mode === 'locked') {
      lockedModules.push(module);
    } else if (decodeRes.mode === 'corrupted') {
      corruptedModules.push(module);
    } else {
      const markers = (decodeRes.data as { _tombstones?: Record<string, number> } | null)?._tombstones;
      for (const [id, timestamp] of Object.entries(markers || {})) {
        if (Number.isFinite(timestamp) && timestamp > (tombstones[id] || 0)) tombstones[id] = timestamp;
      }
      if (module === 'gym') {
        rawDecodedGym = decodeRes.data;
      } else {
        moduleData[module] = extractPureModuleData(decodeRes.data);
      }
    }
  }

  if (rawDecodedGym !== undefined) {
    const rehydrated = await rehydrateGymModuleFromChunks(
      rawDecodedGym,
      gymChunkDocs,
      userId,
      activeKey,
      (docId) => fetchSingleGymChunkDoc(userId, docId)
    );
    if (rehydrated.status === 'locked') {
      if (!lockedModules.includes('gym')) lockedModules.push('gym');
    } else if (rehydrated.status === 'corrupted') {
      if (!corruptedModules.includes('gym')) corruptedModules.push('gym');
    } else if (rehydrated.status === 'incomplete') {
      if (!corruptedModules.includes('gym')) corruptedModules.push('gym');
    } else {
      moduleData.gym = extractPureModuleData(rehydrated.data);
    }
  }

  return { moduleData, remoteRevisions, lockedModules, corruptedModules, tombstones };
}
