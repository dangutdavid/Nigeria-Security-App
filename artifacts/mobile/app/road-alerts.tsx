import { Feather } from "@expo/vector-icons";
import { ScreenHeader } from "@/components/ScreenHeader";
import * as Location from "expo-location";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { haversineKm } from "@/context/TheftReportContext";
import { useColors } from "@/hooks/useColors";
import { useReadableColor } from "@/hooks/useReadableColor";
import { mobileApiFetch } from "@/services/apiClient";
import { EmptyState } from "@/components/EmptyState";

interface RoadAlert {
  id: string;
  latitude: number;
  longitude: number;
  area: string;
  crashes: number;
  hazards: number;
  lastReportedAt: string;
}

const ACCENT = "#B25E00";
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Where crashes and road hazards were reported in the last 30 days, nearest first when location is on. */
export default function RoadAlertsScreen() {
  const colors = useColors();
  const accent = useReadableColor(ACCENT, 3);
  // 3.5 on the card leaves 3:1 on the tinted tile behind the icon.
  const red = useReadableColor("#C0392B", 3.5);
  const insets = useSafeAreaInsets();
  const [alerts, setAlerts] = useState<RoadAlert[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [here, setHere] = useState<{ latitude: number; longitude: number } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const api = await mobileApiFetch<{ alerts?: RoadAlert[] }>({ method: "GET", path: "/road-alerts" });
    setFailed(!api.ok);
    if (api.ok) setAlerts(api.data.alerts ?? []);
    setLoading(false);
  }, []);

  const locate = useCallback(async (ask: boolean) => {
    try {
      const permission = ask
        ? await Location.requestForegroundPermissionsAsync()
        : await Location.getForegroundPermissionsAsync();
      if (permission.status !== "granted") return;
      const { coords } = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      setHere({ latitude: coords.latitude, longitude: coords.longitude });
    } catch {
      // Without a position the list stays ordered by number of reports.
    }
  }, []);

  useEffect(() => {
    void load();
    void locate(false);
  }, [load, locate]);

  const rows = useMemo(() => {
    const list = (alerts ?? []).map((alert) => ({
      ...alert,
      km: here ? haversineKm(here.latitude, here.longitude, alert.latitude, alert.longitude) : null,
    }));
    return here ? list.sort((a, b) => (a.km ?? 0) - (b.km ?? 0)) : list;
  }, [alerts, here]);

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <ScreenHeader title="Road Alerts" subtitle="Crashes and hazards near you" />
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: 16, paddingBottom: insets.bottom + 28 }]}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}
      >
        <Text style={[styles.sub, { color: colors.mutedForeground }]}>
          Areas where crashes and road hazards were reported in the last 30 days. Positions are approximate, to
          about one kilometre.
        </Text>

        {!here && (
          <TouchableOpacity
            style={[styles.locate, { borderColor: colors.border, backgroundColor: colors.card }]}
            onPress={() => void locate(true)}
          >
            <Feather name="map-pin" size={16} color={accent} />
            <Text style={[styles.locateText, { color: colors.text }]}>Show the nearest first</Text>
          </TouchableOpacity>
        )}

        {failed ? (
          <View style={{ gap: 10 }}>
            <Text style={[styles.sub, { color: colors.destructive }]}>
              Road alerts could not be loaded. Check your connection and try again.
            </Text>
            <TouchableOpacity
              style={[styles.locate, { borderColor: colors.border, backgroundColor: colors.card }]}
              onPress={() => void load()}
              disabled={loading}
            >
              <Feather name="refresh-cw" size={16} color={accent} />
              <Text style={[styles.locateText, { color: colors.text }]}>{loading ? "Loading..." : "Try Again"}</Text>
            </TouchableOpacity>
          </View>
        ) : alerts && rows.length === 0 ? (
          <EmptyState
            icon="check-circle"
            title="No road alerts"
            text="No crashes or road hazards were reported in the last 30 days."
          />
        ) : (
          rows.map((alert) => (
            <View key={alert.id} style={[styles.row, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={[styles.icon, { backgroundColor: alert.crashes > 0 ? "#C0392B18" : ACCENT + "18" }]}>
                <Feather name="alert-triangle" size={20} color={alert.crashes > 0 ? red : accent} />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[styles.rowTitle, { color: colors.text }]}>
                  {alert.area || `Near ${alert.latitude.toFixed(2)}, ${alert.longitude.toFixed(2)}`}
                </Text>
                <Text style={[styles.sub, { color: colors.text }]}>
                  {[
                    alert.crashes > 0 && count(alert.crashes, "crash", "crashes"),
                    alert.hazards > 0 && count(alert.hazards, "hazard report", "hazard reports"),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
                <Text style={[styles.meta, { color: colors.mutedForeground }]}>
                  {alert.km !== null ? `About ${alert.km < 1 ? "1" : Math.round(alert.km)} km away · ` : ""}
                  Last report {new Date(alert.lastReportedAt).toLocaleDateString()}
                </Text>
              </View>
            </View>
          ))
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { paddingHorizontal: 18, gap: 10 },
  back: { width: 42, height: 42, borderRadius: 14, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  title: { fontSize: 24, fontFamily: "Inter_700Bold", marginTop: 6 },
  sub: { fontSize: 14, fontFamily: "Inter_400Regular", lineHeight: 20 },
  meta: { fontSize: 12, fontFamily: "Inter_400Regular" },
  locate: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    alignSelf: "flex-start",
  },
  locateText: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  row: { flexDirection: "row", alignItems: "center", borderWidth: 1, borderRadius: 14, padding: 14, gap: 12 },
  icon: { width: 42, height: 42, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  rowTitle: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
});
