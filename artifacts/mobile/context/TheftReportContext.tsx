import AsyncStorage from "@react-native-async-storage/async-storage";
import { randomId } from "@/utils/randomId";
import * as Location from "expo-location";
import { submitCitizenReport } from "@/services/reportRepository";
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
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ${min % 60}m ago`;
  return `${Math.floor(h / 24)}d ago`;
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
  addReport: (
    report: Omit<TheftReport, "id" | "reportedAt" | "status">,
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
  /** False while the last refresh of the shared registry failed. */
  const [registryCurrent, setRegistryCurrent] = useState(true);

  /** Replace the list and save it. */
  const store = useCallback((update: (prev: TheftReport[]) => TheftReport[]) => {
    setReports((prev) => {
      const next = update(prev);
      void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const upload = useCallback(async (report: TheftReport) => {
    const { status: _s, verified: _v, reportedAt: _r, mine: _m, pendingUpload: _p, photoUri: _u, ...body } = report;
    const saved = await reportStolenVehicle(body);
    if (!saved) return;
    const result = saved === "refused" ? {} : { verified: saved.verified, status: saved.status };
    store((prev) => prev.map((r) => (r.id === report.id ? { ...r, pendingUpload: false, ...result } : r)));
  }, [store]);

  /** Bring in the shared registry and retry uploads that have not gone through. */
  const refresh = useCallback(async () => {
    const own = reportsRef.current.filter((r) => r.mine);
    for (const report of own.filter((r) => r.pendingUpload)) await upload(report);
    const staff = !!user && user.role !== "citizen";
    const remote = await fetchStolenVehicles(own.map((r) => r.id), { staff });
    setRegistryCurrent(!shouldUseApi() || !!remote);
    if (!remote) return;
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
    ): Promise<TheftReport> => {
      // API-first: file the theft with the police via the citizen-report
      // pipeline so it lands in the backend. The local record below stays as
      // the cache that powers offline viewing and nearby-alert radius maths.
      let citizenReportReference: string | undefined;
      try {
        const vehicle = [data.year, data.color, data.make, data.model]
          .filter(Boolean)
          .join(" ");
        // Idempotency key + proof-of-submitter for the evidence upload below.
        const clientId = randomId("theft");
        const receipt = await submitCitizenReport({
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
        citizenReportReference = receipt.reference;
        if (data.photoUri) void uploadReportPhoto(receipt.reference, data.photoUri, clientId);
      } catch {
        // Submission falls back to local-only; the record is still saved.
      }

      const report: TheftReport = {
        ...data,
        id: `theft-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        reportedAt: new Date().toISOString(),
        status: "active",
        citizenReportReference,
        mine: true,
        pendingUpload: true,
      };
      store((prev) => [report, ...prev]);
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
        registryCurrent,
        requestLocationPermission,
      }}
    >
      {children}
    </TheftReportContext.Provider>
  );
}
