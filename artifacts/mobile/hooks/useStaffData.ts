import { useEffect, useRef } from "react";

import { useAuth } from "@/context/AuthContext";
import { type StaffStore, registerStaffStore } from "@/services/staffData";

/**
 * Keeps a list of staff records in memory only while someone is signed in.
 * `load` reads it from the device at each sign-in; it is given `isCurrent`,
 * which turns false once that sign-in is over, so a slow read never fills the
 * list for the wrong person. `clear` empties the list at sign-out, and
 * `flush`, when given, is the last chance to upload before that.
 */
export function useStaffData(
  load: (isCurrent: () => boolean) => void,
  clear: () => void,
  flush?: StaffStore["flush"],
) {
  const { user } = useAuth();
  const staffId = user?.id;

  const latest = useRef({ load, clear, flush });
  latest.current = { load, clear, flush };
  /** Who the list was last loaded for; emptied the moment sign-out begins. */
  const session = useRef<string | undefined>(undefined);

  useEffect(
    () =>
      registerStaffStore({
        flush: async () => latest.current.flush?.(),
        clear: () => {
          session.current = undefined;
          latest.current.clear();
        },
      }),
    [],
  );

  useEffect(() => {
    if (!staffId) return;
    session.current = staffId;
    latest.current.load(() => session.current === staffId);
  }, [staffId]);
}
