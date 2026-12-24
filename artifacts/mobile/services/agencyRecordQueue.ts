import type { PushOutcome, RemoteRecord } from "@/services/agencyRecordRepository";

/**
 * The upload queue of one kind of officer record: the changes made on this
 * device that the server has not confirmed. Kept in device storage under
 * pendingUploadsKey(kind) as { [record id]: entry }. Older versions of the app
 * stored only the operation ("save" or "delete"); those are still read.
 *
 * A change stays in the queue until the server has it. A change the server
 * refused, or one made on a copy a colleague has since changed, also stays:
 * it is shown as not sent and counted at sign-out, never dropped silently.
 */
export interface QueueEntry<T> {
  op: "save" | "delete";
  /** The record as it was saved; absent after a restart (the device list has it). */
  item?: T;
  /** The server version (updatedAt) the change was made on; none for a new record. */
  base?: string;
  /** The agency of the officer who made the change. */
  by?: string;
  /** Why it has not been sent, in words for the officer. */
  problem?: string;
  /** When the server last refused it (ms); a refusal is tried again after a while. */
  refusedAt?: number;
  /** A colleague changed the record first; waits for the officer to choose. */
  conflict?: boolean;
}

export type StoredEntry = "save" | "delete" | Omit<QueueEntry<never>, "item">;

/** What a screen needs to show a record as not sent. */
export interface UnsentRecord {
  problem?: string;
  conflict?: boolean;
}

export const CONFLICT_PROBLEM =
  "Someone else changed this record after your copy was made, so your change has not been sent.";

/** A refusal may pass (for example after two-step setup), so it is tried again after this long. */
export const REFUSED_RETRY_MS = 10 * 60 * 1000;

export function parseQueue<T>(raw: string | null): Map<string, QueueEntry<T>> {
  const queue = new Map<string, QueueEntry<T>>();
  let stored: unknown;
  try {
    stored = raw ? JSON.parse(raw) : {};
  } catch {
    return queue;
  }
  if (!stored || typeof stored !== "object") return queue;
  for (const [id, value] of Object.entries(stored as Record<string, unknown>)) {
    if (value === "save" || value === "delete") queue.set(id, { op: value });
    else if (value && typeof value === "object" && ((value as QueueEntry<T>).op === "save" || (value as QueueEntry<T>).op === "delete")) {
      const { item: _item, ...entry } = value as QueueEntry<T>;
      queue.set(id, entry);
    }
  }
  return queue;
}

export function serializeQueue<T>(queue: ReadonlyMap<string, QueueEntry<T>>): Record<string, StoredEntry> {
  return Object.fromEntries([...queue].map(([id, { item: _item, ...entry }]) => [id, entry]));
}

/**
 * The entry for a new change to a record. A change made on top of one still
 * waiting keeps that one's base version (the copy the officer started from)
 * and any conflict still to be settled; a refusal is cleared, so the new
 * version is tried at once.
 */
export function nextEntry<T>(
  previous: QueueEntry<T> | undefined,
  change: { op: "save" | "delete"; item?: T },
  seenVersion: string | undefined,
  by: string | undefined,
): QueueEntry<T> {
  const entry: QueueEntry<T> = { ...change, base: previous ? previous.base : seenVersion, by: previous?.by ?? by };
  if (previous?.conflict && change.op === "save") {
    entry.conflict = true;
    entry.problem = previous.problem;
  }
  return entry;
}

/** Whether this upload should be tried now. */
export function shouldTry(entry: QueueEntry<unknown>, now: number): boolean {
  if (entry.conflict) return false;
  return entry.refusedAt === undefined || now - entry.refusedAt >= REFUSED_RETRY_MS;
}

/**
 * Before uploading: a save made on a copy older than the server's current one
 * would overwrite a colleague's work, so it is held back as a conflict.
 * Returns the entries to replace.
 */
export function findStale<T>(
  queue: ReadonlyMap<string, QueueEntry<T>>,
  remote: readonly RemoteRecord<unknown>[],
): Map<string, QueueEntry<T>> {
  const versions = new Map(remote.map((record) => [record.id, record.updatedAt]));
  const stale = new Map<string, QueueEntry<T>>();
  for (const [id, entry] of queue) {
    if (entry.op !== "save" || entry.conflict || !entry.base) continue;
    const current = versions.get(id);
    if (current && current !== entry.base) stale.set(id, { ...entry, conflict: true, problem: CONFLICT_PROBLEM });
  }
  return stale;
}

/** The entry after an upload: undefined when the server has it, the same entry to retry later. */
export function afterUpload<T>(entry: QueueEntry<T>, result: PushOutcome, now: number): QueueEntry<T> | undefined {
  switch (result.status) {
    case "done":
      return undefined;
    case "retry":
      return entry;
    case "refused":
      return { ...entry, problem: `The server did not accept it: ${result.reason}`, refusedAt: now };
    case "conflict":
      return { ...entry, conflict: true, problem: CONFLICT_PROBLEM };
  }
}

export function unsentView<T>(queue: ReadonlyMap<string, QueueEntry<T>>): Map<string, UnsentRecord> {
  return new Map([...queue].map(([id, entry]) => [id, { problem: entry.problem, conflict: entry.conflict }]));
}
