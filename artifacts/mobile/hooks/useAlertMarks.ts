import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useState } from "react";

import { registerStaffStore } from "@/services/staffData";

const DISMISSED_KEY = "@frsc_dismissed_alerts";
const READ_KEY = "@frsc_read_alerts";

interface Marks {
  dismissed: string[];
  read: string[];
}

/**
 * Which FRSC alerts were read or dismissed on this device. Shared by the
 * Alerts tab and its badge, so the badge changes as soon as the list does.
 * Emptied at sign-out with the other staff data.
 */
let marks: Marks = { dismissed: [], read: [] };
let loaded: Promise<void> | null = null;
const listeners = new Set<(next: Marks) => void>();

function set(next: Marks) {
  marks = next;
  listeners.forEach((listener) => listener(next));
}

function load() {
  loaded ??= AsyncStorage.multiGet([DISMISSED_KEY, READ_KEY])
    .then(([[, d], [, r]]) => set({ dismissed: d ? JSON.parse(d) : [], read: r ? JSON.parse(r) : [] }))
    .catch(() => undefined);
  return loaded;
}

registerStaffStore({
  clear: () => {
    loaded = null;
    set({ dismissed: [], read: [] });
  },
});

function add(key: "dismissed" | "read", ids: string[]) {
  const list = [...new Set([...marks[key], ...ids])];
  set({ ...marks, [key]: list });
  void AsyncStorage.setItem(key === "dismissed" ? DISMISSED_KEY : READ_KEY, JSON.stringify(list));
}

export const dismissAlerts = (ids: string[]) => add("dismissed", ids);
export const markAlertsRead = (ids: string[]) => add("read", ids);

export function useAlertMarks(): Marks {
  const [current, setCurrent] = useState(marks);
  useEffect(() => {
    listeners.add(setCurrent);
    void load().then(() => setCurrent(marks));
    return () => {
      listeners.delete(setCurrent);
    };
  }, []);
  return current;
}
