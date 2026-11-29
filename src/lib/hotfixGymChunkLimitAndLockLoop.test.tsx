import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { deleteApp, initializeApp } from 'firebase/app';
import { getFirestore } from 'firebase/firestore';
import type { Exercise, Gym, GymSession, LifeOSState, RoutineTemplate } from '../types';
import {
  GYM_MAX_DOC_ENCODED_BYTES,
  VaultLockedSyncError,
  isVaultLockSyncError,
  measureSerializedBytes,
  prepareEncodedGymChunks,
  rehydrateGymModuleFromChunks,
  saveSyncRecoverySnapshot,
  setChunkWriterForTesting,
  setFirestoreDbForTesting,
  setTransactionRunnerForTesting,
  shouldShowVaultLockBanner,
  splitGymData,
  writeCloudModulesGuarded,
  type CloudGymChunkDoc,
} from './cloudSync';
import {
  cryptoSession,
  decodeCloudModuleData,
  encodeCloudModuleData,
  generateMdek,
  isCryptoEnvelope,
} from './cryptoCore';
import { compactGymSyncMetadata, gymSyncPath, stampGymMutation } from './gymSync';
import { defaultState } from './storage';
import {
  applySyncModule,
  decideInitialSyncAction,
  extractPureModuleData,
  mergeSyncModuleWithConflicts,
  syncDataFingerprint,
  syncModuleData,
  syncModuleFingerprint,
} from './syncModel';

function createMemoryStorage(maxChars = Number.POSITIVE_INFINITY): Storage {
  const map = new Map<string, string>();
  const totalChars = () => [...map.entries()].reduce((sum, [k, v]) => sum + k.length + v.length, 0);
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      const nextVal = String(value);
      const prevLen = map.has(key) ? key.length + map.get(key)!.length : 0;
      if (totalChars() - prevLen + key.length + nextVal.length > maxChars) {
        const err = new Error('QuotaExceededError: Storage limit exceeded');
        err.name = 'QuotaExceededError';
        throw err;
      }
      map.set(key, nextVal);
    },
  };
}

function buildRealisticRoutines(): RoutineTemplate[] {
  const names = ['Push A', 'Pull A', 'Legs A', 'Push B', 'Pull B', 'Full Body'];
  return names.map((name, rIdx) => ({
    id: `routine-${rIdx + 1}`,
    name,
    days: [(['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'] as const)[rIdx]],
    exercises: Array.from({ length: 6 }, (_, eIdx) => ({
      id: `tpl-ex-${rIdx}-${eIdx}`,
      name: `Ejercicio rutina ${rIdx + 1}-${eIdx + 1} con descripción técnica completa`,
      equipment: eIdx % 2 === 0 ? 'barra' : 'mancuerna',
      barWeight: eIdx % 2 === 0 ? 20 : 0,
      muscleGroup: ['Pecho', 'Espalda', 'Piernas', 'Hombros', 'Bíceps', 'Tríceps'][eIdx],
      restSeconds: 120,
      timerEnabled: true,
      sets: Array.from({ length: 4 }, (_, sIdx) => ({
        id: `tpl-set-${rIdx}-${eIdx}-${sIdx}`,
        weight: 60 + eIdx * 5 + sIdx * 2.5,
        reps: 10 - sIdx,
        completed: false,
        completedAt: null,
      })),
    })),
  }));
}

function buildRealisticSession(index: number, status: 'completed' | 'active' = 'completed'): GymSession {
  const baseDate = new Date(Date.UTC(2025, 0, 1 + index * 2));
  const date = baseDate.toISOString().slice(0, 10);
  const exercises: Exercise[] = Array.from({ length: 6 }, (_, eIdx) => ({
    id: `s-${index}-ex-${eIdx}`,
    name: `Ejercicio ${eIdx + 1} (${['Press banca', 'Remo barra', 'Sentadilla', 'Press militar', 'Curl barra', 'Fondos'][eIdx]})`,
    equipment: eIdx % 2 === 0 ? 'barra' : 'mancuerna',
    barWeight: eIdx % 2 === 0 ? 20 : 0,
    muscleGroup: ['Pecho', 'Espalda', 'Piernas', 'Hombros', 'Bíceps', 'Tríceps'][eIdx],
    restSeconds: 90 + (eIdx % 3) * 30,
    timerEnabled: true,
    sets: Array.from({ length: 4 + (eIdx % 3) }, (_, sIdx) => ({
      id: `s-${index}-ex-${eIdx}-set-${sIdx}`,
      weight: 40 + eIdx * 10 + sIdx * 2.5 + (index % 7) * 1.25,
      reps: 12 - (sIdx % 5),
      completed: status === 'completed' || sIdx === 0,
      completedAt: status === 'completed' ? `${date}T10:${String((eIdx * 8 + sIdx) % 60).padStart(2, '0')}:00.000Z` : null,
      rpe: 7.5 + (sIdx % 3) * 0.5,
    })),
  }));

  return {
    id: `gym-session-${String(index).padStart(4, '0')}`,
    date,
    weekLabel: `Semana ${Math.floor(index / 4) + 1} — Bloque de hipertrofia progresiva`,
    status,
    startedAt: `${date}T09:30:00.000Z`,
    finishedAt: status === 'completed' ? `${date}T10:45:00.000Z` : null,
    exercises,
  };
}

/**
 * Generates an uncompacted legacy-style `_sync` map matching what production created
 * before the hotfix (where every single field of every set of every session stayed forever).
 */
function buildBloatedLegacySync(gym: Gym, deviceId: string): NonNullable<Gym['_sync']> {
  const fields: Record<string, { counter: number; deviceId: string }> = {};
  let counter = 1;
  for (const session of gym.sessions) {
    const rev = { counter: counter++, deviceId };
    const sPath = gymSyncPath.session(session.id);
    fields[`${sPath}/$entity`] = rev;
    for (const f of ['date', 'weekLabel', 'status', 'startedAt', 'finishedAt']) {
      fields[`${sPath}/${f}`] = rev;
    }
    for (const ex of session.exercises) {
      const ePath = gymSyncPath.sessionExercise(session.id, ex.id || ex.name);
      fields[`${ePath}/$entity`] = rev;
      for (const f of ['name', 'equipment', 'weight', 'barWeight', 'reps', 'muscleGroup', 'restSeconds', 'restSecondsMode', 'timerEnabled', 'legacyReps']) {
        fields[`${ePath}/${f}`] = rev;
      }
      for (const set of ex.sets) {
        const setPath = gymSyncPath.sessionSet(session.id, ex.id || ex.name, set.id);
        fields[`${setPath}/$entity`] = rev;
        for (const f of ['weight', 'reps', 'completed', 'completedAt', 'rpe', 'type']) {
          fields[`${setPath}/${f}`] = rev;
        }
      }
    }
  }
  return { version: 2, clock: counter, fields, tombstones: {} };
}

function buildRealisticGymState(sessionCount: number, withBloatedLegacySync = false): LifeOSState {
  const state = defaultState();
  const sessions = Array.from({ length: sessionCount }, (_, idx) =>
    buildRealisticSession(sessionCount - 1 - idx, idx === 0 ? 'active' : 'completed')
  );
  state.gym.sessions = sessions;
  state.gym.routineTemplates = buildRealisticRoutines();
  state.gym.weight = Array.from({ length: Math.max(25, Math.floor(sessionCount / 2)) }, (_, idx) => ({
    date: new Date(Date.UTC(2025, 0, 1 + idx * 3)).toISOString().slice(0, 10),
    kg: Number((74.5 + (idx % 12) * 0.25).toFixed(2)),
  }));
  state.gym.measurements = Array.from({ length: 20 }, (_, idx) => ({
    date: new Date(Date.UTC(2025, 0, 1 + idx * 7)).toISOString().slice(0, 10),
    waist: Number((82 - (idx % 5) * 0.4).toFixed(1)),
  }));
  state.gym.restDays = ['2026-11-29', '2026-11-22'];
  if (withBloatedLegacySync) {
    state.gym._sync = buildBloatedLegacySync(state.gym, '11111111-2222-3333-4444-555555555555');
  } else {
    const prev = defaultState();
    stampGymMutation(prev.gym, state.gym, 'device-main-1');
  }
  return state;
}

for (const count of [65, 200, 500]) {
  test(`Hotfix P0 — ${count} sesiones completas con E2EE real: cada documento/chunk queda muy por debajo del límite de Firestore y el round-trip conserva 100%`, async () => {
    const prevStorage = globalThis.localStorage;
    globalThis.localStorage = createMemoryStorage();
    const userId = `hotfix-user-${count}`;
    const key = await generateMdek();
    cryptoSession.setUnlocked(key, userId);

    const state = buildRealisticGymState(count, count === 65);
    if (count === 65) {
      // Confirm the uncompacted legacy payload really exceeded the old 900 KB limit!
      const bloatedRawBytes = measureSerializedBytes({ gym: state.gym });
      assert.ok(
        bloatedRawBytes > 900 * 1024,
        `El escenario legacy de 65 sesiones debía reproducir el exceso > 900 KB (actual: ${Math.round(bloatedRawBytes / 1024)} KB)`
      );
    }

    (globalThis as any).__LIFEOS_SYNTHETIC_CAPABILITY__ = {
      [userId]: { encryptionState: 'encrypted', encryptedModules: ['gym'] },
    };
    const testApp = initializeApp(
      { projectId: 'demo-lifeos', apiKey: 'demo-key', appId: '1:1:web:hotfix-test' },
      `hotfix-gym-${count}-${Date.now()}`
    );
    const testDb = getFirestore(testApp);
    setFirestoreDbForTesting(testDb);

    const writeOrder: string[] = [];
    const writtenDocs = new Map<string, Record<string, any>>();

    setChunkWriterForTesting(async (docId, payload) => {
      writeOrder.push(docId);
      writtenDocs.set(docId, payload);
    });

    setTransactionRunnerForTesting(async (_db, fn) => {
      const tx = {
        get: async () => ({ exists: () => false, data: () => undefined }),
        set: (ref: any, payload: any) => {
          const pathStr = typeof ref?.path === 'string' ? ref.path : '';
          if (pathStr.includes('/lifeosModules/') && payload?.module === 'gym') {
            writeOrder.push('gym');
            writtenDocs.set('gym', payload);
          }
        },
      };
      await fn(tx);
    });

    try {
      const res = await writeCloudModulesGuarded(userId, state, ['gym'], 'device-e2ee-test', {});
      await res.completion;

      // 1. Verify primary gym doc and chunks were written, and chunks were written BEFORE gym head
      const primaryDoc = writtenDocs.get('gym');
      assert.ok(primaryDoc, 'El documento principal lifeosModules/gym debe haberse escrito');
      const chunkEntries = [...writtenDocs.entries()].filter(([id]) => id !== 'gym');
      assert.ok(chunkEntries.length >= Math.floor((count - 10) / 10), `Debe haber chunks históricos para ${count} sesiones`);
      const gymOrderIndex = writeOrder.indexOf('gym');
      assert.equal(gymOrderIndex, writeOrder.length - 1, 'Los chunks deben persistirse ANTES del commit de lifeosModules/gym');

      // 2. Verify EVERY document is strictly E2EE encrypted and well below Firestore's 1 MiB (1,048,576 B) limit
      for (const [docId, docPayload] of writtenDocs.entries()) {
        assert.equal(docPayload.isEncrypted, true, `${docId} debe persistirse cifrado E2EE`);
        assert.equal(docPayload.syncProtocolVersion, 2, `${docId} debe usar syncProtocolVersion 2`);
        assert.equal(isCryptoEnvelope(docPayload.data), true, `${docId} debe tener CryptoEnvelope válido`);
        const { updatedAt: _omitServerTs, ...serializable } = docPayload;
        void _omitServerTs;
        const encodedBytes = measureSerializedBytes(serializable);
        assert.ok(
          encodedBytes <= GYM_MAX_DOC_ENCODED_BYTES,
          `${docId} (${Math.round(encodedBytes / 1024)} KB) excedió el tope seguro de ${Math.round(GYM_MAX_DOC_ENCODED_BYTES / 1024)} KB`
        );
        assert.ok(
          encodedBytes < 1024 * 1024,
          `${docId} excedió 1 MiB de Firestore`
        );
      }

      // 3. Round-trip decrypt + rehydrate + apply + merge -> 100% lossless
      const decodedPrimary = await decodeCloudModuleData(primaryDoc.data, 'gym', userId, key);
      assert.equal(decodedPrimary.mode, 'decrypted');
      if (decodedPrimary.mode !== 'decrypted') throw new Error('Primary gym decrypt failed');

      const chunkDocs: CloudGymChunkDoc[] = chunkEntries.map(([docId, payload]) => {
        const match = /^gym_(history|weight|measurements?)_chunk_(\d+)$/.exec(docId)!;
        const kind = match[1] === 'history' ? 'history' : match[1] === 'weight' ? 'weight' : 'measurements';
        return {
          docId,
          kind,
          index: Number(match[2]),
          data: payload.data,
          revision: payload.revision,
          isEncrypted: payload.isEncrypted,
          syncProtocolVersion: payload.syncProtocolVersion,
        };
      });

      const rehydrated = await rehydrateGymModuleFromChunks(decodedPrimary.data, chunkDocs, userId, key);
      assert.equal(rehydrated.status, 'ok');
      if (rehydrated.status !== 'ok') throw new Error('Rehydration failed');

      const pureRemote = extractPureModuleData(rehydrated.data);
      const restoredState = applySyncModule(defaultState(), 'gym', pureRemote);

      assert.equal(restoredState.gym.sessions.length, count, `Deben recuperarse las ${count} sesiones íntegras`);
      assert.deepEqual(
        restoredState.gym.sessions.map((s) => s.id),
        state.gym.sessions.map((s) => s.id)
      );
      assert.equal(restoredState.gym.routineTemplates.length, state.gym.routineTemplates.length);
      assert.equal(restoredState.gym.weight.length, state.gym.weight.length);
      assert.equal(restoredState.gym.measurements.length, state.gym.measurements.length);
      assert.equal(
        syncModuleFingerprint(state, 'gym'),
        syncDataFingerprint(pureRemote),
        'El fingerprint local y el remoto rehidratado deben coincidir exactamente para evitar conflictos espurios'
      );

      // Merge must also produce 0 conflicts and preserve 100% of sessions
      const merged = mergeSyncModuleWithConflicts(state, 'gym', pureRemote, pureRemote);
      assert.equal(merged.conflicts.length, 0);
      assert.equal(merged.state.gym.sessions.length, count);
    } finally {
      cryptoSession.lock();
      setChunkWriterForTesting(null);
      setFirestoreDbForTesting(null);
      setTransactionRunnerForTesting(null);
      delete (globalThis as any).__LIFEOS_SYNTHETIC_CAPABILITY__;
      globalThis.localStorage = prevStorage;
      await deleteApp(testApp);
    }
  });
}

test('Hotfix P0 — Migración retroactiva: nube legacy con 64 sesiones inline + local con 65 sesiones sincroniza limpio sin conflicto espurio ni pérdida', async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = createMemoryStorage();
  const userId = 'hotfix-legacy-64-to-65';
  const key = await generateMdek();
  cryptoSession.setUnlocked(key, userId);

  try {
    // 1. Remote cloud document in legacy pre-hotfix format: 64 sessions ALL inline, no _gymChunks, no chunk docs
    const remoteLegacyState = buildRealisticGymState(64, true);
    const remoteLegacyRaw = { gym: structuredClone(remoteLegacyState.gym) };
    delete (remoteLegacyRaw.gym as any).activeTimer;
    const encryptedLegacyRemote = await encodeCloudModuleData(remoteLegacyRaw, 'gym', userId, key);

    // 2. Decode + rehydrate legacy remote doc (zero chunk docs in Firestore)
    const decodedLegacy = await decodeCloudModuleData(encryptedLegacyRemote.data, 'gym', userId, key);
    assert.equal(decodedLegacy.mode, 'decrypted');
    if (decodedLegacy.mode !== 'decrypted') throw new Error('Legacy decrypt failed');

    const rehydratedLegacy = await rehydrateGymModuleFromChunks(decodedLegacy.data, [], userId, key);
    assert.equal(rehydratedLegacy.status, 'ok');
    if (rehydratedLegacy.status !== 'ok') throw new Error('Legacy rehydration failed');
    const pureRemoteLegacy = extractPureModuleData(rehydratedLegacy.data);
    const remoteStateBuilt = applySyncModule(structuredClone(remoteLegacyState), 'gym', pureRemoteLegacy);
    assert.equal(remoteStateBuilt.gym.sessions.length, 64);

    // 3. Local device started session #65 (e.g. training on rest day) while paired at rev-64
    const localState65 = structuredClone(remoteLegacyState);
    const session65 = buildRealisticSession(64, 'active');
    session65.id = 'gym-session-0065-rest-day';
    session65.date = '2026-11-29';
    localState65.gym.sessions = [session65, ...localState65.gym.sessions];
    stampGymMutation(remoteLegacyState.gym, localState65.gym, 'device-prod-pc');
    assert.equal(localState65.gym.sessions.length, 65);

    // 4. Initial sync decision must upload local cleanly (ZERO spurious conflict!)
    const decision = decideInitialSyncAction({
      localState: localState65,
      remoteState: remoteStateBuilt,
      paired: true,
      knownRevisions: { gym: 'rev-64' },
      baselines: { gym: syncModuleFingerprint(remoteStateBuilt, 'gym') },
      remoteRevisions: { gym: 'rev-64' },
    });
    assert.equal(decision.action, 'reconcile_paired');
    if (decision.action === 'reconcile_paired') {
      assert.deepEqual(decision.conflicts, []);
      assert.deepEqual(decision.local, ['gym']);
    }

    // 5. Even if a 3-way merge runs directly, 0 conflicts & all 65 sessions survive
    const merged = mergeSyncModuleWithConflicts(
      localState65,
      'gym',
      pureRemoteLegacy,
      pureRemoteLegacy
    );
    assert.equal(merged.conflicts.length, 0);
    assert.equal(merged.state.gym.sessions.length, 65);
    assert.ok(merged.state.gym.sessions.some((s) => s.id === 'gym-session-0065-rest-day'));

    // 6. Verify shrinking from 65 -> 5 sessions ignores stale Firestore chunk docs thanks to _gymChunks manifest
    const split65 = splitGymData(syncModuleData(localState65, 'gym') as Record<string, unknown>, { includeManifest: true });
    assert.equal(split65.historyChunks.length, 6);

    const staleChunkDocs: CloudGymChunkDoc[] = await Promise.all(
      split65.historyChunks.map(async (chunk, idx) => {
        const docId = `gym_history_chunk_${idx}`;
        const enc = await encodeCloudModuleData({ sessions: chunk }, docId, userId, key);
        return {
          docId,
          kind: 'history',
          index: idx,
          data: enc.data,
          revision: `rev-old-${idx}`,
          isEncrypted: true,
          syncProtocolVersion: 2,
        };
      })
    );

    const trimmedState = structuredClone(localState65);
    trimmedState.gym.sessions = trimmedState.gym.sessions.slice(0, 5);
    const split5 = splitGymData(syncModuleData(trimmedState, 'gym') as Record<string, unknown>, { includeManifest: true });
    const rehydratedTrimmed = await rehydrateGymModuleFromChunks(split5.primaryGym, staleChunkDocs, userId, key);
    assert.equal(rehydratedTrimmed.status, 'ok');
    if (rehydratedTrimmed.status !== 'ok') throw new Error('Trimmed rehydration failed');
    const finalTrimmed = applySyncModule(defaultState(), 'gym', extractPureModuleData(rehydratedTrimmed.data));
    assert.equal(finalTrimmed.gym.sessions.length, 5, 'Chunks obsoletos en Firestore no deben resucitar sesiones eliminadas');
  } finally {
    cryptoSession.lock();
    globalThis.localStorage = prevStorage;
  }
});

test('Hotfix P0 — Dynamic post-encryption chunk splitting mantiene chunks incompresibles por debajo de 700 KB', async () => {
  const userId = 'hotfix-incompressible-user';
  const key = await generateMdek();
  // Create 4 incompressible sessions (~140 KB each) that together would exceed 700 KB post-encryption
  const randomChunk = (seed: number, len: number) => {
    let out = '';
    let x = seed + 1;
    for (let i = 0; i < len; i++) {
      x = (x * 1664525 + 1013904223) >>> 0;
      out += String.fromCharCode(33 + (x % 90));
    }
    return out;
  };
  const heavySessions = Array.from({ length: 4 }, (_, idx) => ({
    ...buildRealisticSession(idx),
    weekLabel: randomChunk(idx + 7, 130_000),
  }));

  const prepared = await prepareEncodedGymChunks(
    userId,
    [heavySessions],
    key,
    'device-heavy',
    Date.now(),
    'sessions',
    'gym_history_chunk'
  );

  assert.ok(prepared.finalChunks.length >= 2, 'Un chunk incompresible > 700 KB debe dividirse dinámicamente');
  assert.equal(prepared.finalChunks.flat().length, heavySessions.length, 'No debe perderse ninguna sesión al re-particionar');
  for (const entry of prepared.entries) {
    assert.ok(
      entry.encodedBytes <= GYM_MAX_DOC_ENCODED_BYTES,
      `${entry.docId} (${entry.encodedBytes} B) excede el límite post-cifrado`
    );
  }
});

test('Hotfix P0 — saveSyncRecoverySnapshot sobrevive a cuotas ajustadas omitiendo solo gym._sync sin perder sesiones', () => {
  const state65 = buildRealisticGymState(65, true);
  const fullSize = JSON.stringify(state65).length;
  const leanGym = { ...state65.gym };
  delete leanGym._sync;
  const leanSize = JSON.stringify({ ...state65, gym: leanGym }).length;
  assert.ok(leanSize < fullSize * 0.4, 'Quitar _sync debe reducir drásticamente el tamaño del snapshot de recuperación');

  const tightStorage = createMemoryStorage(leanSize + 5000);
  const ok = saveSyncRecoverySnapshot('quota-user', 'remote', state65, tightStorage);
  assert.equal(ok, true, 'El snapshot de recuperación debe guardarse sin bloquear la resolución de conflicto');
  const saved = JSON.parse(tightStorage.getItem('lifeos-sync-snapshot-remote:quota-user') || '{}') as LifeOSState;
  assert.equal(saved.gym.sessions.length, 65, 'Todas las 65 sesiones deben preservarse intactas en el snapshot');
});

test('Hotfix P0 — Regresión de bloqueo falso: errores operativos (incluida la palabra "sesión") JAMÁS disparan estado locked ni bucle de contraseña', () => {
  const operationalErrors = [
    new Error('La sesión de gimnasio es demasiado grande. Archiva o elimina sesiones antiguas para poder sincronizar.'),
    new Error('No se pudieron guardar los fragmentos del historial de gimnasio. Tus datos siguen seguros en este dispositivo; reintentá la sincronización.'),
    new Error('Failed to fetch'),
    new Error('Quota exceeded while writing Firestore document'),
    new Error('Missing or insufficient permissions'),
    new Error('Protocolo remoto incompatible: gym'),
  ];

  for (const err of operationalErrors) {
    assert.equal(isVaultLockSyncError(err, true), false, `Con bóveda desbloqueada nunca es lock error: ${err.message}`);
    assert.equal(isVaultLockSyncError(err, false), false, `Error operativo nunca es lock error: ${err.message}`);
    assert.equal(
      shouldShowVaultLockBanner({
        syncStatus: 'error',
        syncErrorMessage: err.message,
        isVaultUnlocked: true,
      }),
      false,
      `Nunca debe mostrar banner de bóveda bloqueada para error operativo (desbloqueada): ${err.message}`
    );
    assert.equal(
      shouldShowVaultLockBanner({
        syncStatus: 'error',
        syncErrorMessage: err.message,
        isVaultUnlocked: false,
      }),
      false,
      `Nunca debe mostrar banner de bóveda bloqueada para error operativo: ${err.message}`
    );
  }

  // CloudProtocolConflict (syncStatus='locked' with non-vault message) must NOT ask for vault password
  assert.equal(
    shouldShowVaultLockBanner({
      syncStatus: 'locked',
      syncErrorMessage: 'Protocolo remoto incompatible: gym',
      isVaultUnlocked: false,
    }),
    false
  );

  // Genuine VaultLockedSyncError DOES trigger vault unlock ONLY while vault is actually locked
  const genuineLockErr = new VaultLockedSyncError('Desbloqueá la sesión para sincronizar');
  assert.equal(isVaultLockSyncError(genuineLockErr, false), true);
  assert.equal(isVaultLockSyncError(genuineLockErr, true), false, 'Si la bóveda ya está desbloqueada, no debe quedar atrapada en lock');
  assert.equal(
    shouldShowVaultLockBanner({
      syncStatus: 'locked',
      syncErrorMessage: genuineLockErr.message,
      isVaultUnlocked: false,
    }),
    true
  );
  assert.equal(
    shouldShowVaultLockBanner({
      syncStatus: 'locked',
      syncErrorMessage: genuineLockErr.message,
      isVaultUnlocked: true,
    }),
    false,
    'Al ingresar la contraseña válida (isVaultUnlocked=true), el banner de bloqueo debe desaparecer inmediatamente'
  );

  // Verify App.tsx does NOT contain the old buggy `.includes('sesión')` heuristic
  const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.doesNotMatch(
    appSrc,
    /syncErrorMessage\.toLowerCase\(\)\.includes\(['"]sesión['"]\)/,
    'App.tsx no debe clasificar errores como bloqueo de bóveda solo por contener la palabra "sesión"'
  );
  assert.match(appSrc, /shouldShowVaultLockBanner/);
});

test('Hotfix P0 — compactGymSyncMetadata preserva monotonicidad Lamport y recreaciones post-tombstone', () => {
  const state = buildRealisticGymState(80, true);
  const originalClock = state.gym._sync!.clock;
  const tombPath = gymSyncPath.session('recreated-session');
  state.gym._sync!.tombstones[tombPath] = { counter: originalClock + 1, deviceId: 'dev-a' };
  state.gym._sync!.fields[`${tombPath}/$entity`] = { counter: originalClock + 2, deviceId: 'dev-b' };
  state.gym._sync!.clock = originalClock + 2;

  const compacted = compactGymSyncMetadata(state.gym);
  assert.ok(compacted);
  assert.equal(compacted.clock, originalClock + 2, 'El reloj Lamport debe mantenerse estrictamente monótono');
  assert.ok(
    Object.keys(compacted.fields).length <= 1500 + 5,
    `Los campos de _sync deben quedar acotados (actual: ${Object.keys(compacted.fields).length})`
  );
  assert.deepEqual(
    compacted.fields[`${tombPath}/$entity`],
    { counter: originalClock + 2, deviceId: 'dev-b' },
    'Las recreaciones posteriores a un tombstone deben preservarse siempre'
  );
});
