import { Feather } from "@expo/vector-icons";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useMemo, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { LoadMoreFooter } from "@/components/LoadMoreFooter";
import { ScreenHeader } from "@/components/ScreenHeader";
import { useAgency, useAgencyBrand } from "@/context/AgencyContext";
import { useBrandText } from "@/hooks/useBrandText";
import { useColors } from "@/hooks/useColors";
import { usePagedList } from "@/hooks/usePagedList";
import {
  AuditEvent,
  AuditSeverity,
  getAuditMetrics,
} from "@/services/auditLogService";
import { listAuditEventsPage } from "@/services/auditRepository";

type SeverityFilter = "all" | AuditSeverity;
type AgencyFilter = string;

const SEVERITIES: SeverityFilter[] = ["all", "critical", "warning", "info"];
/** Severity colour for the icon and the word, readable in both themes. */
function severityColor(severity: AuditSeverity, colors: ReturnType<typeof useColors>, infoColor: string) {
  if (severity === "critical") return colors.fatal;
  if (severity === "warning") return colors.secondaryText;
  return infoColor;
}

export default function AdminAuditScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { primary: ADMIN } = useAgencyBrand("admin", { primary: "#344054" });
  const [localMetrics, setLocalMetrics] = useState({ total: 0, last24h: 0, warnings: 0, critical: 0 });
  const [severity, setSeverity] = useState<SeverityFilter>("all");
  const [agency, setAgency] = useState<AgencyFilter>("all");
  // Switched-off agencies are not offered; "admin" covers the platform's own events.
  const { agencies } = useAgency();
  const agencyFilters = useMemo(
    () => ["all", ...agencies.filter((a) => a.id !== "admin" && a.isActive !== false).map((a) => a.id), "admin"],
    [agencies],
  );
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const adminText = useBrandText(ADMIN);

  // The trail is read page by page; Load More at the end adds the next page.
  const fetchPage = useCallback((cursor?: string) => listAuditEventsPage({ severity, agency, query }, cursor), [agency, query, severity]);
  const pages = usePagedList(fetchPage);
  const events = pages.items;
  const reload = pages.reload;

  const load = useCallback(async () => {
    const [, nextLocal] = await Promise.all([reload(), getAuditMetrics()]);
    setLocalMetrics(nextLocal);
  }, [reload]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  async function handleRefresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  // Metrics count the events on screen (the server's trail when signed in to
  // one); the device's own log stands in while there are none.
  const metrics = useMemo(() => {
    if (events.length === 0) return localMetrics;
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    return {
      total: events.length,
      last24h: events.filter((e) => new Date(e.createdAt).getTime() >= dayAgo).length,
      warnings: events.filter((e) => e.severity === "warning").length,
      critical: events.filter((e) => e.severity === "critical").length,
    };
  }, [events, localMetrics]);

  const visibleEvents = events;

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
    <ScreenHeader
      title="Audit Log"
      subtitle="Sign-ins, report changes and admin actions."
      color={ADMIN}
      onBack={() => (router.canGoBack() ? router.back() : router.replace("/(admin)/profile" as any))}
    />
    <ScrollView
      style={styles.root}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={colors.mutedForeground} />}
      contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom: insets.bottom + 110 }}>
      <View style={styles.metrics}>
        <Metric label="Total" value={metrics.total} color={colors.text} />
        <Metric label="Last 24 Hours" value={metrics.last24h} color={colors.text} />
        <Metric label="Warnings" value={metrics.warnings} color={colors.secondaryText} />
        <Metric label="Critical" value={metrics.critical} color={colors.fatal} />
      </View>

      <View style={[styles.searchBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Feather name="search" size={16} color={colors.mutedForeground} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search actor, reference, action..."
          placeholderTextColor={colors.mutedForeground}
          style={[styles.searchInput, { color: colors.text }]}
          onSubmitEditing={load}
        />
      </View>

      <FilterRow values={SEVERITIES} active={severity} setActive={setSeverity} label={severityLabel} />
      <FilterRow values={agencyFilters} active={agency} setActive={setAgency} label={agencyLabel} />

      <View style={styles.listHeader}>
        <Text style={[styles.listTitle, { color: colors.text }]}>Events</Text>
        <Text style={[styles.count, { color: colors.mutedForeground }]}>{visibleEvents.length}</Text>
      </View>

      {visibleEvents.map((event) => <AuditCard key={event.id} event={event} />)}
      {visibleEvents.length === 0 ? (
        <View style={[styles.empty, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Feather name="shield" size={30} color={colors.mutedForeground} />
          <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>No audit events match this filter.</Text>
        </View>
      ) : null}
      <LoadMoreFooter
        button
        hasMore={pages.hasMore}
        loading={pages.loadingMore}
        failed={pages.loadMoreFailed}
        onLoadMore={() => void pages.loadMore()}
        color={adminText}
      />
    </ScrollView>
    </View>
  );
}

function Metric({ label, value, color }: { label: string; value: number; color: string }) {
  const colors = useColors();
  return (
    <View style={[styles.metric, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <Text style={[styles.metricValue, { color }]}>{value}</Text>
      <Text style={[styles.metricLabel, { color: colors.mutedForeground }]}>{label}</Text>
    </View>
  );
}

function FilterRow<T extends string>({
  values,
  active,
  setActive,
  label,
}: {
  values: T[];
  active: T;
  setActive: (value: T) => void;
  label: (value: T) => string;
}) {
  const colors = useColors();
  const { primary: ADMIN } = useAgencyBrand("admin", { primary: "#344054" });
  // The outline marks the selected filter on the dark theme too.
  const adminText = useBrandText(ADMIN);
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
      {values.map((value) => {
        const selected = active === value;
        return (
          <TouchableOpacity key={value} onPress={() => setActive(value)} style={[styles.filter, { backgroundColor: selected ? ADMIN : colors.card, borderColor: selected ? adminText : colors.border }]}>
            <Text style={[styles.filterText, { color: selected ? "#fff" : colors.text }]}>{label(value)}</Text>
          </TouchableOpacity>
        );
      })}
    </ScrollView>
  );
}

function AuditCard({ event }: { event: AuditEvent }) {
  const colors = useColors();
  const { primary: ADMIN } = useAgencyBrand("admin", { primary: "#344054" });
  const adminText = useBrandText(ADMIN);
  const sevColor = severityColor(event.severity, colors, adminText);
  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={[styles.icon, { backgroundColor: sevColor + "16" }]}>
        <Feather name={iconForType(event.type)} size={17} color={sevColor} />
      </View>
      <View style={{ flex: 1 }}>
        <View style={styles.cardTop}>
          <Text style={[styles.eventTitle, { color: colors.text }]}>{event.title}</Text>
          <Text style={[styles.severity, { color: event.severity === "info" ? colors.mutedForeground : sevColor }]}>
            {event.severity.charAt(0).toUpperCase() + event.severity.slice(1)}
          </Text>
        </View>
        <Text style={[styles.eventText, { color: colors.mutedForeground }]}>{event.detail}</Text>
        <Text style={[styles.eventMeta, { color: colors.mutedForeground }]}>
          {event.actor.name}
          {event.actor.agency ? ` · ${agencyLabel(event.actor.agency as AgencyFilter)}` : ""}
          {event.reportReference ? ` · ${event.reportReference}` : ""}
          {` · ${new Date(event.createdAt).toLocaleString("en-NG", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" })}`}
        </Text>
      </View>
    </View>
  );
}

function severityLabel(value: SeverityFilter) {
  return value === "all" ? "All Levels" : value.charAt(0).toUpperCase() + value.slice(1);
}

function agencyLabel(value: AgencyFilter | string) {
  const labels: Record<string, string> = {
    all: "All Agencies",
    frsc: "FRSC",
    police: "Police",
    vio: "VIO",
    civil_defence: "NSCDC",
    admin: "Admin",
    citizen: "Citizen",
  };
  return labels[value] ?? value;
}

function iconForType(type: AuditEvent["type"]): keyof typeof Feather.glyphMap {
  if (type.startsWith("auth.")) return "log-in";
  if (type.startsWith("user.")) return "user-check";
  if (type.startsWith("agency.")) return "shield";
  if (type.startsWith("notification.")) return "bell";
  return "activity";
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  metrics: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 },
  metric: { width: "48.5%", borderWidth: 1, borderRadius: 14, padding: 12 },
  metricValue: { fontSize: 22, fontFamily: "Inter_700Bold" },
  metricLabel: { fontSize: 12, fontFamily: "Inter_600SemiBold", marginTop: 2 },
  searchBox: { minHeight: 48, borderWidth: 1, borderRadius: 14, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, marginBottom: 8 },
  searchInput: { flex: 1, fontSize: 14, fontFamily: "Inter_500Medium" },
  filters: { gap: 8, paddingVertical: 4 },
  filter: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8, minHeight: 44, justifyContent: "center" },
  filterText: { fontSize: 12, fontFamily: "Inter_700Bold" },
  listHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 12, marginBottom: 10 },
  listTitle: { fontSize: 16, fontFamily: "Inter_700Bold" },
  count: { fontSize: 12, fontFamily: "Inter_700Bold" },
  card: { borderWidth: 1, borderRadius: 16, padding: 14, marginBottom: 10, flexDirection: "row", gap: 12 },
  icon: { width: 38, height: 38, borderRadius: 13, alignItems: "center", justifyContent: "center" },
  cardTop: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  eventTitle: { flex: 1, fontSize: 14, fontFamily: "Inter_700Bold" },
  severity: { fontSize: 12, fontFamily: "Inter_700Bold" },
  eventText: { fontSize: 12, fontFamily: "Inter_500Medium", marginTop: 4, lineHeight: 17 },
  eventMeta: { fontSize: 12, fontFamily: "Inter_600SemiBold", marginTop: 8, lineHeight: 16 },
  empty: { borderWidth: 1, borderRadius: 16, padding: 22, alignItems: "center", gap: 9 },
  emptyText: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
});
