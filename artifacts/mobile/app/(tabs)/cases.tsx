import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import * as Location from "expo-location";
import { useFocusEffect, useRouter, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  RefreshControl,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useIncidents, IncidentStatus, SeverityLevel, groupProbableCauses } from "@/context/IncidentContext";
import { useAuth } from "@/context/AuthContext";
import { confirmAction, notifyNotSaved } from "@/utils/confirm";
import { useColors } from "@/hooks/useColors";
import { IncidentCard } from "@/components/IncidentCard";
import {
  NIGERIA_STATE_LGAS,
  ALL_STATE_NAMES,
  getLGAsForStates,
} from "@/data/nigeriaLGAs";
import {
  CitizenIncidentReceipt,
  CitizenIncidentStatus,
  formatCitizenIncidentStatus,
} from "@/services/citizenIncidentApi";
import { LoadMoreFooter } from "@/components/LoadMoreFooter";
import { usePagedList } from "@/hooks/usePagedList";
import { listReportsPage, updateReportStatus } from "@/services/reportRepository";

// ---------------------------------------------------------------------------
// Filter config
// ---------------------------------------------------------------------------
type StatusFilterValue = IncidentStatus | "all" | "open";

const STATUS_FILTERS: Array<{ label: string; value: StatusFilterValue }> = [
  { label: "All", value: "all" },
  { label: "Open", value: "open" },
  { label: "Submitted", value: "submitted" },
  { label: "Assigned", value: "assigned" },
  { label: "Review", value: "under_review" },
  { label: "Closed", value: "closed" },
];

const SEVERITY_FILTERS: Array<{ label: string; value: SeverityLevel | "all" }> = [
  { label: "All", value: "all" },
  { label: "Fatal", value: "fatal" },
  { label: "Serious", value: "serious" },
  { label: "Minor", value: "minor" },
];

const CITIZEN_TYPE_LABELS: Record<string, string> = {
  road_crash: "Road Crash",
  traffic_obstruction: "Traffic Obstruction",
  dangerous_driving: "Dangerous Driving",
  vehicle_breakdown: "Vehicle Breakdown",
  road_hazard: "Road Hazard",
  vehicle_theft: "Vehicle Theft Referral",
};

/** "robbery" or "road_crash" as a person would write it: "Robbery", "Road Crash". */
function citizenTypeLabel(type: string): string {
  return CITIZEN_TYPE_LABELS[type] ?? type.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

const CITIZEN_STATUS_FLOW: Record<CitizenIncidentStatus, CitizenIncidentStatus | null> = {
  submitted: "triaged",
  triaged: "assigned",
  assigned: "in_progress",
  in_progress: "resolved",
  resolved: "closed",
  closed: null,
  rejected: null,
};

/** The citizen report emergency level that matches each incident severity. */
const SEVERITY_TO_EMERGENCY: Record<SeverityLevel, CitizenIncidentReceipt["emergencyLevel"]> = {
  fatal: "critical",
  serious: "high",
  minor: "medium",
  property_only: "low",
};

const CITIZEN_STATUS_TO_FILTER: Record<CitizenIncidentStatus, StatusFilterValue> = {
  submitted: "submitted",
  triaged: "under_review",
  assigned: "assigned",
  in_progress: "under_review",
  resolved: "closed",
  closed: "closed",
  rejected: "closed",
};

// ---------------------------------------------------------------------------
// Location filter modal
// ---------------------------------------------------------------------------
interface LocationFilterProps {
  visible: boolean;
  selectedStates: string[];
  selectedLGAs: string[];
  onApply: (states: string[], lgas: string[]) => void;
  onClose: () => void;
}

function LocationFilterSheet({
  visible,
  selectedStates,
  selectedLGAs,
  onApply,
  onClose,
}: LocationFilterProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();

  const [draftStates, setDraftStates] = useState<string[]>(selectedStates);
  const [draftLGAs, setDraftLGAs] = useState<string[]>(selectedLGAs);
  const [activeState, setActiveState] = useState(selectedStates[0] ?? "");
  const [locating, setLocating] = useState(false);
  const [locMsg, setLocMsg] = useState("");

  const onShow = useCallback(() => {
    setDraftStates(selectedStates);
    setDraftLGAs(selectedLGAs);
    setActiveState(selectedStates[0] ?? "");
    setLocMsg("");
  }, [selectedStates, selectedLGAs]);

  const availableLGAs = useMemo(() => getLGAsForStates(activeState ? [activeState] : draftStates), [activeState, draftStates]);
  const selectedStateLabel = activeState || "Select a state";

  const toggleState = (s: string) => {
    setActiveState(s);
    setDraftStates([s]);
    setDraftLGAs([]);
  };

  const toggleLGA = (l: string) => {
    setDraftLGAs((prev) => prev.includes(l) ? prev.filter((x) => x !== l) : [...prev, l]);
  };

  const handleNearMe = async () => {
    setLocating(true);
    setLocMsg("");
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") {
        setLocMsg("Location permission denied.");
        setLocating(false);
        return;
      }
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      const [geo] = await Location.reverseGeocodeAsync({ latitude: pos.coords.latitude, longitude: pos.coords.longitude });
      if (geo?.region) {
        const detectedState = ALL_STATE_NAMES.find((s) => s.toLowerCase() === geo.region?.toLowerCase());
        if (detectedState) {
          if (!draftStates.includes(detectedState)) setDraftStates((prev) => [...prev, detectedState]);
          if (geo.subregion || geo.city) {
            const locality = (geo.subregion || geo.city || "").trim();
            const matchLGA = getLGAsForStates([detectedState]).find((l) => l.toLowerCase().includes(locality.toLowerCase()) || locality.toLowerCase().includes(l.toLowerCase()));
            if (matchLGA && !draftLGAs.includes(matchLGA)) setDraftLGAs((prev) => [...prev, matchLGA]);
          }
          setLocMsg(`Detected: ${detectedState}${geo.subregion ? ` › ${geo.subregion}` : ""}`);
        } else {
          setLocMsg(`Could not match region "${geo.region}" to a state.`);
        }
      } else {
        setLocMsg("Could not determine your state from GPS.");
      }
    } catch {
      setLocMsg("GPS error. Try again.");
    }
    setLocating(false);
  };

  const clearAll = () => {
    setDraftStates([]);
    setDraftLGAs([]);
    setActiveState("");
    setLocMsg("");
  };

  const apply = () => {
    onApply(draftStates, draftLGAs);
    onClose();
  };

  const totalSelected = draftStates.length + draftLGAs.length;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onShow={onShow} onRequestClose={onClose}>
      <View style={[styles.root, { backgroundColor: colors.background, paddingBottom: insets.bottom + 12 }]}>
        <View style={[styles.header, { borderBottomColor: colors.border }]}>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <Feather name="x" size={22} color={colors.text} />
          </TouchableOpacity>
          <Text style={[styles.headerTitle, { color: colors.text }]}>Location Filter</Text>
          <TouchableOpacity onPress={clearAll}>
            <Text style={[styles.clearBtn, { color: colors.tint }]}>Clear all</Text>
          </TouchableOpacity>
        </View>

        <View style={[styles.gpsRow, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Feather name="navigation" size={16} color={colors.tint} />
          <View style={{ flex: 1 }}>
            <Text style={[styles.gpsTitle, { color: colors.text }]}>Use My Location</Text>
            {locMsg ? <Text style={[styles.gpsMsg, { color: colors.mutedForeground }]}>{locMsg}</Text> : <Text style={[styles.gpsMsg, { color: colors.mutedForeground }]}>Auto-detect your state &amp; LGA from GPS</Text>}
          </View>
          {locating ? (
            <ActivityIndicator size="small" color={colors.tint} />
          ) : (
            <TouchableOpacity style={[styles.gpsBtn, { backgroundColor: colors.primary }]} onPress={handleNearMe}>
              <Text style={styles.gpsBtnText}>Detect</Text>
            </TouchableOpacity>
          )}
        </View>

        <ScrollView showsVerticalScrollIndicator={false} style={{ flex: 1 }}>
          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <Feather name="map" size={14} color={colors.tint} />
              <Text style={[styles.sectionTitle, { color: colors.text }]}>State{draftStates.length > 0 ? ` (${draftStates.length} selected)` : ""}</Text>
            </View>

            {draftStates.length > 0 && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.badgesRow}>
                {draftStates.map((s) => (
                  <TouchableOpacity key={`state-${s}`} style={[styles.badge, { backgroundColor: colors.primary }]} onPress={() => toggleState(s)}>
                    <Text style={styles.badgeText}>{s}</Text>
                    <Feather name="x" size={11} color="#fff" />
                  </TouchableOpacity>
                ))}
              </ScrollView>
            )}

            <TouchableOpacity style={[styles.picker, { borderColor: colors.border, backgroundColor: colors.muted }]} onPress={() => {
              if (!activeState) setActiveState(ALL_STATE_NAMES[0]);
            }}>
              <Feather name="map" size={14} color={colors.mutedForeground} />
              <Text style={[styles.pickerText, { color: colors.text }]}>{selectedStateLabel}</Text>
              <Feather name="chevron-right" size={16} color={colors.mutedForeground} />
            </TouchableOpacity>

            <View style={styles.chipGrid}>
              {ALL_STATE_NAMES.map((s) => {
                const active = activeState === s;
                return (
                  <TouchableOpacity key={s} style={[styles.chip, { backgroundColor: active ? colors.primary : colors.muted, borderColor: active ? colors.primary : colors.border }]} onPress={() => toggleState(s)}>
                    {active && <Feather name="check" size={11} color="#fff" style={{ marginRight: 3 }} />}
                    <Text style={[styles.chipText, { color: active ? "#fff" : colors.text }]}>{s}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          {activeState && (
            <View style={styles.section}>
              <View style={styles.sectionHeader}>
                <Feather name="map-pin" size={14} color={colors.secondaryText} />
                <Text style={[styles.sectionTitle, { color: colors.text }]}>Local Government{draftLGAs.length > 0 ? ` (${draftLGAs.length} selected)` : ""}</Text>
              </View>
              <Text style={[styles.sectionHint, { color: colors.mutedForeground }]}>{activeState}</Text>

              {draftLGAs.length > 0 && (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.badgesRow}>
                  {draftLGAs.map((l) => (
                    <TouchableOpacity key={`lga-${l}`} style={[styles.badge, { backgroundColor: colors.secondary }]} onPress={() => toggleLGA(l)}>
                      <Text style={[styles.badgeText, { color: colors.secondaryForeground }]}>{l}</Text>
                      <Feather name="x" size={11} color={colors.secondaryForeground} />
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              )}

              {draftLGAs.length === 0 && (
                <View style={styles.quickRow}>
                  <Text style={[styles.quickLabel, { color: colors.mutedForeground }]}>Quick pick:</Text>
                  {(NIGERIA_STATE_LGAS.find((s) => s.name === activeState)?.lgas.slice(0, 5) ?? []).map((l) => (
                    <TouchableOpacity key={`quick-${activeState}-${l}`} style={[styles.quickChip, { borderColor: colors.secondary }]} onPress={() => toggleLGA(l)}>
                      <Text style={[styles.quickChipText, { color: colors.secondaryText }]}>{l}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              )}

              <View style={styles.chipGrid}>
                {availableLGAs.map((l) => {
                  const active = draftLGAs.includes(l);
                  return (
                    <TouchableOpacity key={l} style={[styles.chip, { backgroundColor: active ? colors.secondary : colors.muted, borderColor: active ? colors.secondary : colors.border }]} onPress={() => toggleLGA(l)}>
                      {active && <Feather name="check" size={11} color={colors.secondaryForeground} style={{ marginRight: 3 }} />}
                      <Text style={[styles.chipText, { color: active ? colors.secondaryForeground : colors.text }]}>{l}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          )}

          <View style={{ height: 24 }} />
        </ScrollView>

        <View style={[styles.footer, { borderTopColor: colors.border }]}>
          {totalSelected > 0 && <Text style={[styles.footerHint, { color: colors.mutedForeground }]}>{draftStates.length > 0 ? `${draftStates.length} state${draftStates.length > 1 ? "s" : ""}` : ""}{draftStates.length > 0 && draftLGAs.length > 0 ? " · " : ""}{draftLGAs.length > 0 ? `${draftLGAs.length} LGA${draftLGAs.length > 1 ? "s" : ""}` : ""} selected</Text>}
          <TouchableOpacity style={[styles.applyBtn, { backgroundColor: colors.primary }]} onPress={apply}>
            <Text style={styles.applyBtnText}>Apply</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

export default function CasesScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams();
  const { incidents, updateIncident } = useIncidents();
  const { user } = useAuth();
  // Citizen reports are read page by page; Load More adds the next page.
  const fetchCitizenPage = useCallback((cursor?: string) => listReportsPage("frsc", { cursor }), []);
  const citizenPages = usePagedList(fetchCitizenPage);
  const citizenReports = citizenPages.items;

  const [statusFilter, setStatusFilter] = useState<StatusFilterValue>("all");
  const [severityFilter, setSeverityFilter] = useState<SeverityLevel | "all">("all");
  const [query, setQuery] = useState("");
  const [mineOnly, setMineOnly] = useState(false);
  const [todayOnly, setTodayOnly] = useState(false);
  const [draftOnly, setDraftOnly] = useState(false);
  const [selectedStates, setSelectedStates] = useState<string[]>([]);
  const [selectedLGAs, setSelectedLGAs] = useState<string[]>([]);
  const [locationModalVisible, setLocationModalVisible] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [sortBy, setSortBy] = useState<"newest" | "oldest" | "severity">("newest");

  const loadCitizenReports = citizenPages.reload;

  useFocusEffect(
    useCallback(() => {
      void loadCitizenReports();
    }, [loadCitizenReports]),
  );

  React.useEffect(() => {
    const nextStatus = typeof params.status === "string" ? params.status : null;
    const nextSeverity = typeof params.severity === "string" ? params.severity : null;
    if (nextStatus === "draft") {
      setDraftOnly(true);
    } else if (nextStatus && ["all", "open", "submitted", "assigned", "under_review", "closed"].includes(nextStatus)) {
      setStatusFilter(nextStatus as StatusFilterValue);
    }
    if (nextSeverity && ["all", "fatal", "serious", "minor"].includes(nextSeverity)) {
      setSeverityFilter(nextSeverity as SeverityLevel | "all");
    }
    if (params.mine === "1") setMineOnly(true);
  }, [params.status, params.severity, params.mine]);

  const SEV_ORDER: Record<string, number> = { fatal: 0, serious: 1, minor: 2, property_only: 3 };

  const filtered = incidents.filter((incident) => {
    if (draftOnly && incident.status !== "draft") return false;
    if (mineOnly && incident.reportedBy !== user?.id) return false;
    if (todayOnly) {
      const d = new Date(incident.dateTime);
      const now = new Date();
      if (d.toDateString() !== now.toDateString()) return false;
    }
    if (query) {
      const q = query.toLowerCase();
      const plates = incident.vehicles?.map((v) => v.plate).join(" ") ?? "";
      const victimNames = incident.victims?.map((v) => v.name).join(" ") ?? "";
      const haystack = `${incident.id} ${incident.title} ${incident.location} ${incident.lga} ${incident.state} ${incident.reportedByName} ${plates} ${victimNames}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    if (statusFilter !== "all") {
      if (statusFilter === "open") {
        if (["closed"].includes(incident.status)) return false;
      } else if (incident.status !== statusFilter) {
        return false;
      }
    }
    if (severityFilter !== "all" && incident.severity !== severityFilter) return false;
    if (selectedStates.length > 0 && !selectedStates.includes(incident.state)) return false;
    if (selectedLGAs.length > 0 && !selectedLGAs.includes(incident.lga)) return false;
    return true;
  });

  const filteredCitizenReports = citizenReports.filter((report) => {
    if (draftOnly || mineOnly) return false;
    if (todayOnly) {
      const d = new Date(report.submittedAt);
      const now = new Date();
      if (d.toDateString() !== now.toDateString()) return false;
    }
    if (query) {
      const q = query.toLowerCase();
      const haystack = `${report.reference} ${citizenTypeLabel(report.incidentType)} ${report.location} ${report.description} ${report.vehicleRegistration ?? ""}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    if (statusFilter !== "all") {
      if (statusFilter === "open") {
        if (report.status === "resolved" || report.status === "closed") return false;
      } else if (CITIZEN_STATUS_TO_FILTER[report.status] !== statusFilter) {
        return false;
      }
    }
    // A citizen report's emergency level stands for the matching severity.
    if (severityFilter !== "all" && report.emergencyLevel !== SEVERITY_TO_EMERGENCY[severityFilter]) return false;
    if (selectedStates.length > 0 && !selectedStates.includes(report.state ?? "")) return false;
    if (selectedLGAs.length > 0 && !selectedLGAs.includes(report.lga ?? "")) return false;
    return true;
  });

  const sorted = [...filtered].sort((a, b) => {
    if (sortBy === "newest") return new Date(b.dateTime).getTime() - new Date(a.dateTime).getTime();
    if (sortBy === "oldest") return new Date(a.dateTime).getTime() - new Date(b.dateTime).getTime();
    return (SEV_ORDER[a.severity] ?? 9) - (SEV_ORDER[b.severity] ?? 9);
  });

  const locationActive = selectedStates.length > 0 || selectedLGAs.length > 0;
  const bottomPad = insets.bottom + 24;

  const quickStats = useMemo(() => {
    const todayStr = new Date().toDateString();
    const openCitizenReports = citizenReports.filter((i) => i.status !== "resolved" && i.status !== "closed");
    return {
      total: incidents.length + citizenReports.length,
      open: incidents.filter((i) => i.status !== "closed").length + openCitizenReports.length,
      // Open critical cases only, counted as on the home screen.
      fatal:
        incidents.filter((i) => i.severity === "fatal" && i.status !== "closed").length +
        openCitizenReports.filter((i) => i.emergencyLevel === "critical" || i.emergencyLevel === "high").length,
      today: incidents.filter((i) => new Date(i.dateTime).toDateString() === todayStr).length + citizenReports.filter((i) => new Date(i.submittedAt).toDateString() === todayStr).length,
      closed: incidents.filter((i) => i.status === "closed").length + citizenReports.filter((i) => i.status === "resolved" || i.status === "closed").length,
    };
  }, [incidents, citizenReports]);

  const activeFiltersCount =
    (statusFilter === "all" ? 0 : 1) +
    (severityFilter === "all" ? 0 : 1) +
    (mineOnly ? 1 : 0) +
    (todayOnly ? 1 : 0) +
    (draftOnly ? 1 : 0) +
    selectedStates.length +
    selectedLGAs.length;

  const draftCount = useMemo(
    () => incidents.filter((i) => i.status === "draft").length,
    [incidents],
  );

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadCitizenReports();
    await new Promise((resolve) => setTimeout(resolve, 500));
    setRefreshing(false);
  };

  function advanceCitizenReport(report: CitizenIncidentReceipt) {
    const nextStatus = CITIZEN_STATUS_FLOW[report.status];
    if (!nextStatus) return;
    const label = formatCitizenIncidentStatus(nextStatus);
    confirmAction({
      title: `Mark ${label}?`,
      message: "The person who sent this report will be told.",
      confirmText: `Mark ${label}`,
      onConfirm: async () => {
        const updated = await updateReportStatus({
          reference: report.reference,
          status: nextStatus,
          actorName: user?.name ?? "FRSC",
          actorAgencyLabel: "FRSC",
        });
        if (updated) await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        else notifyNotSaved();
        await loadCitizenReports();
      },
    });
  }

  const myDraftIds = useMemo(
    () => filtered.filter((i) => i.status === "draft" && i.reportedBy === user?.id).map((i) => i.id),
    [filtered, user?.id],
  );

  async function submitAllDrafts() {
    if (myDraftIds.length === 0) return;
    confirmAction({
      title: "Submit all drafts?",
      message: `This will submit ${myDraftIds.length} draft${myDraftIds.length > 1 ? "s" : ""} for review.`,
      confirmText: "Submit all",
      onConfirm: async () => {
        const now = new Date().toISOString();
        for (const id of myDraftIds) {
          const inc = incidents.find((i) => i.id === id);
          if (!inc) continue;
          await updateIncident(id, {
            status: "submitted",
            timeline: [
              ...inc.timeline,
              { id: `TL-${Date.now()}`, action: "Draft submitted", by: user?.name ?? "Unknown", timestamp: now },
            ],
          });
        }
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setDraftOnly(false);
      },
    });
  }

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <View style={[styles.header, { borderBottomColor: colors.border, backgroundColor: colors.background }]}>
        <View style={styles.headerTitleRow}>
          <View style={styles.headerText}>
            <Text style={[styles.headerTitle, { color: colors.text }]}>Cases</Text>
            <Text style={[styles.headerSubtitle, { color: colors.mutedForeground }]}>Browse and manage incidents</Text>
          </View>
          <TouchableOpacity style={[styles.headerBtn, { backgroundColor: colors.secondary }]} onPress={() => router.push("/report")} activeOpacity={0.85}>
            <Feather name="plus" size={16} color={colors.secondaryForeground} />
            <Text style={[styles.headerBtnText, { color: colors.secondaryForeground }]}>Add</Text>
          </TouchableOpacity>
        </View>
        <View style={[styles.searchBar, { backgroundColor: colors.muted, borderColor: colors.border }]}>
          <Feather name="search" size={16} color={colors.mutedForeground} />
          <TextInput
            style={[styles.searchInput, { color: colors.text }]}
            placeholder="Search by ID, location, plate, victim…"
            placeholderTextColor={colors.mutedForeground}
            value={query}
            onChangeText={setQuery}
            returnKeyType="search"
            clearButtonMode="while-editing"
            autoCorrect={false}
            autoCapitalize="none"
          />
          {query.length > 0 && (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Clear" onPress={() => setQuery("")} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Feather name="x-circle" size={16} color={colors.mutedForeground} />
            </TouchableOpacity>
          )}
        </View>
      </View>
      <FlatList
        data={sorted}
        keyExtractor={(i) => i.id}
        contentContainerStyle={[styles.list, { paddingBottom: draftOnly && myDraftIds.length > 0 ? bottomPad + 64 : bottomPad }, sorted.length === 0 && filteredCitizenReports.length === 0 && styles.emptyList]}
        ListHeaderComponent={
          <>
            {/* Scrolls with the list so only the title and search stay fixed. */}
            <View style={styles.listTop}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={[styles.statsStrip, { backgroundColor: colors.background }]}
              contentContainerStyle={styles.statsStripContent}
            >
              <TouchableOpacity
                style={[styles.statChip, { backgroundColor: statusFilter === "all" && severityFilter === "all" && !mineOnly && !todayOnly ? colors.primary : colors.card, borderColor: statusFilter === "all" && severityFilter === "all" && !mineOnly && !todayOnly ? colors.primary : colors.border }]}
                onPress={() => { setStatusFilter("all"); setSeverityFilter("all"); setMineOnly(false); setTodayOnly(false); }}
                activeOpacity={0.75}
              >
                <Text style={[styles.statChipNum, { color: statusFilter === "all" && severityFilter === "all" && !mineOnly && !todayOnly ? "#fff" : colors.text }]}>{quickStats.total}</Text>
                <Text style={[styles.statChipLabel, { color: statusFilter === "all" && severityFilter === "all" && !mineOnly && !todayOnly ? "rgba(255,255,255,0.85)" : colors.mutedForeground }]}>Total</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.statChip, { backgroundColor: statusFilter === "open" ? colors.warning : colors.card, borderColor: statusFilter === "open" ? colors.warning : colors.border }]}
                onPress={() => setStatusFilter(statusFilter === "open" ? "all" : "open")}
                activeOpacity={0.75}
              >
                <Text style={[styles.statChipNum, { color: statusFilter === "open" ? "#1A1A2E" : colors.text }]}>{quickStats.open}</Text>
                <Text style={[styles.statChipLabel, { color: statusFilter === "open" ? "#1A1A2E" : colors.mutedForeground }]}>Open</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.statChip, { backgroundColor: severityFilter === "fatal" ? colors.destructive : colors.card, borderColor: severityFilter === "fatal" ? colors.destructive : colors.border }]}
                onPress={() => setSeverityFilter(severityFilter === "fatal" ? "all" : "fatal")}
                activeOpacity={0.75}
              >
                <Text style={[styles.statChipNum, { color: severityFilter === "fatal" ? "#fff" : colors.fatal }]}>{quickStats.fatal}</Text>
                <Text style={[styles.statChipLabel, { color: severityFilter === "fatal" ? "rgba(255,255,255,0.85)" : colors.mutedForeground }]}>Critical</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.statChip, { backgroundColor: todayOnly ? colors.primary : colors.card, borderColor: todayOnly ? colors.primary : colors.border }]}
                onPress={() => setTodayOnly(!todayOnly)}
                activeOpacity={0.75}
              >
                <Text style={[styles.statChipNum, { color: todayOnly ? "#fff" : colors.text }]}>{quickStats.today}</Text>
                <Text style={[styles.statChipLabel, { color: todayOnly ? "rgba(255,255,255,0.85)" : colors.mutedForeground }]}>Today</Text>
              </TouchableOpacity>
              {user?.role !== "officer" && (
                <TouchableOpacity
                  style={[styles.statChip, { backgroundColor: mineOnly ? colors.secondary : colors.card, borderColor: mineOnly ? colors.secondary : colors.border }]}
                  onPress={() => setMineOnly(!mineOnly)}
                  activeOpacity={0.75}
                >
                  <Text style={[styles.statChipNum, { color: mineOnly ? colors.secondaryForeground : colors.text }]}>
                    {incidents.filter((i) => i.reportedBy === user?.id).length}
                  </Text>
                  <Text style={[styles.statChipLabel, { color: mineOnly ? colors.secondaryForeground : colors.mutedForeground }]}>Mine</Text>
                </TouchableOpacity>
              )}
              {quickStats.closed > 0 && (
                <TouchableOpacity
                  style={[styles.statChip, { backgroundColor: statusFilter === "closed" ? colors.success : colors.card, borderColor: statusFilter === "closed" ? colors.success : colors.border }]}
                  onPress={() => setStatusFilter(statusFilter === "closed" ? "all" : "closed")}
                  activeOpacity={0.75}
                >
                  <Text style={[styles.statChipNum, { color: statusFilter === "closed" ? "#1A1A2E" : colors.successText }]}>{quickStats.closed}</Text>
                  <Text style={[styles.statChipLabel, { color: statusFilter === "closed" ? "#1A1A2E" : colors.mutedForeground }]}>Closed</Text>
                </TouchableOpacity>
              )}
              {draftCount > 0 && (
                <TouchableOpacity
                  style={[styles.statChip, { backgroundColor: draftOnly ? colors.warning : colors.card, borderColor: draftOnly ? colors.warning : colors.border }]}
                  onPress={() => setDraftOnly(!draftOnly)}
                  activeOpacity={0.75}
                >
                  <Text style={[styles.statChipNum, { color: draftOnly ? "#1A1A2E" : colors.warningText }]}>{draftCount}</Text>
                  <Text style={[styles.statChipLabel, { color: draftOnly ? "#1A1A2E" : colors.mutedForeground }]}>Drafts</Text>
                </TouchableOpacity>
              )}
            </ScrollView>

            <View style={[styles.headerActionRow, { borderBottomColor: colors.border, backgroundColor: colors.background }]}>
              <View style={styles.headerActionsTop}>
                <TouchableOpacity style={[styles.filterSummaryBtn, { borderColor: activeFiltersCount > 0 ? colors.primary : colors.border, backgroundColor: activeFiltersCount > 0 ? colors.primary + "12" : colors.card }]} onPress={() => setLocationModalVisible(true)} activeOpacity={0.85}>
                  <Feather name="sliders" size={16} color={activeFiltersCount > 0 ? colors.tint : colors.text} />
                  <Text style={[styles.filterSummaryText, { color: activeFiltersCount > 0 ? colors.tint : colors.text }]}>{activeFiltersCount > 0 ? `${activeFiltersCount} filter${activeFiltersCount > 1 ? "s" : ""}` : "Filters"}</Text>
                </TouchableOpacity>
                {(activeFiltersCount > 0 || query.length > 0) && (
                  <TouchableOpacity
                    style={[styles.clearAllBtn, { borderColor: colors.border }]}
                    onPress={() => { setQuery(""); setStatusFilter("all"); setSeverityFilter("all"); setMineOnly(false); setTodayOnly(false); setDraftOnly(false); setSelectedStates([]); setSelectedLGAs([]); }}
                    activeOpacity={0.75}
                  >
                    <Feather name="x" size={14} color={colors.mutedForeground} />
                    <Text style={[styles.clearAllBtnText, { color: colors.mutedForeground }]}>Clear all</Text>
                  </TouchableOpacity>
                )}
              </View>
              {locationActive && (
                <View style={styles.locationSummaryRow}>
                  <Text style={[styles.locationSummaryText, { color: colors.mutedForeground }]}>
                    {selectedStates.length > 0 ? `State: ${selectedStates.join(", ")}` : "State: any"}
                    {selectedLGAs.length > 0 ? ` · LGA: ${selectedLGAs.join(", ")}` : ""}
                  </Text>
                  <TouchableOpacity onPress={() => { setSelectedStates([]); setSelectedLGAs([]); }} activeOpacity={0.8}>
                    <Text style={[styles.locationClearText, { color: colors.tint }]}>Clear</Text>
                  </TouchableOpacity>
                </View>
              )}
              <View style={styles.filterMetaRow}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Text style={[styles.filterMeta, { color: colors.mutedForeground }]}>
                    {filtered.length + filteredCitizenReports.length} of {incidents.length + citizenReports.length}
                    {filtered.reduce((s, i) => s + i.victims.length, 0) > 0 ? ` · ${filtered.reduce((s, i) => s + i.victims.length, 0)} victims` : ""}
                    {filtered.filter((i) => i.severity === "fatal" && i.status !== "closed").length > 0 ? ` · ` : ""}
                  </Text>
                  {filtered.filter((i) => i.severity === "fatal" && i.status !== "closed").length > 0 && (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 3, backgroundColor: colors.fatalLight, borderRadius: 99, paddingHorizontal: 7, paddingVertical: 2 }}>
                      <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: colors.fatal }} />
                      <Text style={{ fontSize: 11, fontFamily: "Inter_700Bold", color: colors.fatal }}>
                        {filtered.filter((i) => i.severity === "fatal" && i.status !== "closed").length} fatal open
                      </Text>
                    </View>
                  )}
                  {activeFiltersCount > 0 && (
                    <TouchableOpacity
                      onPress={() => {
                        setStatusFilter("all");
                        setSeverityFilter("all");
                        setMineOnly(false);
                        setTodayOnly(false);
                        setDraftOnly(false);
                        setSelectedStates([]);
                        setSelectedLGAs([]);
                      }}
                      style={[styles.resetBtn, { backgroundColor: colors.primary + "18", borderColor: colors.primary + "40" }]}
                    >
                      <Feather name="x" size={10} color={colors.tint} />
                      <Text style={[styles.resetBtnText, { color: colors.tint }]}>Reset ({activeFiltersCount})</Text>
                    </TouchableOpacity>
                  )}
                </View>
                <View style={styles.sortRow}>
                  {(["newest", "oldest", "severity"] as const).map((s) => (
                    <TouchableOpacity
                      key={s}
                      onPress={() => setSortBy(s)}
                      style={[styles.sortChip, { backgroundColor: sortBy === s ? colors.primary : colors.muted, borderColor: sortBy === s ? colors.primary : colors.border }]}
                      activeOpacity={0.75}
                    >
                      <Text style={[styles.sortChipText, { color: sortBy === s ? "#fff" : colors.mutedForeground }]}>
                        {s === "newest" ? "Newest" : s === "oldest" ? "Oldest" : "Severity"}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.presetRow}>
                <TouchableOpacity style={[styles.presetChip, { backgroundColor: mineOnly ? colors.primary + "18" : colors.card, borderColor: colors.border }]} onPress={() => setMineOnly((v) => !v)}>
                  <Text style={[styles.presetChipText, { color: colors.text }]}>{mineOnly ? "My cases ✓" : "My cases"}</Text>
                </TouchableOpacity>
                {draftCount > 0 && (
                  <TouchableOpacity style={[styles.presetChip, { backgroundColor: draftOnly ? colors.warning + "22" : colors.card, borderColor: draftOnly ? colors.warning : colors.border }]} onPress={() => setDraftOnly((v) => !v)}>
                    <Feather name="cloud-off" size={12} color={draftOnly ? colors.warningText : colors.mutedForeground} />
                    <Text style={[styles.presetChipText, { color: draftOnly ? colors.warningText : colors.text }]}>Drafts{draftCount > 0 ? ` (${draftCount})` : ""}</Text>
                  </TouchableOpacity>
                )}
              </ScrollView>
            </View>
            </View>
          {filteredCitizenReports.length > 0 ? (
            <View style={styles.citizenListSection}>
              <View style={styles.citizenListHeader}>
                <Text style={[styles.citizenListTitle, { color: colors.mutedForeground }]}>CITIZEN REPORTS</Text>
                <Text style={[styles.citizenListCount, { color: colors.tint }]}>{filteredCitizenReports.length}</Text>
              </View>
              {filteredCitizenReports.map((report) => (
                <CitizenReportCard
                  key={report.reference}
                  report={report}
                  colors={colors}
                  onAdvance={() => advanceCitizenReport(report)}
                  onOpen={() => router.push(`/citizen-report/${encodeURIComponent(report.reference)}` as any)}
                />
              ))}
            </View>
          ) : null}
          {!draftOnly && !mineOnly ? (
            <LoadMoreFooter
              button
              hasMore={citizenPages.hasMore}
              loading={citizenPages.loadingMore}
              failed={citizenPages.loadMoreFailed}
              onLoadMore={() => void citizenPages.loadMore()}
              color={colors.tint}
            />
          ) : null}
          </>
        }
        renderItem={({ item }) => <IncidentCard incident={item} />}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={colors.tint} />}
        ListEmptyComponent={<View style={styles.emptyState}><Feather name="map-pin" size={40} color={colors.mutedForeground} /><Text style={[styles.emptyTitle, { color: colors.text }]}>No cases found</Text></View>}
      />

      {draftOnly && myDraftIds.length > 0 && (
        <TouchableOpacity
          style={[styles.submitAllBanner, { backgroundColor: colors.warning, bottom: insets.bottom + (Platform.OS === "web" ? 34 : 90) }]}
          onPress={submitAllDrafts}
          activeOpacity={0.88}
        >
          <Feather name="send" size={16} color="#1A1A2E" />
          <Text style={[styles.submitAllText, { color: "#1A1A2E" }]}>Submit {myDraftIds.length} draft{myDraftIds.length > 1 ? "s" : ""}</Text>
          <Feather name="chevron-right" size={16} color="#1A1A2E" />
        </TouchableOpacity>
      )}

      <LocationFilterSheet
        visible={locationModalVisible}
        selectedStates={selectedStates}
        selectedLGAs={selectedLGAs}
        onApply={(states, lgas) => {
          setSelectedStates(states);
          setSelectedLGAs(lgas);
        }}
        onClose={() => setLocationModalVisible(false)}
      />
    </View>
  );
}

function CitizenReportCard({
  report,
  colors,
  onAdvance,
  onOpen,
}: {
  report: CitizenIncidentReceipt;
  colors: ReturnType<typeof useColors>;
  onAdvance: () => void;
  onOpen: () => void;
}) {
  const nextStatus = CITIZEN_STATUS_FLOW[report.status];
  const isHigh = report.emergencyLevel === "critical" || report.emergencyLevel === "high";
  const submittedAt = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(report.submittedAt));
  const latestTimeline = report.timeline?.[report.timeline.length - 1];

  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={`Open citizen report ${report.reference}`}
      onPress={onOpen}
      activeOpacity={0.85}
      style={[styles.citizenCard, { backgroundColor: colors.card, borderColor: isHigh ? colors.fatal + "55" : colors.border }]}
    >
      <View style={styles.citizenCardTop}>
        <View style={[styles.sourcePill, { backgroundColor: colors.tint + "14", borderColor: colors.tint + "35" }]}>
          <Feather name="user" size={11} color={colors.tint} />
          <Text style={[styles.sourcePillText, { color: colors.tint }]}>Citizen Report</Text>
        </View>
        <View style={[styles.statusPill, { backgroundColor: statusColor(report.status, colors) + "16" }]}>
          <Text style={[styles.statusPillText, { color: statusColor(report.status, colors) }]}>
            {formatCitizenIncidentStatus(report.status)}
          </Text>
        </View>
      </View>

      <Text style={[styles.citizenTitle, { color: colors.text }]}>
        {citizenTypeLabel(report.incidentType)}
      </Text>
      <Text style={[styles.citizenReference, { color: colors.mutedForeground }]}>
        {report.reference} · {submittedAt}
      </Text>
      <Text style={[styles.citizenDescription, { color: colors.text }]} numberOfLines={3}>
        {report.description}
      </Text>

      <View style={styles.citizenMetaRow}>
        <View style={[styles.metaChip, { backgroundColor: colors.muted }]}>
          <Feather name="map-pin" size={12} color={colors.mutedForeground} />
          <Text style={[styles.metaChipText, { color: colors.mutedForeground }]} numberOfLines={1}>
            {report.location}
          </Text>
        </View>
        <View style={[styles.metaChip, { backgroundColor: isHigh ? colors.fatal + "12" : colors.muted }]}>
          <Feather name="alert-circle" size={12} color={isHigh ? colors.fatal : colors.mutedForeground} />
          <Text style={[styles.metaChipText, { color: isHigh ? colors.fatal : colors.mutedForeground }]}>
            {report.emergencyLevel.charAt(0).toUpperCase() + report.emergencyLevel.slice(1)}
          </Text>
        </View>
      </View>

      {report.vehicleRegistration ? (
        <View style={[styles.vehicleRow, { borderColor: colors.border }]}>
          <Feather name="truck" size={13} color={colors.tint} />
          <Text style={[styles.vehicleText, { color: colors.text }]}>{report.vehicleRegistration}</Text>
        </View>
      ) : null}

      {latestTimeline ? (
        <Text style={[styles.timelineHint, { color: colors.mutedForeground }]}>
          Latest: {latestTimeline.action}
          {latestTimeline.action.includes(latestTimeline.by) ? "" : ` by ${latestTimeline.by}`}
        </Text>
      ) : null}

      {nextStatus ? (
        <TouchableOpacity style={[styles.advanceBtn, { backgroundColor: colors.primary }]} onPress={onAdvance} activeOpacity={0.85}>
          <Feather name="arrow-right-circle" size={15} color="#fff" />
          <Text style={styles.advanceBtnText}>Mark {formatCitizenIncidentStatus(nextStatus)}</Text>
        </TouchableOpacity>
      ) : report.status === "rejected" ? (
        <View style={[styles.resolvedBanner, { backgroundColor: colors.muted }]}>
          <Feather name="x-circle" size={14} color={colors.mutedForeground} />
          <Text style={[styles.resolvedText, { color: colors.mutedForeground }]}>Rejected citizen report</Text>
        </View>
      ) : (
        <View style={[styles.resolvedBanner, { backgroundColor: colors.successLight }]}>
          <Feather name="check-circle" size={14} color={colors.successText} />
          <Text style={[styles.resolvedText, { color: colors.successText }]}>Resolved citizen report</Text>
        </View>
      )}
    </TouchableOpacity>
  );
}

function statusColor(status: CitizenIncidentStatus, colors: ReturnType<typeof useColors>) {
  if (status === "submitted") return colors.warningText;
  if (status === "triaged") return colors.tint;
  if (status === "assigned") return colors.secondaryText;
  if (status === "in_progress") return "#7C3AED";
  if (status === "rejected") return colors.mutedForeground;
  return colors.successText;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 14,
    borderBottomWidth: 1,
  },
  headerTitleRow: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 10 },
  headerText: { flex: 1, marginRight: 12 },
  headerTitle: { fontSize: 22, fontFamily: "Inter_700Bold" },
  headerSubtitle: { marginTop: 4, fontSize: 12, fontFamily: "Inter_400Regular", lineHeight: 16 },
  searchBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    height: 42,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    paddingVertical: 0,
  },
  headerActionRow: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 10,
    gap: 10,
    borderBottomWidth: 1,
  },
  headerActionsTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
  },
  headerBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 14,
    height: 38,
    borderRadius: 20,
  },
  headerBtnText: { fontFamily: "Inter_600SemiBold", fontSize: 13 },
  clearAllBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    height: 38,
    borderRadius: 20,
    borderWidth: 1,
  },
  clearAllBtnText: { fontSize: 12, fontFamily: "Inter_600SemiBold" },
  filterSummaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    height: 40,
    borderRadius: 14,
    borderWidth: 1,
  },
  filterSummaryText: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  locationSummaryRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    flexWrap: "wrap",
  },
  locationSummaryText: { flex: 1, minWidth: 0, fontSize: 12, fontFamily: "Inter_500Medium" },
  locationClearText: { fontSize: 12, fontFamily: "Inter_700Bold" },
  filterMeta: { fontSize: 12, fontFamily: "Inter_500Medium" },
  filterMetaRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", rowGap: 8, paddingVertical: 4 },
  sortRow: { flexDirection: "row", gap: 5 },
  sortChip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, minHeight: 44, justifyContent: "center" },
  sortChipText: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  resetBtn: { flexDirection: "row", alignItems: "center", gap: 3, borderWidth: 1, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 3 },
  resetBtnText: { fontSize: 11, fontFamily: "Inter_600SemiBold" },
  presetRow: { paddingHorizontal: 0, paddingTop: 2, paddingBottom: 2, gap: 8 },
  presetChip: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    height: 36,
    marginRight: 8,
  },
  presetChipText: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  list: { padding: 16 },
  listTop: { marginHorizontal: -16, marginTop: -16, marginBottom: 12 },
  emptyList: { flexGrow: 1 },
  emptyState: { alignItems: "center", justifyContent: "center", paddingTop: 80 },
  emptyTitle: { marginTop: 10, fontSize: 16, fontFamily: "Inter_700Bold" },
  citizenListSection: { gap: 10, marginBottom: 12 },
  citizenListHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  citizenListTitle: { fontSize: 12, fontFamily: "Inter_700Bold" },
  citizenListCount: { fontSize: 12, fontFamily: "Inter_700Bold" },
  citizenCard: { borderWidth: 1, borderRadius: 18, padding: 14, gap: 10 },
  citizenCardTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  sourcePill: { flexDirection: "row", alignItems: "center", gap: 5, borderWidth: 1, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 5 },
  sourcePillText: { fontSize: 11, fontFamily: "Inter_700Bold" },
  statusPill: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 },
  statusPillText: { fontSize: 11, fontFamily: "Inter_700Bold" },
  citizenTitle: { fontSize: 16, fontFamily: "Inter_700Bold" },
  citizenReference: { fontSize: 12, fontFamily: "Inter_600SemiBold" },
  citizenDescription: { fontSize: 13, fontFamily: "Inter_400Regular", lineHeight: 19 },
  citizenMetaRow: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  metaChip: { flexDirection: "row", alignItems: "center", gap: 5, borderRadius: 10, paddingHorizontal: 9, paddingVertical: 6, maxWidth: "100%" },
  metaChipText: { fontSize: 11, fontFamily: "Inter_600SemiBold", maxWidth: 210 },
  vehicleRow: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 7, flexDirection: "row", alignItems: "center", gap: 7, alignSelf: "flex-start" },
  vehicleText: { fontSize: 12, fontFamily: "Inter_700Bold" },
  timelineHint: { fontSize: 11, fontFamily: "Inter_500Medium", lineHeight: 16 },
  advanceBtn: { minHeight: 42, borderRadius: 12, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  advanceBtnText: { color: "#fff", fontSize: 13, fontFamily: "Inter_700Bold" },
  resolvedBanner: { minHeight: 38, borderRadius: 12, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  resolvedText: { fontSize: 12, fontFamily: "Inter_700Bold" },
  // LocationFilterSheet styles
  clearBtn: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  gpsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginHorizontal: 16,
    marginTop: 12,
    marginBottom: 4,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
  },
  gpsTitle: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  gpsMsg: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 2 },
  gpsBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
  },
  gpsBtnText: { color: "#fff", fontSize: 12, fontFamily: "Inter_700Bold" },
  section: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 8 },
  sectionHeader: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 10 },
  sectionTitle: { fontSize: 14, fontFamily: "Inter_700Bold" },
  sectionHint: { fontSize: 12, fontFamily: "Inter_400Regular", marginBottom: 8 },
  badgesRow: { marginBottom: 10, flexGrow: 0 },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    marginRight: 8,
  },
  badgeText: { color: "#fff", fontSize: 12, fontFamily: "Inter_600SemiBold" },
  picker: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 12,
  },
  pickerText: { flex: 1, fontSize: 14, fontFamily: "Inter_500Medium" },
  chipGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  chipText: { fontSize: 12, fontFamily: "Inter_500Medium" },
  quickRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 12 },
  quickLabel: { fontSize: 12, fontFamily: "Inter_500Medium" },
  quickChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
  },
  quickChipText: { fontSize: 12, fontFamily: "Inter_600SemiBold" },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 12,
    borderTopWidth: 1,
  },
  footerHint: { flex: 1, fontSize: 12, fontFamily: "Inter_500Medium" },
  applyBtn: { paddingHorizontal: 28, paddingVertical: 13, borderRadius: 14 },
  applyBtnText: { color: "#fff", fontSize: 14, fontFamily: "Inter_700Bold" },
  // Horizontal scrollers stretch to fill spare height unless told not to.
  statsStrip: { flexGrow: 0, flexShrink: 0 },
  statsStripContent: { paddingHorizontal: 14, paddingVertical: 10, gap: 8, flexDirection: "row" },
  statChip: { alignItems: "center", justifyContent: "center", paddingHorizontal: 16, paddingVertical: 8, borderRadius: 14, borderWidth: 1, minWidth: 64 },
  statChipNum: { fontSize: 18, fontFamily: "Inter_700Bold", lineHeight: 20 },
  statChipLabel: { fontSize: 12, fontFamily: "Inter_500Medium", marginTop: 2 },
  submitAllBanner: {
    position: "absolute",
    left: 16,
    right: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 14,
    borderRadius: 16,
    boxShadow: "0 4px 16px rgba(0,0,0,0.18)",
  },
  submitAllText: { fontSize: 15, fontFamily: "Inter_700Bold", flex: 1, textAlign: "center" },
});
