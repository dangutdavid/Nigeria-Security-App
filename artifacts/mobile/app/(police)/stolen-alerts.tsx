import { Feather } from "@expo/vector-icons";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useMemo, useState } from "react";
import {
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheftReports, formatMinutesAgo, getAlertRadiusKm } from "@/context/TheftReportContext";
import { useBrandText } from "@/hooks/useBrandText";
import { useColors } from "@/hooks/useColors";
import {
  CitizenIncidentReceipt,
  formatCitizenIncidentStatus,
} from "@/services/citizenIncidentApi";
import {
  listReportsByAgency,
  updateReportStatus as updateCitizenReportStatus,
} from "@/services/reportRepository";
import { useAuth } from "@/context/AuthContext";
import { confirmAction, notify } from "@/utils/confirm";

const PRIMARY = "#1A3A6C";

export default function PoliceStolenAlertsScreen() {
  const colors = useColors();
  const BRAND_TEXT = useBrandText(PRIMARY);
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user } = useAuth();
  const { reports: theftReports, updateReportStatus, confirmReport } = useTheftReports();

  /** Runs a registry change and tells the officer if it did not go through. */
  async function saved(change: Promise<boolean>) {
    if (!(await change)) notify("Not saved", "The report could not be updated. Check your connection and try again.");
  }
  const [citizenAlerts, setCitizenAlerts] = useState<CitizenIncidentReceipt[]>([]);

  const loadCitizenAlerts = useCallback(async () => {
    const reports = await listReportsByAgency("police");
    setCitizenAlerts(reports.filter((r) => r.incidentType === "vehicle_theft" || r.incidentType === "missing_vehicle_alert"));
  }, []);

  useFocusEffect(useCallback(() => { void loadCitizenAlerts(); }, [loadCitizenAlerts]));

  const active = [...theftReports]
    .filter((r) => r.status === "active")
    .sort((a, b) => new Date(b.reportedAt).getTime() - new Date(a.reportedAt).getTime());

  const activeCitizenAlerts = useMemo(
    () => citizenAlerts.filter((r) => r.status !== "resolved" && r.status !== "closed").sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime()),
    [citizenAlerts],
  );

  async function triageCitizenAlert(report: CitizenIncidentReceipt) {
    if (report.status !== "submitted") return;
    await updateCitizenReportStatus({
      reference: report.reference,
      status: "triaged",
      actorName: user?.name ?? "Police",
      actorAgencyLabel: "Police",
    });
    await loadCitizenAlerts();
  }

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <View style={[styles.header, { paddingTop: insets.top + 12, backgroundColor: PRIMARY }]}>
        <Text style={styles.headerTitle}>Stolen Vehicle Alerts</Text>
        <Text style={styles.headerSub}>{active.length + activeCitizenAlerts.length} active report{active.length + activeCitizenAlerts.length !== 1 ? "s" : ""} — nationwide</Text>
      </View>

      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 100 }]} showsVerticalScrollIndicator={false}>
        <TouchableOpacity
          style={[styles.mapLink, { backgroundColor: "#C0392B12", borderColor: "#C0392B30" }]}
          onPress={() => router.push("/theft-alerts" as any)}
          activeOpacity={0.85}
        >
          <Feather name="map-pin" size={16} color={colors.fatal} />
          <Text style={[styles.mapLinkText, { color: colors.fatal }]}>View on Map with Location-Based Radius Alerts</Text>
          <Feather name="arrow-right" size={14} color={colors.fatal} />
        </TouchableOpacity>

        {activeCitizenAlerts.map((report) => (
          <View key={report.reference} style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={styles.cardHeader}>
              <View style={[styles.plateBadge, { backgroundColor: "#FFF8DC", borderColor: "#DAA520" }]}>
                <Text style={styles.plateText}>{report.vehicleRegistration ?? "No Plate"}</Text>
              </View>
              <View style={[styles.radiusBadge, { backgroundColor: PRIMARY + "18" }]}>
                <Feather name="user" size={12} color={BRAND_TEXT} />
                <Text style={[styles.radiusText, { color: BRAND_TEXT }]}>Citizen Report</Text>
              </View>
              <Text style={[styles.timeText, { color: colors.mutedForeground }]}>{formatMinutesAgo(report.submittedAt)}</Text>
            </View>
            <Text style={[styles.vehicleDesc, { color: colors.text }]}>{report.reference} · {formatCitizenIncidentStatus(report.status)}</Text>
            <Text style={[styles.locationText, { color: colors.mutedForeground }]}>
              <Feather name="map-pin" size={12} color={colors.mutedForeground} /> {report.location}
            </Text>
            <Text style={[styles.descText, { color: colors.mutedForeground }]} numberOfLines={2}>{report.description}</Text>
            {report.status === "submitted" && (
              <View style={styles.actions}>
                <TouchableOpacity
                  style={[styles.actionBtn, { backgroundColor: PRIMARY + "12", borderColor: BRAND_TEXT + "33" }]}
                  onPress={() => confirmAction({
                    title: `Mark ${report.reference} As Triaged?`,
                    message: "The status only moves forward, so this cannot be undone here.",
                    confirmText: "Mark Triaged",
                    onConfirm: () => void triageCitizenAlert(report),
                  })}
                >
                  <Feather name="check" size={14} color={BRAND_TEXT} />
                  <Text style={[styles.actionText, { color: BRAND_TEXT }]}>Mark Triaged</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        ))}

        {active.length === 0 && activeCitizenAlerts.length === 0 ? (
          <View style={styles.empty}>
            <Feather name="check-circle" size={40} color={colors.mutedForeground} />
            <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>No active stolen vehicle reports</Text>
          </View>
        ) : (
          active.map((r) => {
            const radius = getAlertRadiusKm(new Date(r.reportedAt).getTime());
            return (
              <View key={r.id} style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <View style={styles.cardHeader}>
                  <View style={[styles.plateBadge, { backgroundColor: "#FFF8DC", borderColor: "#DAA520" }]}>
                    <Text style={styles.plateText}>{r.plate}</Text>
                  </View>
                  <View style={[styles.radiusBadge, { backgroundColor: PRIMARY + "18" }]}>
                    <Feather name="radio" size={12} color={BRAND_TEXT} />
                    <Text style={[styles.radiusText, { color: BRAND_TEXT }]}>{radius} km radius</Text>
                  </View>
                  <Text style={[styles.timeText, { color: colors.mutedForeground }]}>{formatMinutesAgo(r.reportedAt)}</Text>
                </View>
                <Text style={[styles.vehicleDesc, { color: colors.text }]}>
                  {r.year} {r.color} {r.make} {r.model}
                </Text>
                <Text style={[styles.locationText, { color: colors.mutedForeground }]}>
                  <Feather name="map-pin" size={12} color={colors.mutedForeground} /> {r.location}
                </Text>
                {r.description ? (
                  <Text style={[styles.descText, { color: colors.mutedForeground }]} numberOfLines={2}>{r.description}</Text>
                ) : null}
                {r.verified === false ? (
                  <Text style={[styles.reporterText, { color: colors.warningText }]}>
                    Reported by a citizen. Not shown to the public until you confirm it.
                  </Text>
                ) : null}
                {r.reporterName ? (
                  <Text style={[styles.reporterText, { color: colors.mutedForeground }]}>
                    Reporter: {r.reporterName} {r.contactPhone ? `· ${r.contactPhone}` : ""}
                  </Text>
                ) : null}
                <View style={styles.actions}>
                  {r.verified === false ? (
                    <TouchableOpacity
                      style={[styles.actionBtn, { backgroundColor: PRIMARY + "12", borderColor: BRAND_TEXT + "33" }]}
                      onPress={() => saved(confirmReport(r.id))}
                    >
                      <Feather name="shield" size={14} color={BRAND_TEXT} />
                      <Text style={[styles.actionText, { color: BRAND_TEXT }]}>Confirm</Text>
                    </TouchableOpacity>
                  ) : null}
                  <TouchableOpacity
                    style={[styles.actionBtn, { backgroundColor: "#388E3C18", borderColor: "#388E3C33" }]}
                    onPress={() => confirmAction({
                      title: `Mark ${r.plate} As Recovered?`,
                      message: "This removes the alert from the active list.",
                      confirmText: "Mark Recovered",
                      onConfirm: () => void saved(updateReportStatus(r.id, "recovered")),
                    })}
                  >
                    <Feather name="check" size={14} color={colors.successText} />
                    <Text style={[styles.actionText, { color: colors.successText }]}>Mark Recovered</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.actionBtn, { backgroundColor: colors.muted, borderColor: colors.border }]}
                    onPress={() => confirmAction({
                      title: `Mark ${r.plate} As A False Alarm?`,
                      message: "This removes the alert from the active list.",
                      confirmText: "False Alarm",
                      destructive: true,
                      onConfirm: () => void saved(updateReportStatus(r.id, "false_alarm")),
                    })}
                  >
                    <Feather name="x" size={14} color={colors.text} />
                    <Text style={[styles.actionText, { color: colors.text }]}>False Alarm</Text>
                  </TouchableOpacity>
                </View>
              </View>
            );
          })
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { paddingHorizontal: 20, paddingBottom: 20 },
  headerTitle: { fontSize: 22, fontFamily: "Inter_700Bold", color: "#fff", marginBottom: 4 },
  headerSub: { fontSize: 13, fontFamily: "Inter_400Regular", color: "rgba(255,255,255,0.85)" },
  content: { padding: 16, gap: 12 },
  mapLink: { flexDirection: "row", alignItems: "center", gap: 10, borderRadius: 12, borderWidth: 1, padding: 14 },
  mapLinkText: { flex: 1, fontSize: 13, fontFamily: "Inter_600SemiBold" },
  empty: { alignItems: "center", paddingTop: 60, gap: 12 },
  emptyText: { fontSize: 15, fontFamily: "Inter_400Regular" },
  card: { borderWidth: 1, borderRadius: 14, padding: 14, gap: 8 },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  plateBadge: { borderWidth: 1.5, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 },
  plateText: { fontSize: 15, fontFamily: "Inter_700Bold", color: "#5C3D00", letterSpacing: 1 },
  radiusBadge: { flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4 },
  radiusText: { fontSize: 11, fontFamily: "Inter_600SemiBold" },
  timeText: { fontSize: 11, fontFamily: "Inter_400Regular", marginLeft: "auto" },
  vehicleDesc: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  locationText: { fontSize: 12, fontFamily: "Inter_400Regular" },
  descText: { fontSize: 12, fontFamily: "Inter_400Regular" },
  reporterText: { fontSize: 12, fontFamily: "Inter_400Regular" },
  actions: { flexDirection: "row", gap: 8, marginTop: 4 },
  actionBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderWidth: 1, borderRadius: 10, paddingVertical: 8, minHeight: 44 },
  actionText: { fontSize: 12, fontFamily: "Inter_600SemiBold" },
});
