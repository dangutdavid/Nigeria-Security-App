import AsyncStorage from "@react-native-async-storage/async-storage";
import { demoAccountsEnabled } from "@/services/apiConfig";
import * as Network from "expo-network";
import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { useAgencyRecordSync } from "@/hooks/useAgencyRecordSync";
import { useStaffData } from "@/hooks/useStaffData";
import { uploadRecordFile } from "@/services/agencyRecordRepository";
import { useAuth } from "@/context/AuthContext";
import { submitCitizenReport } from "@/services/reportRepository";
import { randomId } from "@/utils/randomId";
import type { CitizenEmergencyLevel, CitizenIncidentType } from "@/services/citizenIncidentApi";

export type IncidentType = "crash" | "breakdown" | "hazard" | "flooding";
export type SeverityLevel = "fatal" | "serious" | "minor" | "property_only";

/** Mapping into the backend citizen-report vocabulary for offline sync. */
const INCIDENT_TYPE_TO_REPORT_TYPE: Record<IncidentType, CitizenIncidentType> = {
  crash: "road_crash",
  breakdown: "vehicle_breakdown",
  hazard: "road_hazard",
  flooding: "road_hazard",
};

const SEVERITY_TO_EMERGENCY: Record<SeverityLevel, CitizenEmergencyLevel> = {
  fatal: "critical",
  serious: "high",
  minor: "medium",
  property_only: "low",
};
export type IncidentStatus =
  | "draft"
  | "submitted"
  | "assigned"
  | "under_review"
  | "closed";

export type ProbableCauseCategory =
  | "driver"
  | "vehicle"
  | "environment"
  | "temporal"
  | "road"
  | "other";

export interface ProbableCause {
  category: ProbableCauseCategory;
  code: string;
  label: string;
}

export const PROBABLE_CAUSE_GROUP_LABELS: Record<ProbableCauseCategory, string> = {
  driver: "Driver factors",
  vehicle: "Vehicle factors",
  environment: "Environmental factors",
  temporal: "Temporal factors",
  road: "Road factors",
  other: "Other",
};

export const PROBABLE_CAUSE_LIBRARY: Record<IncidentType, ProbableCause[]> = {
  crash: [
    { category: "driver", code: "DUI", label: "Alcohol / drug use" },
    { category: "driver", code: "LOC", label: "Loss of control" },
    { category: "driver", code: "SLV", label: "Signal light violation" },
    { category: "driver", code: "FTQ", label: "Fatigue driving" },
    { category: "driver", code: "DD", label: "Driver distraction" },
    { category: "driver", code: "SOS", label: "Sleeping on steering" },
    { category: "driver", code: "SPV", label: "Speed violation" },
    { category: "driver", code: "DGD", label: "Dangerous overtaking" },
    { category: "driver", code: "WOV", label: "Wrongful overtaking" },
    { category: "driver", code: "UPD", label: "Phone use while driving" },
    { category: "driver", code: "RTV", label: "Route violation" },
    { category: "driver", code: "CSV", label: "Caution sign violation" },
    { category: "driver", code: "UDR", label: "Underage driving / riding" },
    { category: "vehicle", code: "TBT", label: "Tyre burst" },
    { category: "vehicle", code: "BFL", label: "Brake failure" },
    { category: "vehicle", code: "OVL", label: "Overloading" },
    { category: "vehicle", code: "MDV", label: "Mechanically deficient vehicle" },
    { category: "vehicle", code: "EWT", label: "Worn expired tyre" },
    { category: "environment", code: "BRD", label: "Bad road" },
    { category: "environment", code: "PWR", label: "Poor weather" },
    { category: "environment", code: "ROB", label: "Road obstruction" },
    { category: "temporal", code: "Season", label: "Seasonal factor" },
    { category: "temporal", code: "BusiesMonth", label: "Busiest month / travel period" },
    { category: "temporal", code: "Weekday", label: "Weekday factor" },
    { category: "temporal", code: "Peak", label: "Peak hour" },
    { category: "temporal", code: "Night", label: "Night time factor" },
  ],
  breakdown: [
    { category: "vehicle", code: "BFL", label: "Brake failure" },
    { category: "vehicle", code: "MDV", label: "Mechanically deficient vehicle" },
    { category: "vehicle", code: "EWT", label: "Worn expired tyre" },
    { category: "vehicle", code: "OVL", label: "Overloading" },
    { category: "environment", code: "ROB", label: "Road obstruction" },
  ],
  hazard: [
    { category: "environment", code: "BRD", label: "Bad road" },
    { category: "environment", code: "PWR", label: "Poor weather" },
    { category: "environment", code: "ROB", label: "Road obstruction" },
  ],
  flooding: [
    { category: "environment", code: "PWR", label: "Poor weather" },
    { category: "environment", code: "ROB", label: "Road obstruction" },
  ],
};

export interface Vehicle {
  id: string;
  plate: string;
  make: string;
  model: string;
  colour: string;
  type: "car" | "truck" | "bus" | "motorcycle" | "other";
}

export interface EvidenceItem {
  id: string;
  /** Where the photo is on the device that attached it, or a pasted web link. */
  uri: string;
  label?: string;
  /** Set once the photo is uploaded: the server's name for it, viewable by the agency. */
  remote?: string;
}

export interface Victim {
  id: string;
  name: string;
  age: string;
  gender: "male" | "female" | "unknown";
  condition: "fatal" | "critical" | "injured" | "unhurt";
  hospital?: string;
}

export interface TimelineEntry {
  id: string;
  action: string;
  by: string;
  timestamp: string;
}

export interface Incident {
  id: string;
  type: IncidentType;
  severity: SeverityLevel;
  status: IncidentStatus;
  title: string;
  location: string;
  lga: string;
  state: string;
  latitude: number;
  longitude: number;
  dateTime: string;
  description: string;
  probableCauses: ProbableCause[];
  vehicles: Vehicle[];
  victims: Victim[];
  evidence: EvidenceItem[];
  reportedBy: string;
  reportedByName: string;
  assignedTo?: string;
  assignedToName?: string;
  timeline: TimelineEntry[];
  pendingSync: boolean;
  /** Random key this incident is submitted under; see syncPending. */
  syncKey?: string;
}

export interface DraftReport {
  type?: IncidentType;
  severity?: SeverityLevel;
  location?: string;
  lga?: string;
  state?: string;
  latitude?: number;
  longitude?: number;
  description?: string;
  probableCauses: ProbableCause[];
  vehicles: Vehicle[];
  victims: Victim[];
  notes?: string;
}

interface IncidentContextType {
  incidents: Incident[];
  pendingCount: number;
  isOffline: boolean;
  addIncident: (incident: Incident) => Promise<void>;
  updateIncident: (id: string, updates: Partial<Incident>) => Promise<void>;
  deleteIncident: (id: string) => Promise<void>;
  getIncident: (id: string) => Incident | undefined;
  syncPending: () => Promise<void>;
  draft: DraftReport;
  updateDraft: (updates: Partial<DraftReport>) => void;
  clearDraft: () => void;
}

const IncidentContext = createContext<IncidentContextType>({
  incidents: [],
  pendingCount: 0,
  isOffline: false,
  addIncident: async () => {},
  updateIncident: async () => {},
  deleteIncident: async () => {},
  getIncident: () => undefined,
  syncPending: async () => {},
  draft: { probableCauses: [], vehicles: [], victims: [] },
  updateDraft: () => {},
  clearDraft: () => {},
});

const STORAGE_KEY = "@frsc_incidents_v2";
const STORAGE_RESET_KEY = "@frsc_incidents_v2_reset";

const SAMPLE_INCIDENTS: Incident[] = [
  {
    id: "INC-2024-001",
    type: "crash",
    severity: "fatal",
    status: "closed",
    title: "Multi-vehicle collision — A1 Highway",
    location: "Km 47, Abuja–Keffi Expressway",
    lga: "Keffi",
    state: "Nasarawa",
    latitude: 8.848,
    longitude: 7.873,
    dateTime: new Date(Date.now() - 86400000 * 3).toISOString(),
    description: "Head-on collision between articulated truck and passenger bus. Road wet from overnight rain.",
    probableCauses: [
      { category: "road", code: "RTV", label: "Route violation" },
      { category: "environment", code: "BRD", label: "Bad road" },
    ],
    vehicles: [
      { id: "v1", plate: "ABC-123-FG", make: "MAN", model: "Articulated Truck", colour: "Red", type: "truck" },
      { id: "v2", plate: "KJA-456-EK", make: "Toyota", model: "Hiace Bus", colour: "White", type: "bus" },
    ],
    victims: [
      { id: "vt1", name: "Unknown", age: "~40", gender: "male", condition: "fatal", hospital: "Keffi General Hospital" },
      { id: "vt2", name: "Unknown", age: "~25", gender: "female", condition: "critical", hospital: "Keffi General Hospital" },
      { id: "vt3", name: "Unknown", age: "~35", gender: "male", condition: "injured", hospital: "Keffi General Hospital" },
    ],
    evidence: [],
    reportedBy: "u1",
    reportedByName: "Okafor Emmanuel",
    assignedTo: "u2",
    assignedToName: "Adaeze Nwosu",
    timeline: [
      { id: "t1", action: "Incident reported", by: "Okafor Emmanuel", timestamp: new Date(Date.now() - 86400000 * 3).toISOString() },
      { id: "t2", action: "Assigned to Supervisor Nwosu", by: "System", timestamp: new Date(Date.now() - 86400000 * 3 + 1800000).toISOString() },
    ],
    pendingSync: false,
  },
  {
    id: "INC-2024-002",
    type: "breakdown",
    severity: "serious",
    status: "submitted",
    title: "Bus breakdown — Airport Road",
    location: "Murtala Muhammed Airport Road",
    lga: "Ikeja",
    state: "Lagos",
    latitude: 6.577,
    longitude: 3.321,
    dateTime: new Date(Date.now() - 86400000 * 1).toISOString(),
    description: "Commercial bus stalled during rush hour, causing heavy traffic buildup.",
    probableCauses: [{ category: "vehicle", code: "BFL", label: "Brake failure" }],
    vehicles: [{ id: "v3", plate: "LAG-201-BR", make: "Mercedes", model: "Sprinter", colour: "Blue", type: "bus" }],
    victims: [],
    evidence: [],
    reportedBy: "u1",
    reportedByName: "Okafor Emmanuel",
    timeline: [{ id: "t3", action: "Incident reported", by: "Okafor Emmanuel", timestamp: new Date(Date.now() - 86400000 * 1).toISOString() }],
    pendingSync: false,
  },
  {
    id: "INC-2024-003",
    type: "hazard",
    severity: "minor",
    status: "assigned",
    title: "Fallen cargo on carriageway",
    location: "Otedola Bridge",
    lga: "Mushin",
    state: "Lagos",
    latitude: 6.607,
    longitude: 3.354,
    dateTime: new Date(Date.now() - 86400000 * 2).toISOString(),
    description: "Loose cargo scattered on the road shoulder; scene secured and warning cones placed.",
    probableCauses: [{ category: "environment", code: "ROB", label: "Road obstruction" }],
    vehicles: [],
    victims: [],
    evidence: [],
    reportedBy: "u1",
    reportedByName: "Okafor Emmanuel",
    assignedTo: "u1",
    assignedToName: "Okafor Emmanuel",
    timeline: [
      { id: "t4a", action: "Incident reported", by: "Okafor Emmanuel", timestamp: new Date(Date.now() - 86400000 * 2).toISOString() },
      { id: "t4", action: "Assigned to Field Officer Okafor", by: "Adaeze Nwosu", timestamp: new Date(Date.now() - 86400000 * 2 + 1200000).toISOString() },
    ],
    pendingSync: false,
  },
  {
    id: "INC-2024-004",
    type: "flooding",
    severity: "serious",
    status: "assigned",
    title: "Flash flood on expressway",
    location: "Abuja–Kaduna Highway",
    lga: "Bwari",
    state: "FCT",
    latitude: 9.185,
    longitude: 7.145,
    dateTime: new Date(Date.now() - 86400000 * 4).toISOString(),
    description: "Water pooling on carriageway after heavy rain; drainage blocked at roadside culvert.",
    probableCauses: [{ category: "environment", code: "PWR", label: "Poor weather" }],
    vehicles: [],
    victims: [],
    evidence: [],
    reportedBy: "u4",
    reportedByName: "Amina Musa",
    assignedTo: "u1",
    assignedToName: "Okafor Emmanuel",
    timeline: [
      { id: "t5a", action: "Incident reported", by: "Amina Musa", timestamp: new Date(Date.now() - 86400000 * 4).toISOString() },
      { id: "t5", action: "Assigned to Field Officer Okafor", by: "Adaeze Nwosu", timestamp: new Date(Date.now() - 86400000 * 4 + 2400000).toISOString() },
    ],
    pendingSync: false,
  },
  {
    id: "INC-2024-005",
    type: "crash",
    severity: "fatal",
    status: "submitted",
    title: "Truck rollover — Enugu Port Road",
    location: "Enugu Port Road",
    lga: "Enugu East",
    state: "Enugu",
    latitude: 6.448,
    longitude: 7.502,
    dateTime: new Date(Date.now() - 86400000 * 5).toISOString(),
    description: "Overloaded truck lost balance on bend and overturned onto median.",
    probableCauses: [{ category: "vehicle", code: "OVL", label: "Overloading" }],
    vehicles: [{ id: "v4", plate: "ENU-778-TR", make: "Volvo", model: "Trailer", colour: "White", type: "truck" }],
    victims: [{ id: "vt4", name: "Unknown", age: "~46", gender: "male", condition: "fatal" }],
    evidence: [],
    reportedBy: "u2",
    reportedByName: "Adaeze Nwosu",
    timeline: [{ id: "t6", action: "Incident reported", by: "Adaeze Nwosu", timestamp: new Date(Date.now() - 86400000 * 5).toISOString() }],
    pendingSync: false,
  },
  {
    id: "INC-TODAY-001",
    type: "crash",
    severity: "fatal",
    status: "submitted",
    title: "Head-on collision — Kaduna–Zaria Road",
    location: "Km 23, Kaduna–Zaria Expressway",
    lga: "Kaduna North",
    state: "Kaduna",
    latitude: 10.562,
    longitude: 7.438,
    dateTime: new Date(new Date().setHours(7, 30, 0, 0)).toISOString(),
    description: "Two passenger vehicles collided head-on. Scene not yet cleared.",
    probableCauses: [
      { category: "driver", code: "SPD", label: "Speed violation" },
      { category: "environment", code: "BRD", label: "Bad road" },
    ],
    vehicles: [
      { id: "v5", plate: "KD-445-AX", make: "Toyota", model: "Corolla", colour: "Silver", type: "car" },
      { id: "v6", plate: "KD-812-GH", make: "Honda", model: "Accord", colour: "Black", type: "car" },
    ],
    victims: [
      { id: "vt5", name: "Musa Umar", age: "38", gender: "male", condition: "fatal" },
      { id: "vt6", name: "Fatima Yusuf", age: "29", gender: "female", condition: "critical", hospital: "Barau Dikko Teaching Hospital" },
    ],
    evidence: [],
    reportedBy: "u1",
    reportedByName: "Okafor Emmanuel",
    timeline: [
      { id: "td1", action: "Incident reported", by: "Okafor Emmanuel", timestamp: new Date(new Date().setHours(7, 30, 0, 0)).toISOString() },
    ],
    pendingSync: false,
  },
  {
    id: "INC-TODAY-002",
    type: "hazard",
    severity: "minor",
    status: "submitted",
    title: "Debris obstruction — Ring Road",
    location: "Ring Road, near GTB roundabout",
    lga: "Jos North",
    state: "Plateau",
    latitude: 9.917,
    longitude: 8.896,
    dateTime: new Date(new Date().setHours(10, 15, 0, 0)).toISOString(),
    description: "Construction debris scattered across two lanes. Traffic slowing down.",
    probableCauses: [{ category: "environment", code: "ROB", label: "Road obstruction" }],
    vehicles: [],
    victims: [],
    evidence: [],
    reportedBy: "u1",
    reportedByName: "Okafor Emmanuel",
    timeline: [
      { id: "td2", action: "Incident reported", by: "Okafor Emmanuel", timestamp: new Date(new Date().setHours(10, 15, 0, 0)).toISOString() },
    ],
    pendingSync: false,
  },
  {
    id: "INC-TODAY-003",
    type: "breakdown",
    severity: "property_only",
    status: "assigned",
    title: "Truck breakdown — Apapa access road",
    location: "Apapa-Oshodi Expressway",
    lga: "Ajeromi-Ifelodun",
    state: "Lagos",
    latitude: 6.456,
    longitude: 3.359,
    dateTime: new Date(new Date().setHours(12, 5, 0, 0)).toISOString(),
    description: "Container truck stalled near port gate, narrowing traffic to one lane.",
    probableCauses: [{ category: "vehicle", code: "MDV", label: "Mechanically deficient vehicle" }],
    vehicles: [{ id: "v7", plate: "APP-441-TR", make: "DAF", model: "XF", colour: "Blue", type: "truck" }],
    victims: [],
    evidence: [],
    reportedBy: "u1",
    reportedByName: "Okafor Emmanuel",
    assignedTo: "u1",
    assignedToName: "Okafor Emmanuel",
    timeline: [
      { id: "td3", action: "Incident reported", by: "Okafor Emmanuel", timestamp: new Date(new Date().setHours(12, 5, 0, 0)).toISOString() },
      { id: "td3a", action: "Assigned to Field Officer Okafor", by: "Adaeze Nwosu", timestamp: new Date(new Date().setHours(12, 20, 0, 0)).toISOString() },
    ],
    pendingSync: false,
  },
  {
    id: "INC-2024-006",
    type: "crash",
    severity: "serious",
    status: "under_review",
    title: "Motorcycle crash — Ring Road",
    location: "Ring Road, Benin City",
    lga: "Oredo",
    state: "Edo",
    latitude: 6.335,
    longitude: 5.6037,
    dateTime: new Date(Date.now() - 86400000 * 6).toISOString(),
    description: "Motorcycle collided with taxi during lane change. One rider taken to hospital.",
    probableCauses: [{ category: "driver", code: "WOV", label: "Wrongful overtaking" }],
    vehicles: [
      { id: "v8", plate: "EDO-221-MC", make: "Bajaj", model: "Boxer", colour: "Red", type: "motorcycle" },
      { id: "v9", plate: "BDG-782-AX", make: "Toyota", model: "Corolla", colour: "Grey", type: "car" },
    ],
    victims: [{ id: "vt7", name: "Ifeanyi N.", age: "31", gender: "male", condition: "injured", hospital: "UBTH" }],
    evidence: [],
    reportedBy: "u2",
    reportedByName: "Adaeze Nwosu",
    assignedTo: "u2",
    assignedToName: "Adaeze Nwosu",
    timeline: [
      { id: "t7", action: "Incident reported", by: "Adaeze Nwosu", timestamp: new Date(Date.now() - 86400000 * 6).toISOString() },
      { id: "t8", action: "Moved to under review", by: "Adaeze Nwosu", timestamp: new Date(Date.now() - 86400000 * 5.8).toISOString() },
    ],
    pendingSync: false,
  },
  {
    id: "INC-2024-007",
    type: "hazard",
    severity: "minor",
    status: "closed",
    title: "Oil spill cleared — Aba Road",
    location: "Aba Road by Waterlines",
    lga: "Port Harcourt",
    state: "Rivers",
    latitude: 4.8156,
    longitude: 7.0498,
    dateTime: new Date(Date.now() - 86400000 * 9).toISOString(),
    description: "Oil spill from delivery truck cleaned and road reopened.",
    probableCauses: [{ category: "vehicle", code: "MDV", label: "Mechanically deficient vehicle" }],
    vehicles: [{ id: "v10", plate: "RIV-094-OY", make: "Isuzu", model: "NPR", colour: "White", type: "truck" }],
    victims: [],
    evidence: [],
    reportedBy: "u4",
    reportedByName: "Amina Musa",
    timeline: [
      { id: "t9", action: "Incident reported", by: "Amina Musa", timestamp: new Date(Date.now() - 86400000 * 9).toISOString() },
      { id: "t10", action: "Case closed", by: "Adaeze Nwosu", timestamp: new Date(Date.now() - 86400000 * 8).toISOString() },
    ],
    pendingSync: false,
  },
];

/** Sample data for demos and development only: a release build starts empty. */
const SEED_INCIDENTS: Incident[] = demoAccountsEnabled() ? SAMPLE_INCIDENTS : [];

/** Ids of the bundled sample incidents, used to badge them as demo data. */
const SEED_INCIDENT_IDS: ReadonlySet<string> = new Set(SEED_INCIDENTS.map((i) => i.id));

export function isDemoIncident(incident: Pick<Incident, "id">): boolean {
  return SEED_INCIDENT_IDS.has(incident.id);
}

const DEFAULT_DRAFT: DraftReport = { probableCauses: [], vehicles: [], victims: [] };

export function getProbableCauseLibrary(type: IncidentType) {
  return PROBABLE_CAUSE_LIBRARY[type] ?? [];
}

export function groupProbableCauses(type: IncidentType | null) {
  const library = type ? getProbableCauseLibrary(type) : [];
  return Object.entries(
    library.reduce((acc, item) => {
      if (!acc[item.category]) acc[item.category] = [];
      acc[item.category].push(item);
      return acc;
    }, {} as Record<ProbableCauseCategory, ProbableCause[]>)
  ) as Array<[ProbableCauseCategory, ProbableCause[]]>;
}

export function IncidentProvider({ children }: { children: React.ReactNode }) {
  // Empty until an officer signs in, and again after sign-out (useStaffData below).
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [isOffline, setIsOffline] = useState(false);
  const [draft, setDraft] = useState<DraftReport>(DEFAULT_DRAFT);
  const syncTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    void Network.getNetworkStateAsync().then((state) => setIsOffline(!state.isConnected));
    syncTimer.current = setInterval(async () => {
      const state = await Network.getNetworkStateAsync();
      setIsOffline(!state.isConnected);
    }, 15000);
    return () => {
      if (syncTimer.current) clearInterval(syncTimer.current);
    };
  }, []);

  async function load(isCurrent: () => boolean) {
    try {
      const stored = await AsyncStorage.getItem(STORAGE_KEY);
      if (!isCurrent()) return;
      const parsed = stored ? (JSON.parse(stored) as Incident[]) : [];
      if (Array.isArray(parsed) && parsed.length > 0) {
        const storedIds = new Set(parsed.map((i) => i.id));
        const newSeedIncs = SEED_INCIDENTS.filter((i) => !storedIds.has(i.id));
        if (newSeedIncs.length > 0) {
          const merged = [...newSeedIncs, ...parsed];
          setIncidents(merged);
          await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
        } else {
          setIncidents(parsed);
        }
      } else {
        setIncidents(SEED_INCIDENTS);
      }
    } catch {
      setIncidents(SEED_INCIDENTS);
    } finally {
      setPendingCount(0);
    }
  }

  function clear() {
    // The ref as well: a photo upload that finishes after sign-out looks its
    // incident up there, and must find nothing to write back.
    incidentsRef.current = [];
    setIncidents([]);
    setPendingCount(0);
    setDraft(DEFAULT_DRAFT);
  }

  // Sign-out first gives incidents queued without network one more try.
  const syncPendingRef = useRef(syncPending);
  syncPendingRef.current = syncPending;
  useStaffData(load, clear, async () => {
    if (incidentsRef.current.some((incident) => incident.pendingSync)) await syncPendingRef.current();
  });

  const { saved, removed } = useAgencyRecordSync<Incident>("incident", "frsc", incidents, (merge) =>
    setIncidents((current) => {
      // pendingSync is this device's own upload queue flag; keep ours, not a colleague's.
      const queued = new Set(current.filter((i) => i.pendingSync).map((i) => i.id));
      const next = merge(current).map((i) =>
        i.pendingSync === queued.has(i.id) ? i : { ...i, pendingSync: queued.has(i.id) },
      );
      void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      return next;
    }),
  );

  // Upload photos attached on this device so colleagues can see them. Each
  // photo is tried once per change to the list; the 30-second sync refreshes
  // the list, so a failed upload is retried on the next cycle.
  const { user, apiSessionEstablished } = useAuth();
  const canUpload = apiSessionEstablished && user?.agency === "frsc";
  const uploading = useRef(new Set<string>());
  const unreadable = useRef(new Set<string>());
  const incidentsRef = useRef(incidents);
  incidentsRef.current = incidents;
  useEffect(() => {
    if (!canUpload) return;
    for (const incident of incidents) {
      for (const item of incident.evidence ?? []) {
        const key = `${incident.id}/${item.id}`;
        const local = item.uri && !/^https?:/i.test(item.uri);
        if (item.remote || !local || uploading.current.has(key) || unreadable.current.has(key)) continue;
        uploading.current.add(key);
        void uploadRecordFile("incident", incident.id, item.id, item.uri).then((result) => {
          uploading.current.delete(key);
          if (result === "unreadable") unreadable.current.add(key);
          if (typeof result === "string") return;
          const withRemote = (target: Incident): Incident => ({
            ...target,
            evidence: target.evidence.map((e) =>
              // Keep a device file path for offline viewing; drop inline image data.
              e.id === item.id ? { ...e, remote: result.remote, uri: e.uri.startsWith("file:") ? e.uri : "" } : e,
            ),
          });
          const latest = incidentsRef.current.find((i) => i.id === incident.id);
          if (!latest) return;
          setIncidents((current) => {
            const next = current.map((i) => (i.id === incident.id ? withRemote(i) : i));
            void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
            return next;
          });
          saved(withRemote(latest));
        });
      }
    }
  }, [incidents, canUpload, saved]);

  async function persist(next: Incident[]) {
    setIncidents(next);
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    await AsyncStorage.removeItem(STORAGE_RESET_KEY);
    setPendingCount(next.filter((i) => i.pendingSync).length);
  }

  async function addIncident(incident: Incident) {
    const added = { ...incident, syncKey: randomId("frsc-incident"), pendingSync: isOffline || incident.pendingSync, probableCauses: incident.probableCauses ?? [] };
    await persist([added, ...incidents]);
    saved(added);
  }

  async function updateIncident(id: string, updates: Partial<Incident>) {
    const next = incidents.map((incident) => (incident.id === id ? { ...incident, ...updates } : incident));
    await persist(next);
    const updated = next.find((incident) => incident.id === id);
    if (updated) saved(updated);
  }

  async function deleteIncident(id: string) {
    const next = incidents.filter((incident) => incident.id !== id);
    await persist(next);
    removed(id);
  }

  function getIncident(id: string) {
    return incidents.find((incident) => incident.id === id);
  }

  /**
   * Push queued (pendingSync) incidents to the backend through the citizen
   * report pipeline, routed to FRSC. Each incident is retried once; only
   * successfully submitted incidents lose their pendingSync flag, so failures
   * stay queued for the next sync. Conflict handling is last-write-wins: the
   * device's current copy is what gets submitted.
   */
  async function syncPending() {
    const pending = incidents.filter((incident) => incident.pendingSync);
    if (pending.length === 0) {
      setIsOffline(false);
      return;
    }

    const syncedIds = new Set<string>();
    for (const incident of pending) {
      for (let attempt = 0; attempt < 2 && !syncedIds.has(incident.id); attempt += 1) {
        try {
          await submitCitizenReport({
            // One key per incident, so a retry after a lost response can
            // never create a duplicate. It also proves ownership of the
            // report later, so it is random; incidents saved before the key
            // existed fall back to their id.
            clientId: incident.syncKey ?? `frsc-incident-${incident.id}`,
            incidentType: INCIDENT_TYPE_TO_REPORT_TYPE[incident.type] ?? "road_crash",
            description: `${incident.title}. ${incident.description}`.trim(),
            location: incident.location,
            latitude: incident.latitude,
            longitude: incident.longitude,
            address: incident.location,
            state: incident.state,
            lga: incident.lga,
            locationSource: "gps",
            emergencyLevel: SEVERITY_TO_EMERGENCY[incident.severity] ?? "medium",
            suggestedAgency: "frsc",
          });
          syncedIds.add(incident.id);
        } catch {
          // Leave pendingSync set; the incident stays queued.
        }
      }
    }

    const next = incidents.map((incident) =>
      syncedIds.has(incident.id) ? { ...incident, pendingSync: false } : incident,
    );
    await persist(next);
    if (syncedIds.size === pending.length) setIsOffline(false);
  }

  function updateDraft(updates: Partial<DraftReport>) {
    setDraft((current) => ({
      ...current,
      ...updates,
      probableCauses: updates.probableCauses ?? current.probableCauses,
      vehicles: updates.vehicles ?? current.vehicles,
      victims: updates.victims ?? current.victims,
    }));
  }

  function clearDraft() {
    setDraft(DEFAULT_DRAFT);
  }

  return (
    <IncidentContext.Provider value={{ incidents, pendingCount, isOffline, addIncident, updateIncident, deleteIncident, getIncident, syncPending, draft, updateDraft, clearDraft }}>
      {children}
    </IncidentContext.Provider>
  );
}

export function useIncidents() {
  return useContext(IncidentContext);
}
