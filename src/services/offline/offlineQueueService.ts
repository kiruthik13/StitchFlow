import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SQLite from 'expo-sqlite';
import { apiRequest } from '../api/apiClient';

export interface QueuedProductionEvent {
  kind: 'cutting' | 'stage';
  requestId: string;
  bundleId: string;
  stepId?: string;
  quantity: number;
  occurredAt: string;
  actorId: string;
}

export interface ReplayOutcome {
  requestId: string;
  status: 'confirmed' | 'conflict' | 'rejected' | 'retry';
  code?: string;
  result?: unknown;
}

export interface ReplaySummary {
  confirmed: number;
  conflicts: number;
  rejected: number;
  remaining: number;
}

const QUEUE_STORAGE_KEY = '@stitchflow_offline_production_queue_v1';
const SQLITE_DB_NAME = 'stitchflow_offline_queue.db';

let sqliteDbPromise: Promise<SQLite.SQLiteDatabase | null> | null = null;
let migrationDone = false;

async function getSqliteDb(): Promise<SQLite.SQLiteDatabase | null> {
  if (!sqliteDbPromise) {
    sqliteDbPromise = (async () => {
      try {
        const db = await SQLite.openDatabaseAsync(SQLITE_DB_NAME);
        await db.execAsync(`
          PRAGMA journal_mode = WAL;
          CREATE TABLE IF NOT EXISTS offline_production_queue (
            request_id TEXT PRIMARY KEY NOT NULL,
            kind TEXT NOT NULL CHECK (kind IN ('cutting', 'stage')),
            bundle_id TEXT NOT NULL,
            step_id TEXT,
            quantity INTEGER NOT NULL CHECK (quantity > 0),
            occurred_at TEXT NOT NULL,
            actor_id TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
          );
          CREATE INDEX IF NOT EXISTS idx_offline_queue_actor ON offline_production_queue(actor_id, occurred_at);
        `);
        return db;
      } catch {
        return null;
      }
    })();
  }
  const db = await sqliteDbPromise;
  if (db && !migrationDone) {
    migrationDone = true;
    await migrateLegacyAsyncStorageToSqlite(db);
  }
  return db;
}

async function migrateLegacyAsyncStorageToSqlite(db: SQLite.SQLiteDatabase): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(QUEUE_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      await AsyncStorage.removeItem(QUEUE_STORAGE_KEY);
      return;
    }
    await db.withExclusiveTransactionAsync(async (txn) => {
      for (const item of parsed as QueuedProductionEvent[]) {
        await txn.runAsync(
          `INSERT OR IGNORE INTO offline_production_queue
             (request_id, kind, bundle_id, step_id, quantity, occurred_at, actor_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [item.requestId, item.kind, item.bundleId, item.stepId ?? null, item.quantity, item.occurredAt, item.actorId],
        );
      }
    });
    await AsyncStorage.removeItem(QUEUE_STORAGE_KEY);
  } catch {
    // Preserve AsyncStorage items if migration encounters a transient error
  }
}

async function readQueueFallback(): Promise<QueuedProductionEvent[]> {
  try {
    const raw = await AsyncStorage.getItem(QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueuedProductionEvent[]) : [];
  } catch {
    return [];
  }
}

async function writeQueueFallback(events: QueuedProductionEvent[]): Promise<void> {
  await AsyncStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(events));
}

export async function enqueueProductionEvent(event: QueuedProductionEvent): Promise<number> {
  const db = await getSqliteDb();
  if (db) {
    await db.withExclusiveTransactionAsync(async (txn) => {
      await txn.runAsync(
        `INSERT OR REPLACE INTO offline_production_queue
           (request_id, kind, bundle_id, step_id, quantity, occurred_at, actor_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [event.requestId, event.kind, event.bundleId, event.stepId ?? null, event.quantity, event.occurredAt, event.actorId],
      );
    });
    const row = await db.getFirstAsync<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM offline_production_queue');
    return Number(row?.cnt ?? 0);
  }
  const current = await readQueueFallback();
  const deduped = current.filter((item) => item.requestId !== event.requestId);
  deduped.push(event);
  await writeQueueFallback(deduped);
  return deduped.length;
}

export async function getQueuedProductionEvents(actorId?: string): Promise<QueuedProductionEvent[]> {
  const db = await getSqliteDb();
  if (db) {
    const rows = actorId
      ? await db.getAllAsync<{
          kind: 'cutting' | 'stage';
          request_id: string;
          bundle_id: string;
          step_id: string | null;
          quantity: number;
          occurred_at: string;
          actor_id: string;
        }>('SELECT kind, request_id, bundle_id, step_id, quantity, occurred_at, actor_id FROM offline_production_queue WHERE actor_id = ? ORDER BY occurred_at ASC', [actorId])
      : await db.getAllAsync<{
          kind: 'cutting' | 'stage';
          request_id: string;
          bundle_id: string;
          step_id: string | null;
          quantity: number;
          occurred_at: string;
          actor_id: string;
        }>('SELECT kind, request_id, bundle_id, step_id, quantity, occurred_at, actor_id FROM offline_production_queue ORDER BY occurred_at ASC');
    return rows.map((r) => ({
      kind: r.kind,
      requestId: r.request_id,
      bundleId: r.bundle_id,
      ...(r.step_id ? { stepId: r.step_id } : {}),
      quantity: Number(r.quantity),
      occurredAt: r.occurred_at,
      actorId: r.actor_id,
    }));
  }
  const all = await readQueueFallback();
  return actorId ? all.filter((item) => item.actorId === actorId) : all;
}

export async function replayProductionQueue(actorId: string): Promise<ReplaySummary> {
  const mine = await getQueuedProductionEvents(actorId);
  if (!mine.length) {
    return { confirmed: 0, conflicts: 0, rejected: 0, remaining: 0 };
  }

  const batch = mine.slice(0, 25);
  const outcomes = await apiRequest<ReplayOutcome[]>('/sync/production', {
    method: 'POST',
    body: JSON.stringify({
      actorId,
      events: batch.map(({ kind, requestId, bundleId, stepId, quantity, occurredAt }) => ({
        kind,
        requestId,
        bundleId,
        ...(stepId ? { stepId } : {}),
        quantity,
        occurredAt,
      })),
    }),
  });

  const retryIds = new Set(outcomes.filter((o) => o.status === 'retry').map((o) => o.requestId));
  const terminalIds = batch.map((ev) => ev.requestId).filter((id) => !retryIds.has(id));

  const db = await getSqliteDb();
  if (db) {
    if (terminalIds.length > 0) {
      await db.withExclusiveTransactionAsync(async (txn) => {
        for (const reqId of terminalIds) {
          await txn.runAsync('DELETE FROM offline_production_queue WHERE request_id = ? AND actor_id = ?', [reqId, actorId]);
        }
      });
    }
    const row = await db.getFirstAsync<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM offline_production_queue WHERE actor_id = ?',
      [actorId],
    );
    return {
      confirmed: outcomes.filter((o) => o.status === 'confirmed').length,
      conflicts: outcomes.filter((o) => o.status === 'conflict').length,
      rejected: outcomes.filter((o) => o.status === 'rejected').length,
      remaining: Number(row?.cnt ?? 0),
    };
  }

  const all = await readQueueFallback();
  const others = all.filter((item) => item.actorId !== actorId);
  const retryEvents = batch.filter((ev) => retryIds.has(ev.requestId));
  const nextMine = [...retryEvents, ...mine.slice(25)];
  await writeQueueFallback([...others, ...nextMine]);

  return {
    confirmed: outcomes.filter((o) => o.status === 'confirmed').length,
    conflicts: outcomes.filter((o) => o.status === 'conflict').length,
    rejected: outcomes.filter((o) => o.status === 'rejected').length,
    remaining: nextMine.length,
  };
}
