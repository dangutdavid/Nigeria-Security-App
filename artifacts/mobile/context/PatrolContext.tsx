import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { useStaffData } from "@/hooks/useStaffData";
import { shouldUseApi } from "@/services/apiConfig";
import { endDutyOnApi, startDutyOnApi } from "@/services/dutyRepository";
import { patrolLogUnsent } from "@/services/staffData";

export type PatrolStatus = "off_duty" | "on_duty" | "on_break";

export interface PatrolEncounter {
  id: string;
  timestamp: string;
  type: "vehicle_check" | "incident" | "note" | "checkpoint";
  description: string;
  plate?: string;
  location?: string;
}

export interface PatrolSession {
  id: string;
  officerId: string;
  officerName: string;
  officerBadge: string;
  startTime: string;
  endTime?: string;
  status: PatrolStatus;
  route: string;
  encounters: PatrolEncounter[];
  totalKm?: number;
  notes: string;
  /** Backend duty-session id when the start was mirrored to the API. */
  serverSessionId?: string;
  /** For an ended patrol: whether the server has its end and log (see patrolLogUnsent). */
  logSent?: boolean;
}

interface PatrolContextType {
  activeSession: PatrolSession | null;
  sessions: PatrolSession[];
  startDuty: (officerId: string, officerName: string, officerBadge: string, route: string) => Promise<void>;
  endDuty: (notes: string, totalKm?: number) => Promise<void>;
  setBreak: (onBreak: boolean) => Promise<void>;
  addEncounter: (encounter: Omit<PatrolEncounter, "id" | "timestamp">) => Promise<void>;
  isOnDuty: boolean;
}

const PatrolContext = createContext<PatrolContextType>({
  activeSession: null,
  sessions: [],
  startDuty: async () => {},
  endDuty: async () => {},
  setBreak: async () => {},
  addEncounter: async () => {},
  isOnDuty: false,
});

const PATROL_STORAGE_KEY = "@frsc_patrol_sessions";
const ACTIVE_PATROL_KEY = "@frsc_active_patrol";
const RETRY_INTERVAL_MS = 60000;

export function PatrolProvider({ children }: { children: React.ReactNode }) {
  const [sessions, setSessions] = useState<PatrolSession[]>([]);
  const [activeSession, setActiveSession] = useState<PatrolSession | null>(null);
  // The latest values, ahead of the next render, for work that runs in the background.
  const sessionsRef = useRef(sessions);
  const activeRef = useRef(activeSession);
  /** True while someone is signed in; nothing is written once sign-out begins. */
  const signedIn = useRef(false);
  const sending = useRef<Promise<void> | null>(null);
  const { apiSessionEstablished } = useAuth();

  // Held only while someone is signed in: read at sign-in, emptied at sign-out.
  useStaffData(
    load,
    () => {
      signedIn.current = false;
      sessionsRef.current = [];
      activeRef.current = null;
      setSessions([]);
      setActiveSession(null);
    },
    () => sendWaiting(),
  );

  async function load(isCurrent: () => boolean) {
    try {
      const [storedSessions, storedActive] = await Promise.all([
        AsyncStorage.getItem(PATROL_STORAGE_KEY),
        AsyncStorage.getItem(ACTIVE_PATROL_KEY),
      ]);
      if (!isCurrent()) return;
      signedIn.current = true;
      sessionsRef.current = storedSessions ? JSON.parse(storedSessions) : [];
      activeRef.current = storedActive ? JSON.parse(storedActive) : null;
      setSessions(sessionsRef.current);
      setActiveSession(activeRef.current);
      void sendWaiting();
    } catch {
      // ignore
    }
  }

  // Whatever the server has not had yet is tried again while the session lasts.
  useEffect(() => {
    if (!apiSessionEstablished) return;
    void sendWaiting();
    const timer = setInterval(() => void sendWaiting(), RETRY_INTERVAL_MS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiSessionEstablished]);

  async function persistSessions(next: PatrolSession[]) {
    if (!signedIn.current) return;
    sessionsRef.current = next;
    setSessions(next);
    await AsyncStorage.setItem(PATROL_STORAGE_KEY, JSON.stringify(next));
  }

  async function persistActive(session: PatrolSession | null) {
    if (!signedIn.current) return;
    activeRef.current = session;
    setActiveSession(session);
    if (session) {
      await AsyncStorage.setItem(ACTIVE_PATROL_KEY, JSON.stringify(session));
    } else {
      await AsyncStorage.removeItem(ACTIVE_PATROL_KEY);
    }
  }

  function updateSession(id: string, patch: Partial<PatrolSession>) {
    return persistSessions(sessionsRef.current.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }

  /**
   * Send the server what it has not had: the end and log of each ended
   * patrol (opening its duty session first if its start never arrived), and
   * the start of the patrol in progress. One pass runs at a time.
   */
  function sendWaiting(): Promise<void> {
    if (!shouldUseApi()) return Promise.resolve();
    sending.current ??= sendEach().finally(() => {
      sending.current = null;
    });
    return sending.current;
  }

  async function sendEach() {
    for (const ended of sessionsRef.current.filter(patrolLogUnsent)) {
      let serverId = ended.serverSessionId;
      if (!serverId) {
        const started = await startDutyOnApi(ended.route);
        if (!started) return; // Not reachable now: try again later.
        // The open session the server holds is the patrol in progress: not this one's to end.
        if (started === "refused" || started === activeRef.current?.serverSessionId) continue;
        serverId = started;
        await updateSession(ended.id, { serverSessionId: serverId });
      }
      const result = await endDutyOnApi(serverId, [
        ...ended.encounters.map((e) => ({ ...e })),
        { note: ended.notes, totalKm: ended.totalKm ?? null, endedAt: ended.endTime },
      ]);
      if (!result) return;
      if (result === "refused") console.warn(`[patrol] the server refused the log of patrol ${ended.id}; it stays in this device's history`);
      await updateSession(ended.id, { logSent: true });
    }
    const active = activeRef.current;
    if (active && !active.serverSessionId) {
      const started = await startDutyOnApi(active.route);
      if (started && started !== "refused" && activeRef.current?.id === active.id) {
        await persistActive({ ...activeRef.current, serverSessionId: started });
      }
    }
  }

  async function startDuty(
    officerId: string,
    officerName: string,
    officerBadge: string,
    route: string
  ) {
    // A second tap while the first start is being saved starts nothing more.
    if (activeRef.current) return;
    const session: PatrolSession = {
      id: `P${Date.now()}`,
      officerId,
      officerName,
      officerBadge,
      startTime: new Date().toISOString(),
      status: "on_duty",
      route,
      encounters: [],
      notes: "",
    };
    // Saved on the device first; the server hears of it as soon as it can be reached.
    await persistActive(session);
    void sendWaiting();
  }

  async function endDuty(notes: string, totalKm?: number) {
    const current = activeRef.current;
    if (!current) return;
    const ended: PatrolSession = {
      ...current,
      endTime: new Date().toISOString(),
      status: "off_duty",
      notes,
      totalKm,
      logSent: false,
    };
    await persistSessions([ended, ...sessionsRef.current]);
    await persistActive(null);
    void sendWaiting();
  }

  async function setBreak(onBreak: boolean) {
    const current = activeRef.current;
    if (!current) return;
    const updated: PatrolSession = {
      ...current,
      status: onBreak ? "on_break" : "on_duty",
    };
    await persistActive(updated);
  }

  async function addEncounter(
    encounter: Omit<PatrolEncounter, "id" | "timestamp">
  ) {
    const current = activeRef.current;
    if (!current) return;
    const newEncounter: PatrolEncounter = {
      ...encounter,
      id: Date.now().toString(),
      timestamp: new Date().toISOString(),
    };
    const updated: PatrolSession = {
      ...current,
      encounters: [...current.encounters, newEncounter],
    };
    await persistActive(updated);
  }

  return (
    <PatrolContext.Provider
      value={{
        activeSession,
        sessions,
        startDuty,
        endDuty,
        setBreak,
        addEncounter,
        isOnDuty: activeSession?.status === "on_duty" || activeSession?.status === "on_break",
      }}
    >
      {children}
    </PatrolContext.Provider>
  );
}

export function usePatrol() {
  return useContext(PatrolContext);
}
