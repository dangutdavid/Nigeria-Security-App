import { Feather } from "@expo/vector-icons";
import { formatDistance } from "@/utils/distance";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import {
  FlatList,
  Image,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { confirmAction, notify } from "@/utils/confirm";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenHeader } from "@/components/ScreenHeader";
import { useColors } from "@/hooks/useColors";
import { useReadableColor } from "@/hooks/useReadableColor";
import { readableOn } from "@/utils/contrast";
import {
  formatMinutesAgo,
  getAlertRadiusKm,
  NearbyTheftAlert,
  useTheftReports,
} from "@/context/TheftReportContext";

// The location banner keeps its light orange background on both themes.
const BANNER_ORANGE = readableOn("#E67E22", "#FFF3E0", 4.5);

function TheftCard({
  report,
  canManage,
  onMarkRecovered,
  onMarkFalseAlarm,
}: {
  report: NearbyTheftAlert;
  canManage: boolean;
  onMarkRecovered: (id: string) => void;
  onMarkFalseAlarm: (id: string) => void;
}) {
  const colors = useColors();
  const red = useReadableColor("#C0392B", 3);
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const vehicle = [report.color, report.make, report.model].filter(Boolean).join(" ");

  return (
    <TouchableOpacity
      style={[styles.card, { backgroundColor: colors.card, borderColor: "#C0392B30" }]}
      onPress={() => {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        setExpanded((v) => !v);
      }}
      activeOpacity={0.9}
    >
      <View style={styles.cardTop}>
        <View style={[styles.plateBox, { borderColor: "#C8960C", backgroundColor: "#FFF8DC" }]}>
          <Text style={styles.plateText}>{report.plate}</Text>
        </View>
        <View style={{ flex: 1, marginLeft: 10 }}>
          <Text style={[styles.vehicleTitle, { color: colors.text }]}>
            {vehicle}
            {report.year ? ` (${report.year})` : ""}
          </Text>
          <Text style={[styles.timeAgo, { color: colors.text }]}>{formatMinutesAgo(report.reportedAt)}</Text>
          <Text style={[styles.radiusText, { color: colors.mutedForeground }]}>
            Alert sent within {report.alertRadiusKm} km
          </Text>
        </View>
      </View>

      <View style={styles.locationRow}>
        <Feather name="map-pin" size={12} color={red} />
        <Text style={[styles.locationText, { color: colors.mutedForeground }]} numberOfLines={1}>
          {report.location}
        </Text>
        {report.distanceKm > 0 && (
          <Text style={[styles.distText, { color: colors.tint }]}>
            {formatDistance(report.distanceKm)} away
          </Text>
        )}
        <Feather name={expanded ? "chevron-up" : "chevron-down"} size={16} color={colors.mutedForeground} />
      </View>

      {report.mine && (report.pendingUpload || report.refused) && (
        <View style={styles.reporterRow}>
          <Feather name="alert-circle" size={12} color="#B45309" />
          <Text style={[styles.reporterText, { color: "#B45309" }]}>
            {report.refused
              ? "Not accepted by the registry. Only this phone shows it."
              : "Not sent yet. Only this phone shows it."}
          </Text>
        </View>
      )}

      {report.verified === false && (
        <View style={styles.reporterRow}>
          <Feather name="clock" size={12} color={colors.mutedForeground} />
          <Text style={[styles.reporterText, { color: colors.mutedForeground }]}>
            Awaiting police confirmation
          </Text>
        </View>
      )}

      {expanded && (
        <>
          {report.photoUri && (
            <Image
              source={{ uri: report.photoUri }}
              style={styles.photo}
              resizeMode="cover"
            />
          )}
          <Text style={[styles.description, { color: colors.text }]}>{report.description}</Text>

          {report.reporterName && report.reporterName !== "Anonymous" && (
            <View style={styles.reporterRow}>
              <Feather name="user" size={12} color={colors.mutedForeground} />
              <Text style={[styles.reporterText, { color: colors.mutedForeground }]}>
                Reported by {report.reporterName}
                {report.contactPhone ? ` · ${report.contactPhone}` : ""}
              </Text>
            </View>
          )}

          {!report.mine && !canManage ? (
            <>
              <Text style={[styles.sightingHint, { color: colors.mutedForeground }]}>
                Seen this vehicle? Do not approach it. Tell the police where and when.
              </Text>
              <View style={styles.actionRow}>
                <TouchableOpacity
                  style={[styles.actionBtn, { backgroundColor: "#C0392B" }]}
                  accessibilityRole="button"
                  onPress={() =>
                    router.push({ pathname: "/report-incident", params: { sighting: report.plate, vehicle } })
                  }
                  activeOpacity={0.85}
                >
                  <Feather name="eye" size={14} color="#fff" />
                  <Text style={styles.actionBtnText}>Report Sighting</Text>
                </TouchableOpacity>
              </View>
            </>
          ) : null}

          {canManage && <View style={styles.actionRow}>
            <TouchableOpacity
              style={[styles.actionBtn, { backgroundColor: "#1B5E3B" }]}
              onPress={() => onMarkRecovered(report.id)}
              activeOpacity={0.85}
            >
              <Feather name="check-circle" size={14} color="#fff" />
              <Text style={styles.actionBtnText}>Recovered</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.actionBtn, { backgroundColor: "#6B7A8A" }]}
              onPress={() => onMarkFalseAlarm(report.id)}
              activeOpacity={0.85}
            >
              <Feather name="x-circle" size={14} color="#fff" />
              <Text style={styles.actionBtnText}>False Alarm</Text>
            </TouchableOpacity>
          </View>}
        </>
      )}
    </TouchableOpacity>
  );
}

export default function TheftAlertsScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const {
    nearbyAlerts,
    reports,
    userLocation,
    locationPermission,
    requestLocationPermission,
    updateReportStatus,
    canManageReports,
    loadFailed,
    lastUpdatedAt,
    refresh,
  } = useTheftReports();
  const [retrying, setRetrying] = useState(false);

  async function retry() {
    setRetrying(true);
    await refresh();
    setRetrying(false);
  }

  async function setStatus(id: string, status: "recovered" | "false_alarm") {
    if (!(await updateReportStatus(id, status))) {
      notify("Not saved", "The report could not be updated. Check your connection and try again.");
    }
  }

  const bottomPad = insets.bottom + (Platform.OS === "web" ? 34 : 20);

  const activeCount = reports.filter((r) => r.status === "active").length;

  function handleMarkRecovered(id: string) {
    confirmAction({
      title: "Mark as Recovered",
      message: "Has this vehicle been recovered?",
      confirmText: "Yes, Recovered",
      onConfirm: () => {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        void setStatus(id, "recovered");
      },
    });
  }

  function handleMarkFalseAlarm(id: string) {
    confirmAction({
      title: "False Alarm",
      message: "Mark this report as a false alarm?",
      confirmText: "Yes",
      destructive: true,
      onConfirm: () => void setStatus(id, "false_alarm"),
    });
  }

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <ScreenHeader
        title="Stolen Vehicle Alerts"
        subtitle={`${activeCount} active report${activeCount !== 1 ? "s" : ""}${userLocation ? ` · ${nearbyAlerts.length} nearby` : " · Location off"}`}
        color="#C0392B"
        right={
          <TouchableOpacity
            accessibilityRole="button"
            style={styles.reportBtn}
            onPress={() => router.push("/report-theft" as any)}
          >
            <Feather name="plus" size={16} color="#fff" />
            <Text style={styles.reportBtnText}>Report</Text>
          </TouchableOpacity>
        }
      />

      {/* Location permission banner */}
      {locationPermission !== "granted" && (
        <TouchableOpacity
          style={[styles.locBanner, { backgroundColor: "#FFF3E0", borderColor: "#E67E22" }]}
          onPress={() => void requestLocationPermission()}
          activeOpacity={0.85}
        >
          <Feather name="map-pin" size={16} color={BANNER_ORANGE} />
          <View style={{ flex: 1 }}>
            <Text style={[styles.locBannerTitle, { color: "#B45309" }]}>Enable Location for Nearby Alerts</Text>
            <Text style={styles.locBannerSub}>Tap to enable — we show you only alerts within your radius</Text>
          </View>
          <Feather name="chevron-right" size={16} color={BANNER_ORANGE} />
        </TouchableOpacity>
      )}

      {loadFailed && (
        <View style={[styles.locBanner, { backgroundColor: "#FDECEA", borderColor: "#C0392B" }]}>
          <Feather name="wifi-off" size={16} color="#C0392B" />
          <View style={{ flex: 1 }}>
            <Text style={[styles.locBannerTitle, { color: "#8E1B10" }]}>Could not load alerts</Text>
            <Text style={[styles.locBannerSub, { color: "#8E1B10" }]}>
              {lastUpdatedAt
                ? `Showing the list from ${new Date(lastUpdatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. It may be out of date.`
                : "The list below may be missing alerts."}
            </Text>
          </View>
          <TouchableOpacity onPress={() => void retry()} disabled={retrying} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <Text style={[styles.locBannerTitle, { color: "#C0392B" }]}>{retrying ? "Loading..." : "Try Again"}</Text>
          </TouchableOpacity>
        </View>
      )}

      <FlatList
        data={userLocation ? nearbyAlerts : reports.filter((r) => r.status === "active").map((r) => ({
          ...r,
          distanceKm: 0,
          alertRadiusKm: getAlertRadiusKm(new Date(r.reportedAt).getTime()),
          minutesElapsed: Math.floor((Date.now() - new Date(r.reportedAt).getTime()) / 60000),
        }))}
        keyExtractor={(r) => r.id}
        contentContainerStyle={{ padding: 14, paddingBottom: bottomPad, gap: 12 }}
        showsVerticalScrollIndicator={false}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Feather name="check-circle" size={40} color={colors.mutedForeground} />
            <Text style={[styles.emptyTitle, { color: colors.text }]}>{loadFailed ? "Alerts Not Loaded" : "No Active Alerts"}</Text>
            <Text style={[styles.emptySub, { color: colors.mutedForeground }]}>
              {loadFailed
                ? "The alerts could not be loaded, so this does not mean there are none. Try again."
                : locationPermission === "granted"
                ? "No stolen vehicles reported near your location right now."
                : "Enable location to see nearby alerts."}
            </Text>
          </View>
        }
        renderItem={({ item }) => (
          <TheftCard
            report={item as NearbyTheftAlert}
            canManage={canManageReports}
            onMarkRecovered={handleMarkRecovered}
            onMarkFalseAlarm={handleMarkFalseAlarm}
          />
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  reportBtn: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44, borderWidth: 1, borderColor: "rgba(255,255,255,0.6)", borderRadius: 12, paddingHorizontal: 14 },
  reportBtnText: { color: "#fff", fontSize: 14, fontFamily: "Inter_700Bold" },
  locBanner: { flexDirection: "row", alignItems: "center", gap: 12, margin: 14, borderRadius: 14, borderWidth: 1, padding: 14 },
  locBannerTitle: { fontSize: 13, fontFamily: "Inter_700Bold", color: BANNER_ORANGE },
  locBannerSub: { fontSize: 11, fontFamily: "Inter_400Regular", color: "#555", marginTop: 2 },
  card: { borderRadius: 16, borderWidth: 1, overflow: "hidden" },
  cardTop: { flexDirection: "row", alignItems: "center", padding: 12, gap: 0 },
  plateBox: { borderWidth: 2, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  plateText: { fontSize: 13, fontFamily: "Inter_700Bold", color: "#5C3D00" },
  vehicleTitle: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  timeAgo: { fontSize: 12, fontFamily: "Inter_500Medium", marginTop: 2 },
  radiusText: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 2 },
  locationRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingBottom: 12 },
  locationText: { flex: 1, fontSize: 12, fontFamily: "Inter_400Regular" },
  distText: { fontSize: 12, fontFamily: "Inter_700Bold" },
  photo: { width: "100%", height: 180 },
  description: { fontSize: 13, fontFamily: "Inter_400Regular", padding: 12, lineHeight: 20 },
  reporterRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingBottom: 8 },
  reporterText: { fontSize: 11, fontFamily: "Inter_400Regular" },
  actionRow: { flexDirection: "row", gap: 10, padding: 12, paddingTop: 0 },
  sightingHint: { fontSize: 12, fontFamily: "Inter_500Medium", lineHeight: 17, paddingHorizontal: 12, paddingBottom: 8 },
  actionBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, height: 44, borderRadius: 10 },
  actionBtnText: { color: "#fff", fontSize: 12, fontFamily: "Inter_700Bold" },
  empty: { alignItems: "center", justifyContent: "center", paddingTop: 80, gap: 12 },
  emptyTitle: { fontSize: 16, fontFamily: "Inter_700Bold" },
  emptySub: { fontSize: 13, fontFamily: "Inter_400Regular", textAlign: "center", paddingHorizontal: 32 },
});
