import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { Redirect, useRouter } from "expo-router";
import React, { useMemo, useState } from "react";
import {
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { downloadGuide } from "@/services/userGuides";
import { routeForUser, useAuth } from "@/context/AuthContext";
import { useAgency } from "@/context/AgencyContext";
import { AgencyEmblem, AgencyEmblemId } from "@/components/AgencyEmblem";

// Ordered citizen-first. The two `primary` actions (report, emergency) are
// drawn as large filled tiles; the rest follow in a two-column grid.
// `color` tints a tile's border and icon background; `tint` is a lighter shade
// of it for the icon itself, which must stand out on the dark screen.
const GUIDE_ROUTE = "guide:citizen";

const PUBLIC_ACTIONS = [
  {
    icon: "edit-3" as const,
    label: "Report Incident",
    route: "/report-incident",
    color: "#0F4C81",
    primary: true,
  },
  {
    icon: "life-buoy" as const,
    label: "Emergency Help",
    route: "/emergency",
    color: "#C0392B",
    primary: true,
  },
  {
    icon: "search" as const,
    label: "Track Report",
    route: "/track-report",
    color: "#2E7D52",
    tint: "#5FCB93",
  },
  {
    icon: "alert-triangle" as const,
    label: "Report Stolen Vehicle",
    route: "/report-theft",
    color: "#C0392B",
    tint: "#F1786B",
  },
  {
    icon: "radio" as const,
    label: "Stolen Vehicle Alerts",
    route: "/theft-alerts",
    color: "#8B4513",
    tint: "#E0956A",
  },
  {
    icon: "shield-off" as const,
    label: "Report an Officer",
    route: "/report-officer",
    color: "#5B4B8A",
    tint: "#A99BE0",
  },
  {
    icon: "navigation" as const,
    label: "Road Alerts",
    route: "/road-alerts",
    color: "#B25E00",
    tint: "#F5A040",
  },
  {
    icon: "calendar" as const,
    label: "Renewal Reminders",
    route: "/renewals",
    color: "#0B7A3B",
    tint: "#4FCB85",
  },
  {
    icon: "book-open" as const,
    label: "E-Learning",
    route: "/training",
    color: "#7A5C00",
    tint: "#E5B94A",
  },
  {
    icon: "message-circle" as const,
    label: "Ask Assistant",
    route: "/assistant",
    color: "#0F4C81",
    tint: "#6FB1EA",
  },
  {
    icon: "bell" as const,
    label: "Notifications",
    route: "/notifications",
    color: "#0F4C81",
    tint: "#6FB1EA",
  },
  {
    // Not a screen: downloads the citizens' user guide (PDF).
    icon: "file-text" as const,
    label: "User Guide",
    route: GUIDE_ROUTE,
    color: "#1B5E3B",
    tint: "#5FD08F",
  },
];

export default function AgencySelectScreen() {
  const { user, isLoading } = useAuth();
  const { agencies, selectAgency } = useAgency();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  // On the narrowest phones a label beside its icon does not fit half the
  // width ("Notifications"), so the icon goes above it instead.
  const narrow = useWindowDimensions().width < 360;
  const [agencyQuery, setAgencyQuery] = useState("");
  const [selectedAgencyId, setSelectedAgencyId] = useState<string>("frsc");

  const activeAgencies = useMemo(() => agencies.filter((agency) => agency.isActive !== false), [agencies]);
  const filteredAgencies = useMemo(() => {
    const q = agencyQuery.trim().toLowerCase();
    if (!q) return activeAgencies;
    return activeAgencies.filter((agency) =>
      `${agency.shortName} ${agency.name} ${agency.fullName} ${agency.description} ${agency.badgePrefix}`
        .toLowerCase()
        .includes(q),
    );
  }, [activeAgencies, agencyQuery]);

  const activeAgency =
    activeAgencies.find((agency) => agency.id === selectedAgencyId) ??
    filteredAgencies[0] ??
    activeAgencies[0];

  if (isLoading) return null;

  // Redirect logged-in users straight to their agency interface
  if (user) {
    return <Redirect href={routeForUser(user) as any} />;
  }

  async function handleAgencySignIn(id: string) {
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    await selectAgency(id);
    router.push("/login");
  }

  async function handleSelectAgency(id: string) {
    await Haptics.selectionAsync();
    setSelectedAgencyId(id);
  }

  async function handlePublic(route: string) {
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (route === GUIDE_ROUTE) void downloadGuide("citizen");
    else router.push(route as any);
  }

  return (
    <View style={[styles.root, { backgroundColor: "#0A1628" }]}>
      <StatusBar barStyle="light-content" />
      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Header */}
        <View style={styles.header}>
          <View style={styles.platformIconWrap}>
            <Feather name="shield" size={28} color="#fff" />
          </View>
          <Text style={styles.appName}>Safety & Security</Text>
          <Text style={styles.appSub}>
            Report incidents, get emergency help, check alerts
          </Text>
        </View>

        {/* Public access first: citizens reporting an emergency are the most
            time-critical users and must not scroll past the agency list. */}
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionLabel}>FOR THE PUBLIC · NO SIGN-IN NEEDED</Text>
        </View>
        <View style={styles.publicRow}>
          {PUBLIC_ACTIONS.map((a) => "primary" in a ? (
            <TouchableOpacity
              accessibilityRole="button"
              key={a.route}
              style={[styles.primaryBtn, { backgroundColor: a.color }]}
              onPress={() => handlePublic(a.route)}
              activeOpacity={0.85}
            >
              <Feather name={a.icon} size={24} color="#fff" />
              <Text style={styles.primaryLabel}>{a.label}</Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              accessibilityRole="button"
              key={a.route}
              style={[styles.publicBtn, narrow && styles.publicBtnNarrow, { borderColor: a.color + "55" }]}
              onPress={() => handlePublic(a.route)}
              activeOpacity={0.85}
            >
              <View
                style={[styles.publicIcon, { backgroundColor: a.color + "22" }]}
              >
                <Feather name={a.icon} size={18} color={a.tint} />
              </View>
              <Text style={[styles.publicLabel, { color: "#e8e8e8" }]}>
                {a.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* Divider */}
        <View style={styles.dividerRow}>
          <View style={styles.dividerLine} />
          <Text style={styles.dividerText}>AGENCY SIGN IN</Text>
          <View style={styles.dividerLine} />
        </View>

        {/* Agency Login */}
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionLabel}>SELECT YOUR AGENCY</Text>
        </View>
        <View style={styles.agencySelector}>
          {/* Search only earns its space once the list is long. */}
          {activeAgencies.length > 5 ? (
          <View style={styles.agencySearch}>
            <Feather name="search" size={16} color="rgba(255,255,255,0.55)" />
            <TextInput
              value={agencyQuery}
              onChangeText={setAgencyQuery}
              placeholder="Search agency, role, mandate..."
              placeholderTextColor="rgba(255,255,255,0.45)"
              style={styles.agencySearchInput}
              autoCorrect={false}
            />
            {agencyQuery ? (
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Clear" onPress={() => setAgencyQuery("")}>
                <Feather name="x" size={16} color="rgba(255,255,255,0.55)" />
              </TouchableOpacity>
            ) : null}
          </View>
          ) : null}

          <View style={styles.agencyList}>
            {filteredAgencies.map((agency) => {
              const active = activeAgency?.id === agency.id;
              return (
                <TouchableOpacity
                  key={agency.id}
                  style={[
                    styles.agencyRow,
                    {
                      borderColor: active ? agency.primaryColor : "rgba(255,255,255,0.1)",
                      backgroundColor: active ? agency.primaryColor + "26" : "rgba(255,255,255,0.055)",
                    },
                  ]}
                  onPress={() => handleSelectAgency(agency.id)}
                  activeOpacity={0.86}
                >
                  <AgencyEmblem agency={agency.id as AgencyEmblemId} size={38} color={agency.primaryColor} label={agency.shortName} />
                  <View style={styles.agencyRowText}>
                    <Text style={styles.agencyShort}>{agency.shortName}</Text>
                    <Text style={styles.agencyFull} numberOfLines={2}>{agency.fullName}</Text>
                  </View>
                  {active ? (
                    <View style={[styles.selectedDot, { backgroundColor: agency.primaryColor }]}>
                      <Feather name="check" size={13} color="#fff" />
                    </View>
                  ) : (
                    <View style={styles.unselectedRing} />
                  )}
                </TouchableOpacity>
              );
            })}
            {filteredAgencies.length === 0 && (
              <View style={styles.emptyAgency}>
                <Feather name="search" size={18} color="rgba(255,255,255,0.45)" />
                <Text style={styles.emptyAgencyText}>No agency matches your search.</Text>
              </View>
            )}
          </View>

          {activeAgency ? (
            <View style={[styles.selectedAgencyPanel, { borderColor: activeAgency.primaryColor + "66" }]}>
              <Text style={styles.selectedAgencyDesc}>{activeAgency.description}</Text>
              <TouchableOpacity
                style={[styles.agencyLoginBtn, { backgroundColor: activeAgency.primaryColor }]}
                onPress={() => handleAgencySignIn(activeAgency.id)}
                activeOpacity={0.88}
              >
                <Text style={styles.agencyLoginText}>Officer Sign In</Text>
                <Feather name="arrow-right" size={15} color="#fff" />
              </TouchableOpacity>
            </View>
          ) : null}
        </View>

        <Text style={styles.footer}>
          Official Field Operations System
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { paddingHorizontal: 20 },
  header: { alignItems: "center", marginBottom: 20 },
  platformIconWrap: {
    width: 56,
    height: 56,
    borderRadius: 16,
    marginBottom: 10,
    backgroundColor: "rgba(255,255,255,0.12)",
    alignItems: "center",
    justifyContent: "center",
  },
  appName: {
    fontSize: 22,
    fontFamily: "Inter_700Bold",
    color: "#fff",
    textAlign: "center",
  },
  appSub: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: "rgba(255,255,255,0.55)",
    marginTop: 4,
    textAlign: "center",
  },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  sectionLabel: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: "rgba(255,255,255,0.7)",
    letterSpacing: 1.5,
  },
  agencySelector: {
    gap: 12,
    marginBottom: 28,
  },
  agencySearch: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 46,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
    borderRadius: 14,
    backgroundColor: "rgba(255,255,255,0.065)",
    paddingHorizontal: 13,
  },
  agencySearchInput: {
    flex: 1,
    color: "#fff",
    fontSize: 14,
    fontFamily: "Inter_500Medium",
  },
  agencyList: { gap: 8 },
  agencyRow: {
    minHeight: 64,
    borderWidth: 1,
    borderRadius: 16,
    padding: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  agencyRowText: { flex: 1, minWidth: 0 },
  agencyShort: { fontSize: 17, fontFamily: "Inter_700Bold", color: "#fff" },
  agencyFull: {
    fontSize: 14,
    fontFamily: "Inter_500Medium",
    color: "rgba(255,255,255,0.75)",
    marginTop: 1,
  },
  // Same size as the selected tick, so nothing shifts when the choice changes.
  unselectedRing: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: "rgba(255,255,255,0.45)",
  },
  selectedDot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyAgency: {
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.1)",
    borderRadius: 14,
    padding: 14,
    alignItems: "center",
    gap: 8,
    backgroundColor: "rgba(255,255,255,0.04)",
  },
  emptyAgencyText: { color: "rgba(255,255,255,0.58)", fontSize: 13, fontFamily: "Inter_500Medium" },
  selectedAgencyPanel: {
    borderWidth: 1,
    borderRadius: 18,
    padding: 14,
    gap: 12,
    backgroundColor: "rgba(255,255,255,0.075)",
  },
  selectedAgencyDesc: {
    fontSize: 14,
    fontFamily: "Inter_500Medium",
    color: "rgba(255,255,255,0.8)",
    lineHeight: 20,
  },
  agencyLoginBtn: {
    minHeight: 46,
    borderRadius: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  agencyLoginText: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: "#fff",
  },
  dividerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 16,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: "rgba(255,255,255,0.12)",
  },
  dividerText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: "rgba(255,255,255,0.7)",
    letterSpacing: 1,
  },
  // Two tiles a row, so all ten actions fit on one phone screen.
  publicRow: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginBottom: 24 },
  publicBtn: {
    flexBasis: "47%",
    flexGrow: 1,
    minHeight: 58,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "rgba(255,255,255,0.06)",
    borderWidth: 1,
    borderRadius: 14,
    padding: 10,
  },
  primaryBtn: {
    flexBasis: "47%",
    flexGrow: 1,
    minHeight: 92,
    borderRadius: 16,
    padding: 14,
    justifyContent: "space-between",
  },
  primaryLabel: { fontSize: 15, lineHeight: 19, fontFamily: "Inter_700Bold", color: "#fff" },
  publicBtnNarrow: { flexDirection: "column", alignItems: "flex-start" },
  publicIcon: {
    width: 30,
    height: 30,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  publicLabel: { flex: 1, fontSize: 14, lineHeight: 18, fontFamily: "Inter_500Medium" },
  footer: {
    textAlign: "center",
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "rgba(255,255,255,0.7)",
  },
});
