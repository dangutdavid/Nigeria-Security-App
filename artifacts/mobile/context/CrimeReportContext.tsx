import AsyncStorage from "@react-native-async-storage/async-storage";
import { demoAccountsEnabled } from "@/services/apiConfig";
import React, { createContext, useCallback, useContext, useState } from "react";
import { useAgencyRecordSync } from "@/hooks/useAgencyRecordSync";
import type { UnsentRecord } from "@/services/agencyRecordQueue";
import { useStaffData } from "@/hooks/useStaffData";

export type CrimeType =
  | "vehicle_theft"
  | "robbery"
  | "assault"
  | "drug_trafficking"
  | "fraud"
  | "kidnapping"
  | "arson"
  | "cybercrime"
  | "other";

export type CrimeSeverity = "minor" | "moderate" | "serious" | "critical";
export type CrimeStatus = "open" | "investigating" | "arrested" | "closed";

export interface CrimeEvidence {
  id: string;
  uri?: string;
  label: string;
}

export interface Suspect {
  id: string;
  name?: string;
  description: string;
  status: "at_large" | "arrested" | "released";
}

export interface CrimeReport {
  id: string;
  caseNumber: string;
  crimeType: CrimeType;
  severity: CrimeSeverity;
  status: CrimeStatus;
  title: string;
  description: string;
  location: string;
  state: string;
  lga: string;
  latitude?: number;
  longitude?: number;
  plate?: string;
  vehicleDescription?: string;
  suspects: Suspect[];
  evidence: CrimeEvidence[];
  reportedAt: string;
  reportedBy: string;
  reportedByName: string;
  assignedTo?: string;
  assignedToName?: string;
  closedAt?: string;
  notes: string;
}

const CRIME_TYPE_LABELS: Record<CrimeType, string> = {
  vehicle_theft: "Vehicle Theft",
  robbery: "Armed Robbery",
  assault: "Assault & Battery",
  drug_trafficking: "Drug Trafficking",
  fraud: "Fraud / Scam",
  kidnapping: "Kidnapping",
  arson: "Arson",
  cybercrime: "Cybercrime",
  other: "Other",
};

export { CRIME_TYPE_LABELS };

const STORAGE_KEY = "@npf_crime_reports_v1";

const now = new Date();
const daysAgo = (d: number) => new Date(now.getTime() - d * 86400000).toISOString();
const hrsAgo = (h: number) => new Date(now.getTime() - h * 3600000).toISOString();

const SAMPLE_REPORTS: CrimeReport[] = [
  {
    id: "cr-001",
    caseNumber: "NPF/ABJ/2026/001",
    crimeType: "vehicle_theft",
    severity: "serious",
    status: "investigating",
    title: "Toyota Camry stolen at gunpoint",
    description: "Armed men diverted driver and forcibly took silver Toyota Camry at Wuse 2 junction.",
    location: "Wuse 2, Abuja FCT",
    state: "FCT",
    lga: "Abuja Municipal",
    latitude: 9.0735,
    longitude: 7.4892,
    plate: "ABJ 234 KA",
    vehicleDescription: "2019 Silver Toyota Camry",
    suspects: [{ id: "s1", description: "Male, approximately 5'9\", wearing black hoodie", status: "at_large" }],
    evidence: [],
    reportedAt: hrsAgo(6),
    reportedBy: "p1",
    reportedByName: "Insp. Chukwuemeka Okonkwo",
    notes: "",
  },
  {
    id: "cr-002",
    caseNumber: "NPF/LOS/2026/047",
    crimeType: "robbery",
    severity: "critical",
    status: "arrested",
    title: "Armed robbery at Lekki filling station",
    description: "Four suspects robbed filling station staff at gunpoint, making off with approximately ₦2.4m cash.",
    location: "Lekki Phase 1, Lagos",
    state: "Lagos",
    lga: "Eti-Osa",
    latitude: 6.4451,
    longitude: 3.5012,
    suspects: [
      { id: "s2", description: "Male suspect — arrested, in custody", status: "arrested" },
      { id: "s3", description: "Three accomplices — at large", status: "at_large" },
    ],
    evidence: [],
    reportedAt: daysAgo(2),
    reportedBy: "p1",
    reportedByName: "Insp. Chukwuemeka Okonkwo",
    notes: "One suspect arrested at scene. Prosecution underway.",
  },
  {
    id: "cr-003",
    caseNumber: "NPF/KAN/2026/012",
    crimeType: "drug_trafficking",
    severity: "serious",
    status: "open",
    title: "Illicit drug cache found in vehicle",
    description: "Stop-and-search at checkpoint revealed approximately 80kg of suspected cannabis hidden in false floor of commercial vehicle.",
    location: "Kano-Zaria Road, Kano",
    state: "Kano",
    lga: "Fagge",
    plate: "KAN 782 BC",
    vehicleDescription: "2010 Toyota HiAce bus",
    suspects: [{ id: "s4", description: "Vehicle driver — arrested", status: "arrested" }],
    evidence: [],
    reportedAt: daysAgo(1),
    reportedBy: "p2",
    reportedByName: "DSP Aisha Ibrahim",
    notes: "",
  },
  {
    id: "cr-004",
    caseNumber: "NPF/PHC/2026/089",
    crimeType: "fraud",
    severity: "moderate",
    status: "investigating",
    title: "Banking fraud — multiple victims",
    description: "Victims reported unauthorized withdrawals totaling ₦5.8m through BVN compromise.",
    location: "GRA, Port Harcourt",
    state: "Rivers",
    lga: "Port Harcourt",
    suspects: [],
    evidence: [],
    reportedAt: daysAgo(4),
    reportedBy: "p2",
    reportedByName: "DSP Aisha Ibrahim",
    notes: "Coordinating with bank fraud unit.",
  },
  {
    id: "cr-005",
    caseNumber: "NPF/ABJ/2026/003",
    crimeType: "assault",
    severity: "minor",
    status: "closed",
    title: "Road rage assault — Kubwa Expressway",
    description: "Driver assaulted after minor traffic collision. Victim sustained minor bruises.",
    location: "Kubwa Expressway, Abuja",
    state: "FCT",
    lga: "Abuja Municipal",
    suspects: [{ id: "s5", description: "Suspect identified and charged", status: "arrested" }],
    evidence: [],
    reportedAt: daysAgo(7),
    reportedBy: "p1",
    reportedByName: "Insp. Chukwuemeka Okonkwo",
    closedAt: daysAgo(5),
    notes: "Case closed — suspect charged and bound over.",
  },
  {
    id: "cr-006",
    caseNumber: "NPF/ENO/2026/031",
    crimeType: "kidnapping",
    severity: "critical",
    status: "open",
    title: "Missing commuter reported after night trip",
    description: "Family reports commuter has not arrived after boarding an interstate vehicle. Last phone location near Ninth Mile.",
    location: "Ninth Mile, Enugu",
    state: "Enugu",
    lga: "Udi",
    latitude: 6.4491,
    longitude: 7.3982,
    suspects: [],
    evidence: [],
    reportedAt: hrsAgo(3),
    reportedBy: "p1",
    reportedByName: "Insp. Chukwuemeka Okonkwo",
    notes: "Phone carrier trace requested.",
  },
  {
    id: "cr-007",
    caseNumber: "NPF/OYO/2026/018",
    crimeType: "cybercrime",
    severity: "moderate",
    status: "investigating",
    title: "Phishing ring targeting students",
    description: "Multiple victims received school fee payment links that redirected to fraudulent accounts.",
    location: "Agbowo, Ibadan",
    state: "Oyo",
    lga: "Ibadan North",
    latitude: 7.443,
    longitude: 3.9015,
    suspects: [{ id: "s6", description: "Account mule identified through bank KYC", status: "at_large" }],
    evidence: [{ id: "ev1", label: "Screenshot bundle" }],
    reportedAt: hrsAgo(14),
    reportedBy: "p2",
    reportedByName: "DSP Aisha Ibrahim",
    notes: "Cybercrime desk reviewing wallet movements.",
  },
  {
    id: "cr-008",
    caseNumber: "NPF/EDO/2026/044",
    crimeType: "arson",
    severity: "serious",
    status: "closed",
    title: "Shop fire after suspected arson",
    description: "Witnesses reported a suspect pouring fuel near a locked electronics shop before fire outbreak.",
    location: "Ring Road Market, Benin City",
    state: "Edo",
    lga: "Oredo",
    latitude: 6.335,
    longitude: 5.6037,
    suspects: [{ id: "s7", description: "Former employee arrested after CCTV review", status: "arrested" }],
    evidence: [{ id: "ev2", label: "CCTV extract" }],
    reportedAt: daysAgo(10),
    reportedBy: "p3",
    reportedByName: "ACP Daniel Eze",
    closedAt: daysAgo(6),
    notes: "Case file transferred for prosecution.",
  },
];

/** Sample data for demos and development only: a release build starts empty. */
const SEED_REPORTS: CrimeReport[] = demoAccountsEnabled() ? SAMPLE_REPORTS : [];

interface CrimeReportContextType {
  reports: CrimeReport[];
  addReport: (r: Omit<CrimeReport, "id" | "caseNumber" | "reportedAt">) => Promise<CrimeReport>;
  updateReport: (id: string, updates: Partial<CrimeReport>) => Promise<void>;
  getReport: (id: string) => CrimeReport | undefined;
  /** Reports whose change the server has not confirmed, with the reason when it refused one. */
  unsent: ReadonlyMap<string, UnsentRecord>;
  /** For a conflict: drop this device's change and take the server's copy. */
  takeTheirs: (id: string) => void;
  /** For a conflict: send this device's change over the newer copy. */
  sendMine: (id: string) => void;
}

const CrimeReportContext = createContext<CrimeReportContextType>({
  reports: [],
  addReport: async () => ({} as CrimeReport),
  updateReport: async () => {},
  getReport: () => undefined,
  unsent: new Map(),
  takeTheirs: () => {},
  sendMine: () => {},
});

export function useCrimeReports() {
  return useContext(CrimeReportContext);
}

function makeCaseNumber(state: string) {
  const abbr = state.slice(0, 3).toUpperCase();
  const year = new Date().getFullYear();
  const seq = String(Math.floor(Math.random() * 900) + 100);
  return `NPF/${abbr}/${year}/${seq}`;
}

export function CrimeReportProvider({ children }: { children: React.ReactNode }) {
  const [reports, setReports] = useState<CrimeReport[]>([]);
  const { saved, unsent, takeTheirs, sendMine } = useAgencyRecordSync<CrimeReport>("crime_report", "police", reports, (merge) =>
    setReports((current) => {
      const next = merge(current);
      void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      return next;
    }),
  );

  // Held only while someone is signed in: read at sign-in, emptied at sign-out.
  useStaffData(
    (isCurrent) => {
      void AsyncStorage.getItem(STORAGE_KEY).then((val) => {
        if (!isCurrent()) return;
        if (val) {
          try {
            const stored: CrimeReport[] = JSON.parse(val);
            const ids = new Set(stored.map((r) => r.id));
            const merged = [...stored, ...SEED_REPORTS.filter((s) => !ids.has(s.id))];
            setReports(merged);
          } catch {
            setReports(SEED_REPORTS);
          }
        } else {
          setReports(SEED_REPORTS);
          void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(SEED_REPORTS));
        }
      });
    },
    () => setReports([]),
    undefined,
    "police",
  );

  const addReport = useCallback(async (data: Omit<CrimeReport, "id" | "caseNumber" | "reportedAt">): Promise<CrimeReport> => {
    const report: CrimeReport = {
      ...data,
      id: `cr-${Date.now()}`,
      caseNumber: makeCaseNumber(data.state),
      reportedAt: new Date().toISOString(),
    };
    setReports((prev) => {
      const next = [report, ...prev];
      void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      return next;
    });
    saved(report);
    return report;
  }, [saved]);

  const updateReport = useCallback(async (id: string, updates: Partial<CrimeReport>) => {
    setReports((prev) => {
      const next = prev.map((r) => (r.id === id ? { ...r, ...updates } : r));
      void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      return next;
    });
    const current = reports.find((r) => r.id === id);
    if (current) saved({ ...current, ...updates });
  }, [reports, saved]);

  const getReport = useCallback((id: string) => reports.find((r) => r.id === id), [reports]);

  return (
    <CrimeReportContext.Provider value={{ reports, addReport, updateReport, getReport, unsent, takeTheirs, sendMine }}>
      {children}
    </CrimeReportContext.Provider>
  );
}
