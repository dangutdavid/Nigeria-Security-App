import AsyncStorage from "@react-native-async-storage/async-storage";
import { randomId } from "@/utils/randomId";
import * as Location from "expo-location";
import { fileReportOrKeep } from "@/services/reportRepository";
import { uploadReportPhoto } from "@/services/evidenceRepository";
import { demoAccountsEnabled, shouldUseApi } from "@/services/apiConfig";
import {
  fetchStolenVehicles,
  mergeRegistry,
  reportStolenVehicle,
  updateStolenVehicle,
} from "@/services/stolenVehicleRepository";
import { useAuth } from "@/context/AuthContext";
import { isAdminRole } from "@/lib/permissions";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

const STORAGE_KEY = "@frsc_theft_reports_v1";

export interface TheftReport {
  id: string;
  plate: string;
  make: string;
  model: string;
  color: string;
  year: string;
  description: string;
  photoUri?: string;
  location: string;
  latitude?: number;
  longitude?: number;
  reportedAt: string;
  reporterName?: string;
  contactPhone?: string;
  status: "active" | "recovered" | "false_alarm";
  /** Backend citizen-report reference when the theft was submitted via API. */
  citizenReportReference?: string;
  /** False while a citizen's report awaits police confirmation. Absent on local demo data. */
  verified?: boolean;
  /** Filed on this device. */
  mine?: boolean;
  /** Filed on this device and not yet accepted by the shared registry. */
  pendingUpload?: boolean;
  /** Filed on this device and refused by the shared registry: it is not an alert. */
  refused?: boolean;
  /** The key of the form it was filed from: sending the form again files no second police case. */
  clientId?: string;
  /** The police case filed with it: opened, kept on the phone to send later, or refused. */
  caseStatus?: "sent" | "waiting" | "refused";
  /** Why the police case was refused. */
  caseReason?: string;
  /** The photo of a report whose police case is open. */
  photoUpload?: "sending" | "sent" | "failed";
}

const REFRESH_INTERVAL_MS = 60000;

export interface NearbyTheftAlert extends TheftReport {
  distanceKm: number;
  alertRadiusKm: number;
  minutesElapsed: number;
}

export function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6371; // Earth radius in km
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function getAlertRadiusKm(reportedAtMs: number): number {
  const min = (Date.now() - reportedAtMs) / 60000;
  if (min < 30) return 3;
  if (min < 120) return 8;
  if (min < 360) return 15;
  return 30;
}

export function formatMinutesAgo(reportedAt: string): string {
  const min = Math.floor(
    (Date.now() - new Date(reportedAt).getTime()) / 60000,
  );
  if (min < 1) return "Just now";
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
  if (min < 60) return plural(min, "minute");
  const h = Math.floor(min / 60);
  if (h < 24) return plural(h, "hour");
  return plural(Math.floor(h / 24), "day");
}

const SAMPLE_REPORTS: TheftReport[] = [
  {
    id: "theft-seed-1",
    plate: "AGL 234 KJ",
    make: "Toyota",
    model: "Camry",
    color: "Silver",
    year: "2019",
    description: "Stolen from Allen Avenue car park. Left side mirror cracked.",
    photoUri: undefined,
    location: "Allen Avenue, Ikeja, Lagos",
    latitude: 6.5955,
    longitude: 3.3482,
    reportedAt: new Date(Date.now() - 18 * 60000).toISOString(),
    reporterName: "Chidi Okafor",
    contactPhone: "08031234567",
    status: "active",
  },
  {
    id: "theft-seed-2",
    plate: "KAN 812 AA",
    make: "Honda",
    model: "Accord",
    color: "Black",
    year: "2021",
    description:
      "Carjacked at Sabon Gari junction. Driver threatened with weapon.",
    photoUri: undefined,
    location: "Sabon Gari, Kano",
    latitude: 12.0122,
    longitude: 8.5320,
    reportedAt: new Date(Date.now() - 75 * 60000).toISOString(),
    reporterName: "Amina Bello",
    contactPhone: "08055678901",
    status: "active",
  },
  {
    id: "theft-seed-3",
    plate: "FCT 399 RS",
    make: "Lexus",
    model: "RX 350",
    color: "White",
    year: "2020",
    description: "Stolen overnight from residential area. Tracker disabled.",
    photoUri: undefined,
    location: "Gwarinpa Estate, Abuja",
    latitude: 9.1012,
    longitude: 7.4021,
    reportedAt: new Date(Date.now() - 240 * 60000).toISOString(),
    reporterName: "Emmanuel Adeyemi",
    contactPhone: "07012345678",
    status: "active",
  },
  {
    id: "theft-seed-4",
    plate: "LAG 501 MX",
    make: "Hyundai",
    model: "Tucson",
    color: "Blue",
    year: "2022",
    description: "Vehicle snatched at gunpoint near Lekki toll gate.",
    photoUri: undefined,
    location: "Lekki Toll Gate, Lagos",
    latitude: 6.4441,
    longitude: 3.5312,
    reportedAt: new Date(Date.now() - 22 * 60000).toISOString(),
    reporterName: "Funmi Adeleke",
    contactPhone: "09087654321",
    status: "active",
  },
  {
    id: "theft-seed-5",
    plate: "RIV 177 PH",
    make: "Ford",
    model: "Ranger",
    color: "Red",
    year: "2018",
    description: "Pick-up truck stolen from GRA, Port Harcourt.",
    photoUri: undefined,
    location: "GRA Phase 2, Port Harcourt",
    latitude: 4.8321,
    longitude: 7.0122,
    reportedAt: new Date(Date.now() - 410 * 60000).toISOString(),
    reporterName: "Ngozi Williams",
    contactPhone: "08098765432",
    status: "active",
  },
  {
    id: "theft-seed-6",
    plate: "ABC 732 LM",
    make: "Toyota",
    model: "Sienna",
    color: "Gold",
    year: "2017",
    description: "Vehicle taken from church premises during evening service.",
    photoUri: undefined,
    location: "Nyanya, Abuja",
    latitude: 9.0267,
    longitude: 7.5753,
    reportedAt: new Date(Date.now() - 9 * 60000).toISOString(),
    reporterName: "Maryam Hassan",
    contactPhone: "08123456780",
    status: "active",
  },
  {
    id: "theft-seed-7",
    plate: "OGN 402 YK",
    make: "Mack",
    model: "Granite",
    color: "White",
    year: "2016",
    description: "Truck removed from depot without authorization. Cargo container still attached.",
    photoUri: undefined,
    location: "Sango Ota, Ogun",
    latitude: 6.6905,
    longitude: 3.2342,
    reportedAt: new Date(Date.now() - 155 * 60000).toISOString(),
    reporterName: "Depot Security",
    contactPhone: "08070001122",
    status: "active",
  },
  {
    id: "theft-seed-8",
    plate: "ENU 219 KC",
    make: "Mercedes-Benz",
    model: "C300",
    color: "Grey",
    year: "2021",
    description: "Recovered after roadside stop. Owner notified.",
    photoUri: undefined,
    location: "Independence Layout, Enugu",
    latitude: 6.4413,
    longitude: 7.4988,
    reportedAt: new Date(Date.now() - 2 * 86400000).toISOString(),
    reporterName: "Ikenna Nwafor",
    contactPhone: "08045556789",
    status: "recovered",
  },
];

/** Sample data for demos and development only: a release build starts empty. */
const SEED_REPORTS: TheftReport[] = demoAccountsEnabled() ? SAMPLE_REPORTS : [];

interface TheftReportContextType {
  reports: TheftReport[];
  nearbyAlerts: NearbyTheftAlert[];
  userLocation: { latitude: number; longitude: number } | null;
  locationPermission: "granted" | "denied" | "undetermined";
  /** formKey: one per form, so sending the same form again files no second police case. */
  addReport: (
    report: Omit<TheftReport, "id" | "reportedAt" | "status">,
    formKey?: string,
  ) => Promise<TheftReport>;
  /** Resolves false when the shared registry refused or could not be reached. */
  updateReportStatus: (
    id: string,
    status: TheftReport["status"],
  ) => Promise<boolean>;
  /** Police confirm a citizen's report, which publishes it as a public alert. */
  confirmReport: (id: string) => Promise<boolean>;
  /** Whether the signed-in user may confirm or close reports (police and admins). */
  canManageReports: boolean;
  /** False when the last refresh from the server failed, so the list may be out of date. */
  registryCurrent: boolean;
  requestLocationPermission: () => Promise<boolean>;
  /** The last attempt to load the shared registry failed: the list may be missing or out of date. */
  loadFailed: boolean;
  /** When the shared registry was last loaded (ISO time), or null if never in this visit. */
  lastUpdatedAt: string | null;
  /** Load the shared registry now. */
  refresh: () => Promise<void>;
}

const TheftReportContext = createContext<TheftReportContextType>({
  reports: [],
  nearbyAlerts: [],
  userLocation: null,
  locationPermission: "undetermined",
  addReport: async () => ({} as TheftReport),
  updateReportStatus: async () => false,
  confirmReport: async () => false,
  canManageReports: false,
  registryCurrent: true,
  requestLocationPermission: async () => false,
  loadFailed: false,
  lastUpdatedAt: null,
  refresh: async () => {},
});

export function useTheftReports() {
  return useContext(TheftReportContext);
}

export function TheftReportProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [reports, setReports] = useState<TheftReport[]>([]);
  const [userLocation, setUserLocation] = useState<{
    latitude: number;
    longitude: number;
  } | null>(null);
  const [locationPermission, setLocationPermission] = useState<
    "granted" | "denied" | "undetermined"
  >("undetermined");
  const locationSubRef = useRef<Location.LocationSubscription | null>(null);
  const [tick, setTick] = useState(0);
  const { user, apiSessionEstablished } = useAuth();
  const canManageReports =
    !!user && (user.agency === "police" || isAdminRole(user.role));
  const reportsRef = useRef(reports);
  reportsRef.current = reports;
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

  /** Replace the list and save it. */
  const store = useCallback((update: (prev: TheftReport[]) => TheftReport[]) => {
    setReports((prev) => {
      const next = update(prev);
      void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const upload = useCallback(async (report: TheftReport) => {
    const {
      status: _s, verified: _v, reportedAt: _r, mine: _m, pendingUpload: _p, photoUri: _u,
      refused: _f, clientId: _c, caseStatus: _cs, caseReason: _cr, photoUpload: _pu, ...body
    } = report;
    const saved = await reportStolenVehicle(body);
    if (!saved) return;
    const result = saved === "refused" ? { refused: true } : { verified: saved.verified, status: saved.status };
    store((prev) => prev.map((r) => (r.id === report.id ? { ...r, pendingUpload: false, ...result } : r)));
  }, [store]);

  /** Bring in the shared registry and retry uploads that have not gone through. */
  const refresh = useCallback(async () => {
    const own = reportsRef.current.filter((r) => r.mine);
    for (const report of own.filter((r) => r.pendingUpload)) await upload(report);
    const staff = !!user && user.role !== "citizen";
    const remote = await fetchStolenVehicles(own.map((r) => r.id), { staff });
    // The demonstration build has no server, so there is nothing to fail.
    if (!remote) {
      setLoadFailed(shouldUseApi());
      return;
    }
    setLoadFailed(false);
    setLastUpdatedAt(new Date().toISOString());
    const isSeed = (r: TheftReport) => demoAccountsEnabled() && r.id.startsWith("theft-seed-");
    store((prev) => mergeRegistry(prev, remote, isSeed));
  }, [store, upload, user]);

  // Refresh once the saved list is loaded, whenever the signed-in user changes
  // (staff see more than the public), and then once a minute.
  useEffect(() => {
    if (!loaded) return;
    void refresh();
    const interval = setInterval(() => void refresh(), REFRESH_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [loaded, refresh, user?.id, apiSessionEstablished]);

  useEffect(() => {
    AsyncStorage.getItem(STORAGE_KEY).then((val) => {
      if (val) {
        try {
          const stored = JSON.parse(val) as TheftReport[];
          const merged = mergeWithSeed(stored);
          setReports(merged);
        } catch {
          setReports(SEED_REPORTS);
        }
      } else {
        setReports(SEED_REPORTS);
        void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(SEED_REPORTS));
      }
      setLoaded(true);
    });

    Location.getForegroundPermissionsAsync().then(({ status }) => {
      if (status === "granted") {
        setLocationPermission("granted");
        void startWatchingLocation();
      } else if (status === "denied") {
        setLocationPermission("denied");
      }
    });

    const interval = setInterval(() => setTick((t) => t + 1), 60000);
    return () => {
      clearInterval(interval);
      locationSubRef.current?.remove();
    };
  }, []);

  function mergeWithSeed(stored: TheftReport[]): TheftReport[] {
    const storedIds = new Set(stored.map((r) => r.id));
    const seedsToAdd = SEED_REPORTS.filter((s) => !storedIds.has(s.id));
    return [...stored, ...seedsToAdd];
  }

  async function startWatchingLocation() {
    try {
      const loc = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      setUserLocation({
        latitude: loc.coords.latitude,
        longitude: loc.coords.longitude,
      });

      locationSubRef.current?.remove();
      locationSubRef.current = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.Balanced,
          distanceInterval: 100,
          timeInterval: 60000,
        },
        (loc) => {
          setUserLocation({
            latitude: loc.coords.latitude,
            longitude: loc.coords.longitude,
          });
        },
      );
    } catch {
      // No position (access refused or no fix): nearby alerts are not shown.
    }
  }

  const requestLocationPermission = useCallback(async (): Promise<boolean> => {
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status === "granted") {
      setLocationPermission("granted");
      await startWatchingLocation();
      return true;
    }
    setLocationPermission("denied");
    return false;
  }, []);

  const nearbyAlerts = React.useMemo<NearbyTheftAlert[]>(() => {
    const activeReports = reports.filter((r) => r.status === "active");
    if (!userLocation) {
      return activeReports.map((r) => {
        const ms = new Date(r.reportedAt).getTime();
        const minElapsed = Math.floor((Date.now() - ms) / 60000);
        return {
          ...r,
          distanceKm: 0,
          alertRadiusKm: getAlertRadiusKm(ms),
          minutesElapsed: minElapsed,
        };
      });
    }

    return activeReports
      .map((r) => {
        const ms = new Date(r.reportedAt).getTime();
        const minElapsed = Math.floor((Date.now() - ms) / 60000);
        const radius = getAlertRadiusKm(ms);
        const dist =
          r.latitude != null && r.longitude != null
            ? haversineKm(
                userLocation.latitude,
                userLocation.longitude,
                r.latitude,
                r.longitude,
              )
            : 0; // no position recorded: it cannot be ruled out as nearby, so show it
        return {
          ...r,
          distanceKm: dist,
          alertRadiusKm: radius,
          minutesElapsed: minElapsed,
        };
      })
      .filter((r) => r.distanceKm <= r.alertRadiusKm)
      .sort((a, b) => a.distanceKm - b.distanceKm);
  }, [reports, userLocation, tick]);

  const addReport = useCallback(
    async (
      data: Omit<TheftReport, "id" | "reportedAt" | "status">,
      formKey?: string,
    ): Promise<TheftReport> => {
      // File the theft with the police as a citizen report, so a case exists
      // on the server. If it cannot go now it is kept and sent later under the
      // same clientId; the form's key makes a resend the same case, not a second.
      const clientId = formKey ?? randomId("theft");
      const vehicle = [data.year, data.color, data.make, data.model].filter(Boolean).join(" ");
      const filed = await fileReportOrKeep({
        clientId,
        incidentType: "vehicle_theft",
        description: `Stolen vehicle: ${vehicle} (${data.plate}). ${data.description}`.trim(),
        location: data.location,
        latitude: data.latitude,
        longitude: data.longitude,
        address: data.location,
        locationSource: data.latitude != null ? "gps" : "manual",
        photoUri: data.photoUri,
        vehicleRegistration: data.plate,
        emergencyLevel: "high",
        suggestedAgency: "police",
      });

      const id = `theft-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const sentCase = filed.status === "sent" ? filed.report : undefined;
      const report: TheftReport = {
        ...data,
        id,
        reportedAt: new Date().toISOString(),
        status: "active",
        citizenReportReference: sentCase?.reference,
        mine: true,
        pendingUpload: true,
        clientId,
        caseStatus: filed.status,
        caseReason: filed.status === "refused" ? filed.reason : undefined,
        photoUpload: sentCase && data.photoUri ? "sending" : undefined,
      };
      // A resend of the same form replaces the copy the registry refused.
      store((prev) => [report, ...prev.filter((r) => !(r.mine && r.clientId === clientId && r.refused))]);
      if (sentCase && data.photoUri) {
        void uploadReportPhoto(sentCase.reference, data.photoUri, clientId)
          .catch(() => false)
          .then((ok) => {
            const photoUpload = ok ? "sent" : "failed";
            store((prev) => prev.map((r) => (r.id === id ? { ...r, photoUpload } : r)));
          });
      }
      // Share it with every agency; retried on the next refresh if this fails.
      void upload(report);
      return report;
    },
    [store, upload],
  );

  /** Change a report on the shared registry, or only on this device for local demo data. */
  const change = useCallback(
    async (id: string, patch: { status?: TheftReport["status"]; verified?: boolean }) => {
      const report = reportsRef.current.find((r) => r.id === id);
      if (!report) return false;
      const shared = report.verified !== undefined || report.mine;
      if (shared && !(await updateStolenVehicle(id, patch))) return false;
      store((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
      return true;
    },
    [store],
  );

  const updateReportStatus = useCallback(
    (id: string, status: TheftReport["status"]) => change(id, { status }),
    [change],
  );

  const confirmReport = useCallback((id: string) => change(id, { verified: true }), [change]);

  return (
    <TheftReportContext.Provider
      value={{
        reports,
        nearbyAlerts,
        userLocation,
        locationPermission,
        addReport,
        updateReportStatus,
        confirmReport,
        canManageReports,
        registryCurrent: !loadFailed,
        requestLocationPermission,
        loadFailed,
        lastUpdatedAt,
        refresh,
      }}
    >
      {children}
    </TheftReportContext.Provider>
  );
}
