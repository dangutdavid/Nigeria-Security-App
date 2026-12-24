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
import { pendingUploadsKey, registerStaffStore } from "@/services/staffData";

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
 * deleting one. `ours`, when given, says whether a record is this agency's to
 * send; one that is not keeps waiting for its own agency to sign in.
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
) {
  const { user, apiSessionEstablished } = useAuth();
  const active = apiSessionEstablished && user?.agency === agency;
  const staffId = user?.id;
  const storageKey = pendingUploadsKey(kind);

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const activeRef = useRef(active);
  activeRef.current = active;
  const oursRef = useRef(ours);
  oursRef.current = ours;
  /** Changes not yet confirmed by the server, updated synchronously. */
  const pending = useRef(new Map<string, Pending<T>>());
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

  const persistPending = useCallback(async () => {
    if (!session.current) return;
    const ops = Object.fromEntries([...pending.current].map(([id, p]) => [id, p.op]));
    await AsyncStorage.setItem(storageKey, JSON.stringify(ops));
  }, [storageKey]);

  const upload = useCallback(async () => {
    if (!activeRef.current || !session.current) return;
    for (const [id, entry] of [...pending.current]) {
      const item = entry.op === "save" ? entry.item ?? itemsRef.current.find((i) => i.id === id) : undefined;
      if (item && oursRef.current && !oursRef.current(item)) continue;
      // A queued save whose record is gone from the device has nothing to send.
      const result =
        entry.op === "delete" ? await pushDelete(kind, id) : item ? await pushRecord(kind, item) : "done";
      // Clear only if the record was not changed again while uploading.
      if (result === "done" && pending.current.get(id) === entry) pending.current.delete(id);
    }
    await persistPending();
  }, [kind, persistPending]);

  const sync = useCallback(async () => {
    const startedFor = session.current;
    if (!activeRef.current || !startedFor) return;
    await upload();
    const remote = await fetchRecords<T>(kind);
    if (remote && session.current === startedFor) {
      applyRef.current((current) => mergeRemote(current, remote, new Set(pending.current.keys())));
    }
  }, [kind, upload]);

  // At sign-in, restore the changes that were still waiting when the app last closed.
  useEffect(() => {
    if (!staffId) return;
    session.current = staffId;
    enqueue(async () => {
      const stored = await AsyncStorage.getItem(storageKey);
      if (session.current !== staffId) return;
      const ops = stored ? (JSON.parse(stored) as Record<string, "save" | "delete">) : {};
      for (const [id, op] of Object.entries(ops)) {
        if (!pending.current.has(id)) pending.current.set(id, { op });
      }
    });
  }, [enqueue, staffId, storageKey]);

  // Sign-out asks for one last upload, then has this list forget its queue.
  useEffect(
    () =>
      registerStaffStore({
        flush: () => {
          enqueue(upload);
          return queue.current;
        },
        clear: () => {
          session.current = undefined;
          pending.current.clear();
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

  const mark = useCallback((id: string, entry: Pending<T>) => {
    if (!session.current) return;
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
