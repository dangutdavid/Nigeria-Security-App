import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useRef, useState } from "react";

import { useAuth } from "@/context/AuthContext";
import {
  type AgencyRecordKind,
  fetchRecords,
  mergeRemote,
  type PushOutcome,
  pushDelete,
  pushRecord,
  type RemoteRecord,
} from "@/services/agencyRecordRepository";
import {
  afterUpload,
  findStale,
  nextEntry,
  parseQueue,
  type QueueEntry,
  serializeQueue,
  shouldTry,
  type UnsentRecord,
  unsentView,
} from "@/services/agencyRecordQueue";
import { pendingUploadsKey, registerStaffStore } from "@/services/staffData";

const SYNC_INTERVAL_MS = 30000;

/**
 * Keeps one list of officer-filed records in step with the server while a
 * member of `agency` is signed in: local changes are uploaded (and retried
 * until the server answers), and colleagues' changes are merged in every
 * 30 seconds. The list on the device remains the working copy, so everything
 * still works offline.
 *
 * `items` is the current list; `apply` must update it from the latest state,
 * e.g. `(merge) => setItems((prev) => merge(prev))`.
 * Call `saved(item)` after adding or changing a record, `removed(id)` after
 * deleting one. `ours`, when given, says whether a record is this agency's to
 * send; one that is not keeps waiting for its own agency to sign in.
 * `normalize`, when given, repairs or rejects (null) each record the server
 * sends, so one malformed record cannot break the screens.
 *
 * `unsent` lists the records whose change the server has not confirmed, with
 * the reason when it refused one. A change made on a copy that someone else
 * has since changed is not sent over their work: it waits as a conflict until
 * the officer chooses `takeTheirs(id)` or `sendMine(id)`.
 *
 * The changes still waiting belong to the signed-in session: they are read
 * back at sign-in, and at sign-out the hook forgets them and stops writing
 * (see services/staffData.ts), so one officer's uploads never run under the
 * next one's name.
 */
export function useAgencyRecordSync<T extends { id: string }>(
  kind: AgencyRecordKind,
  agency: string,
  items: T[],
  apply: (merge: (current: T[]) => T[]) => void,
  ours?: (item: T) => boolean,
  normalize?: (payload: unknown) => T | null,
) {
  const { user, apiSessionEstablished } = useAuth();
  const active = apiSessionEstablished && user?.agency === agency;
  const staffId = user?.id;
  const staffAgency = user?.agency;
  const storageKey = pendingUploadsKey(kind);

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const activeRef = useRef(active);
  activeRef.current = active;
  const oursRef = useRef(ours);
  oursRef.current = ours;
  const normalizeRef = useRef(normalize);
  normalizeRef.current = normalize;
  const agencyRef = useRef(staffAgency);
  agencyRef.current = staffAgency;
  /** Changes not yet confirmed by the server, updated synchronously. */
  const pending = useRef(new Map<string, QueueEntry<T>>());
  /** The server version of each record, as last seen. */
  const versions = useRef(new Map<string, string | undefined>());
  const [unsent, setUnsent] = useState<ReadonlyMap<string, UnsentRecord>>(() => new Map());
  /**
   * Who is signed in, set at sign-in and emptied the moment sign-out begins.
   * Work that was started for one session checks it before writing anything,
   * so a late answer never lands in storage after sign-out or in the next
   * user's list.
   */
  const session = useRef<string | undefined>(undefined);
  /** Runs storage and network work one step at a time. */
  const queue = useRef<Promise<void>>(Promise.resolve());

  const enqueue = useCallback((task: () => Promise<void>) => {
    queue.current = queue.current.then(task).catch((error) => {
      console.warn(`[agencyRecords] ${kind} sync step failed:`, error);
    });
  }, [kind]);

  const publish = useCallback(() => setUnsent(unsentView(pending.current)), []);

  const persistPending = useCallback(async () => {
    if (!session.current) return;
    publish();
    await AsyncStorage.setItem(storageKey, JSON.stringify(serializeQueue(pending.current)));
  }, [publish, storageKey]);

  const noteVersions = useCallback((remote: RemoteRecord<T>[]) => {
    for (const record of remote) versions.current.set(record.id, record.updatedAt);
  }, []);

  /** Upload what is waiting. True when the server took at least one change. */
  const upload = useCallback(async (): Promise<boolean> => {
    if (!activeRef.current || !session.current) return false;
    let sent = false;
    for (const [id, entry] of [...pending.current]) {
      if (!shouldTry(entry, Date.now())) continue;
      const item = entry.op === "save" ? entry.item ?? itemsRef.current.find((i) => i.id === id) : undefined;
      if (item && oursRef.current && !oursRef.current(item)) continue;
      // A queued save whose record is gone from the device has nothing to send.
      const result: PushOutcome =
        entry.op === "delete" ? await pushDelete(kind, id) : item ? await pushRecord(kind, item, entry.base) : { status: "done" };
      if (result.status === "done") {
        sent = true;
        versions.current.set(id, result.updatedAt);
      }
      const current = pending.current.get(id);
      if (current !== entry) {
        // Changed again while uploading: the newer change now builds on what the server took.
        if (result.status === "done" && current && current.base === entry.base) {
          pending.current.set(id, { ...current, base: result.updatedAt });
        }
        continue;
      }
      // A deletion the server refused is let go: its copy comes back on the next merge.
      const next = entry.op === "delete" && result.status === "refused" ? undefined : afterUpload(entry, result, Date.now());
      if (next) pending.current.set(id, next);
      else pending.current.delete(id);
    }
    await persistPending();
    return sent;
  }, [kind, persistPending]);

  const sync = useCallback(async () => {
    const startedFor = session.current;
    if (!activeRef.current || !startedFor) return;
    // Look first, so a change made on an old copy is not sent over newer work.
    const before = await fetchRecords<T>(kind);
    if (session.current !== startedFor) return;
    if (before) {
      noteVersions(before);
      const stale = findStale(pending.current, before);
      for (const [id, entry] of stale) pending.current.set(id, entry);
    }
    const sent = await upload();
    const after = sent ? await fetchRecords<T>(kind) : null;
    if (after) noteVersions(after);
    // After an upload only a fresh copy will do: the earlier one predates it.
    const remote = sent ? after : before;
    if (remote && session.current === startedFor) {
      applyRef.current((current) =>
        mergeRemote(current, remote, new Set(pending.current.keys()), normalizeRef.current),
      );
    }
  }, [kind, noteVersions, upload]);

  // At sign-in, restore the changes that were still waiting when the app last closed.
  useEffect(() => {
    if (!staffId) return;
    session.current = staffId;
    enqueue(async () => {
      const stored = await AsyncStorage.getItem(storageKey);
      if (session.current !== staffId) return;
      for (const [id, entry] of parseQueue<T>(stored)) {
        if (!pending.current.has(id)) pending.current.set(id, entry);
      }
      publish();
    });
  }, [enqueue, publish, staffId, storageKey]);

  // Sign-out asks for one last upload, then has this list forget its queue.
  useEffect(
    () =>
      registerStaffStore({
        flush: () => {
          enqueue(async () => {
            await upload();
          });
          return queue.current;
        },
        clear: () => {
          session.current = undefined;
          pending.current.clear();
          versions.current.clear();
          setUnsent(new Map());
        },
      }),
    [enqueue, upload],
  );

  useEffect(() => {
    if (!active) return;
    enqueue(sync);
    const timer = setInterval(() => enqueue(sync), SYNC_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [active, enqueue, sync]);

  const change = useCallback((id: string, update: (entry: QueueEntry<T> | undefined) => QueueEntry<T> | undefined) => {
    if (!session.current) return;
    const next = update(pending.current.get(id));
    if (next) pending.current.set(id, next);
    else pending.current.delete(id);
    enqueue(async () => {
      await persistPending();
      await sync();
    });
  }, [enqueue, persistPending, sync]);

  const mark = useCallback(
    (id: string, op: { op: "save" | "delete"; item?: T }) =>
      change(id, (previous) => nextEntry(previous, op, versions.current.get(id), agencyRef.current)),
    [change],
  );

  const saved = useCallback((item: T) => mark(item.id, { op: "save", item }), [mark]);
  const removed = useCallback((id: string) => mark(id, { op: "delete" }), [mark]);
  /** Drop this device's change and take the server's copy at the next merge. */
  const takeTheirs = useCallback((id: string) => change(id, () => undefined), [change]);
  /** Send this device's change over the newer copy, as the officer chose. */
  const sendMine = useCallback(
    (id: string) =>
      change(id, (entry) =>
        entry ? { ...entry, base: versions.current.get(id), conflict: undefined, problem: undefined, refusedAt: undefined } : entry,
      ),
    [change],
  );
  return { saved, removed, unsent, takeTheirs, sendMine };
}
