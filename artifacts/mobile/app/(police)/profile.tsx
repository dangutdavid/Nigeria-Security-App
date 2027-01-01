import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import { ScrollView, StyleSheet, Switch, Text, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { downloadGuide, GUIDE_TITLES, guideFor } from "@/services/userGuides";
import { useAuth } from "@/context/AuthContext";
import { useCrimeReports } from "@/context/CrimeReportContext";
import { useReferrals } from "@/context/ReferralContext";
import { useTheme } from "@/context/ThemeContext";
import { useAgencyBrand } from "@/context/AgencyContext";
import { useBrandText } from "@/hooks/useBrandText";
import { useColors } from "@/hooks/useColors";
import { usePermissions } from "@/lib/permissions";
import { confirmAction } from "@/utils/confirm";

const FALLBACK_PRIMARY = "#1A3A6C";

type MenuItem = {
  icon: keyof typeof Feather.glyphMap;
  label: string;
  sub: string;
  onPress?: () => void;
  destructive?: boolean;
  badge?: number;
  toggle?: boolean;
  toggled?: boolean;
  onToggle?: (v: boolean) => void;
};

export default function PoliceProfile() {
  const colors = useColors();
  const { primary: PRIMARY } = useAgencyBrand("police", { primary: FALLBACK_PRIMARY });
  const BRAND_TEXT = useBrandText(PRIMARY);
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user } = useAuth();
  const guideId = guideFor(user);
  const { reports } = useCrimeReports();
  const { can, roleLabel, canCustomizeOwnAgency } = usePermissions();
  const { pendingCountFor } = useReferrals();
  const { isDark, toggleTheme } = useTheme();
  const [loggingOut, setLoggingOut] = useState(false);

  const myReports = reports.filter((r) => r.reportedBy === user?.id);
  const myOpen = myReports.filter((r) => r.status === "open" || r.status === "investigating").length;
  const myArrested = myReports.filter((r) => r.status === "arrested").length;
  const pendingReferrals = user ? pendingCountFor(user.agency) : 0;
  const canManageUsers = can("manage_users", "user");

  function handleLogout() {
    confirmAction({
      title: "Sign Out",
      message: "Are you sure you want to sign out?",
      confirmText: "Sign Out",
      destructive: true,
      onConfirm: () => {
        setLoggingOut(true);
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        router.replace("/logout");
      },
    });
  }

  const menuItems: MenuItem[] = [
    { icon: "file-text", label: "My Crime Reports", sub: `${myReports.length} total`, onPress: () => router.push("/(police)/crime-reports" as any) },
    { icon: "search", label: "Vehicle Check", sub: "Check a plate number", onPress: () => router.push("/(police)/vehicle-check" as any) },
    { icon: "git-pull-request", label: "Referrals", sub: "Cross-agency shared records", badge: pendingReferrals, onPress: () => router.push("/referrals") },
    { icon: "bell", label: "Notifications", sub: "Your alerts and messages", onPress: () => router.push("/notifications" as any) },
    { icon: "book-open", label: "E-Learning", sub: "Courses for your role and your e-certificates", onPress: () => router.push("/training" as never) },
    ...(guideId
      ? [{ icon: "file-text" as const, label: "User Guide", sub: `Download the ${GUIDE_TITLES[guideId]} (PDF)`, onPress: () => void downloadGuide(guideId) }]
      : []),
    ...(user && ["supervisor", "commander", "admin", "super_admin"].includes(user.role)
      ? [{ icon: "award" as const, label: "Training Records", sub: "E-certificates held by your agency's staff", onPress: () => router.push("/training-records" as never) }]
      : []),
    { icon: "clock", label: "Duty Log", sub: "Start or review patrol sessions", onPress: () => router.push("/patrol-log") },
    { icon: "bar-chart-2", label: "Analytics", sub: "Crime trends and hotspots", onPress: () => router.push("/analytics-police") },
    ...(canManageUsers
      ? [{ icon: "users" as const, label: "Manage Officers", sub: "Create and manage your command", onPress: () => router.push("/users") }]
      : []),
    ...(canCustomizeOwnAgency
      ? [{ icon: "edit-2" as const, label: "Customise Agency", sub: "Theme colours and logo", onPress: () => router.push("/agency-customize" as any) }]
      : []),
    { icon: isDark ? "moon" : "sun", label: "Dark Mode", sub: isDark ? "On" : "Off", toggle: true, toggled: isDark, onToggle: toggleTheme },
    { icon: "lock", label: "Change PIN", sub: "Update your security PIN", onPress: () => router.push("/change-pin" as any) },
    { icon: "shield", label: "Two-Step Verification", sub: "Authenticator app or SMS codes", onPress: () => router.push("/security" as any) },
    { icon: "log-out", label: loggingOut ? "Signing out…" : "Sign Out", sub: "Return to agency selection", onPress: handleLogout, destructive: true },
  ];

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <ScrollView contentContainerStyle={[styles.content, { paddingTop: insets.top, paddingBottom: insets.bottom + 90 }]} showsVerticalScrollIndicator={false}>
        {/* Hero */}
        <View style={[styles.hero, { backgroundColor: PRIMARY }]}>
          <View style={[styles.avatar, { backgroundColor: "rgba(255,255,255,0.2)" }]}>
            <Text style={styles.avatarText}>{(user?.name ?? "O").split(" ").map((n) => n[0]).join("").slice(0, 2)}</Text>
          </View>
          <Text style={styles.heroName}>{user?.name}</Text>
          <Text style={styles.heroBadge}>{user?.badgeNumber}</Text>
          <View style={[styles.roleChip, { backgroundColor: "rgba(255,255,255,0.18)" }]}>
            <Text style={styles.roleText}>{roleLabel}</Text>
          </View>
          <Text style={styles.heroStation}>{user?.station} · {user?.sector}</Text>
        </View>

        {/* Stats */}
        <View style={[styles.statsRow, { backgroundColor: colors.card, borderColor: colors.border }]}>
          {[
            { label: "My Cases", value: myReports.length },
            { label: "Open / Active", value: myOpen },
            { label: "Arrested", value: myArrested },
          ].map((s, i) => (
            <React.Fragment key={s.label}>
              {i > 0 && <View style={[styles.statDivider, { backgroundColor: colors.border }]} />}
              <View style={styles.stat}>
                <Text style={[styles.statNum, { color: colors.text }]}>{s.value}</Text>
                <Text style={[styles.statLabel, { color: colors.mutedForeground }]}>{s.label}</Text>
              </View>
            </React.Fragment>
          ))}
        </View>

        {/* Info */}
        <View style={[styles.infoCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          {[
            { label: "Email", value: user?.email },
            { label: "Phone", value: user?.phone },
            { label: "Agency", value: "Nigeria Police Force" },
            { label: "Command", value: user?.sector },
          ].map((f) => (
            <View key={f.label} style={[styles.infoRow, { borderBottomColor: colors.border }]}>
              <Text style={[styles.infoLabel, { color: colors.mutedForeground }]}>{f.label}</Text>
              <Text style={[styles.infoValue, { color: colors.text }]}>{f.value ?? "—"}</Text>
            </View>
          ))}
        </View>

        {/* Menu */}
        <View style={[styles.menu, { backgroundColor: colors.card, borderColor: colors.border }]}>
          {menuItems.map((m, i) => (
            <TouchableOpacity
              key={m.label}
              style={[styles.menuItem, { borderBottomColor: colors.border, borderBottomWidth: i < menuItems.length - 1 ? 1 : 0 }]}
              onPress={m.toggle ? () => m.onToggle?.(!m.toggled) : m.onPress}
              activeOpacity={0.7}
            >
              <View style={[styles.menuIcon, { backgroundColor: m.destructive ? colors.fatalLight : colors.muted }]}>
                <Feather name={m.icon} size={18} color={m.destructive ? colors.fatal : BRAND_TEXT} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.menuLabel, { color: m.destructive ? colors.fatal : colors.text }]}>{m.label}</Text>
                <Text style={[styles.menuSub, { color: colors.mutedForeground }]}>{m.sub}</Text>
              </View>
              {m.toggle ? (
                <Switch
                  value={m.toggled}
                  onValueChange={m.onToggle}
                  accessibilityLabel={m.label}
                  trackColor={{ false: colors.border, true: PRIMARY + "88" }}
                  thumbColor={m.toggled ? PRIMARY : colors.mutedForeground}
                />
              ) : (
                <View style={styles.menuRight}>
                  {typeof m.badge === "number" && m.badge > 0 ? (
                    <View style={[styles.badge, { backgroundColor: PRIMARY }]}>
                      <Text style={styles.badgeText}>{m.badge > 99 ? "99+" : m.badge}</Text>
                    </View>
                  ) : null}
                  <Feather name="chevron-right" size={16} color={colors.mutedForeground} />
                </View>
              )}
            </TouchableOpacity>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { gap: 16 },
  hero: { alignItems: "center", paddingHorizontal: 20, paddingTop: 24, paddingBottom: 28, gap: 8 },
  avatar: { width: 80, height: 80, borderRadius: 24, alignItems: "center", justifyContent: "center", marginBottom: 6 },
  avatarText: { fontSize: 26, fontFamily: "Inter_700Bold", color: "#fff" },
  heroName: { fontSize: 22, fontFamily: "Inter_700Bold", color: "#fff" },
  heroBadge: { fontSize: 14, fontFamily: "Inter_500Medium", color: "rgba(255,255,255,0.7)" },
  roleChip: { borderRadius: 10, paddingHorizontal: 14, paddingVertical: 5 },
  roleText: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: "#fff" },
  heroStation: { fontSize: 12, fontFamily: "Inter_400Regular", color: "rgba(255,255,255,0.85)", textAlign: "center" },
  statsRow: { flexDirection: "row", marginHorizontal: 16, borderRadius: 16, borderWidth: 1, padding: 16 },
  stat: { flex: 1, alignItems: "center" },
  statNum: { fontSize: 22, fontFamily: "Inter_700Bold" },
  statLabel: { fontSize: 11, fontFamily: "Inter_400Regular", marginTop: 2, textAlign: "center" },
  statDivider: { width: 1, marginVertical: 4 },
  infoCard: { marginHorizontal: 16, borderRadius: 16, borderWidth: 1, overflow: "hidden" },
  infoRow: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1 },
  infoLabel: { fontSize: 13, fontFamily: "Inter_400Regular" },
  infoValue: { fontSize: 13, fontFamily: "Inter_600SemiBold", textAlign: "right", flex: 1, marginLeft: 16 },
  menu: { marginHorizontal: 16, borderRadius: 16, borderWidth: 1, overflow: "hidden" },
  menuItem: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 16, paddingVertical: 14 },
  menuIcon: { width: 38, height: 38, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  menuLabel: { fontSize: 15, fontFamily: "Inter_500Medium" },
  menuSub: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 1 },
  menuRight: { flexDirection: "row", alignItems: "center", gap: 8 },
  badge: { minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 6, alignItems: "center", justifyContent: "center" },
  badgeText: { color: "#fff", fontSize: 11, fontFamily: "Inter_700Bold" },
});
