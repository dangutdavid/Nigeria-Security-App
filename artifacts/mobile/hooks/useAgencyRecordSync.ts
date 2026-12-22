import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useRef } from "react";

import { useAuth } from "@/context/AuthContext";
import {
  type AgencyRecordKind,
  fetchRecords,
  mergeRemote,
  pushDelete,
  pushRecord,
} from "@/services/agencyRecordRepository";

const SYNC_INTERVAL_MS = 30000;

type Pending<T> = { op: "save"; item?: T } | { op: "delete" };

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
 * deleting one.
 */
export function useAgencyRecordSync<T extends { id: string }>(
  kind: AgencyRecordKind,
  agency: string,
  items: T[],
  apply: (merge: (current: T[]) => T[]) => void,
) {
  const { user, apiSessionEstablished } = useAuth();
  const active = apiSessionEstablished && user?.agency === agency;
  const storageKey = `@agency_records_pending_${kind}`;

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const activeRef = useRef(active);
  activeRef.current = active;
  /** Changes not yet confirmed by the server, updated synchronously. */
  const pending = useRef(new Map<string, Pending<T>>());
  /** Runs storage and network work one step at a time. */
  const queue = useRef<Promise<void>>(Promise.resolve());

  const enqueue = useCallback((task: () => Promise<void>) => {
    queue.current = queue.current.then(task).catch((error) => {
      console.warn(`[agencyRecords] ${kind} sync step failed:`, error);
    });
  }, [kind]);

  const persistPending = useCallback(async () => {
    const ops = Object.fromEntries([...pending.current].map(([id, p]) => [id, p.op]));
    await AsyncStorage.setItem(storageKey, JSON.stringify(ops));
  }, [storageKey]);

  const sync = useCallback(async () => {
    if (!activeRef.current) return;
    for (const [id, entry] of [...pending.current]) {
      const item = entry.op === "save" ? entry.item ?? itemsRef.current.find((i) => i.id === id) : undefined;
      // A queued save whose record is gone from the device has nothing to send.
      const result =
        entry.op === "delete" ? await pushDelete(kind, id) : item ? await pushRecord(kind, item) : "done";
      // Clear only if the record was not changed again while uploading.
      if (result === "done" && pending.current.get(id) === entry) pending.current.delete(id);
    }
    await persistPending();
    const remote = await fetchRecords<T>(kind);
    if (remote) applyRef.current((current) => mergeRemote(current, remote, new Set(pending.current.keys())));
  }, [kind, persistPending]);

  // Restore changes that were still waiting when the app last closed.
  useEffect(() => {
    enqueue(async () => {
      const stored = await AsyncStorage.getItem(storageKey);
      const ops = stored ? (JSON.parse(stored) as Record<string, "save" | "delete">) : {};
      for (const [id, op] of Object.entries(ops)) {
        if (!pending.current.has(id)) pending.current.set(id, { op });
      }
    });
  }, [enqueue, storageKey]);

  useEffect(() => {
    if (!active) return;
    enqueue(sync);
    const timer = setInterval(() => enqueue(sync), SYNC_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [active, enqueue, sync]);

  const mark = useCallback((id: string, entry: Pending<T>) => {
    pending.current.set(id, entry);
    enqueue(async () => {
      await persistPending();
      await sync();
    });
  }, [enqueue, persistPending, sync]);

  const saved = useCallback((item: T) => mark(item.id, { op: "save", item }), [mark]);
  const removed = useCallback((id: string) => mark(id, { op: "delete" }), [mark]);
  return { saved, removed };
}
