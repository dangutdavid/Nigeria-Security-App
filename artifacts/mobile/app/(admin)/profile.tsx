import { Feather } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import React from "react";
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { downloadGuide } from "@/services/userGuides";
import { useAuth } from "@/context/AuthContext";
import { useBrandText } from "@/hooks/useBrandText";
import { useColors } from "@/hooks/useColors";
import { usePermissions } from "@/lib/permissions";
import { confirmAction } from "@/utils/confirm";

export default function AdminProfileScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user } = useAuth();
  const { roleLabel } = usePermissions();
  const adminText = useBrandText("#344054");
  const tools: { icon: keyof typeof Feather.glyphMap; title: string; sub: string; route?: string; onPress?: () => void }[] = [
    { icon: "bar-chart-2", title: "Agencies", sub: "Switch agencies on or off and see their report load", route: "/(admin)/agencies" },
    { icon: "users", title: "Manage Users", sub: "Onboard and suspend agency users", route: "/(admin)/users" },
    { icon: "git-pull-request", title: "Referrals", sub: "Cross-agency report referrals", route: "/(admin)/referrals" },
    { icon: "activity", title: "Audit Log", sub: "Sign-ins, report changes and admin actions", route: "/(admin)/audit" },
    { icon: "user-x", title: "Erase Citizen Data", sub: "Answer citizens' requests to remove their personal details", route: "/(admin)/erase-data" },
    { icon: "award", title: "Training Management", sub: "Switch e-learning courses on or off; see e-certificates", route: "/training-records" },
    { icon: "book-open", title: "E-Learning", sub: "Your own courses and e-certificates", route: "/training" },
    { icon: "file-text", title: "User Guides", sub: "Download the Administrator Guide (PDF), which covers every group", onPress: () => void downloadGuide("admin") },
    { icon: "bell", title: "Notifications", sub: "Your alerts and messages", route: "/notifications" },
    { icon: "shield", title: "Two-Step Verification", sub: "Authenticator app or SMS codes for your account", route: "/security" },
  ];

  return (
    <ScrollView style={[styles.root, { backgroundColor: colors.background }]} contentContainerStyle={{ paddingBottom: insets.bottom + 110 }}>
      <View style={[styles.hero, { paddingTop: insets.top + 28 }]}><Feather name="settings" size={34} color="#fff" /><Text style={styles.name}>{user?.name}</Text><Text style={styles.role}>{roleLabel}</Text></View>
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Text style={[styles.label, { color: colors.mutedForeground }]}>Badge</Text><Text style={[styles.value, { color: colors.text }]}>{user?.badgeNumber}</Text>
        <Text style={[styles.label, { color: colors.mutedForeground }]}>Station</Text><Text style={[styles.value, { color: colors.text }]}>{user?.station}</Text>
      </View>

      <Text style={[styles.sectionLabel, { color: colors.text }]}>Admin Tools</Text>
      <View style={styles.toolsCard}>
        {tools.map((tool) => (
          <TouchableOpacity
            key={tool.title}
            style={[styles.toolBtn, { backgroundColor: colors.card, borderColor: colors.border }]}
            onPress={() => (tool.onPress ? tool.onPress() : router.push(tool.route as any))}
            activeOpacity={0.84}
          >
            <View style={styles.toolIcon}><Feather name={tool.icon} size={18} color={adminText} /></View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.toolTitle, { color: colors.text }]}>{tool.title}</Text>
              <Text style={[styles.toolSub, { color: colors.mutedForeground }]}>{tool.sub}</Text>
            </View>
            <Feather name="chevron-right" size={18} color={colors.mutedForeground} />
          </TouchableOpacity>
        ))}
      </View>

      <TouchableOpacity
        style={[styles.logout, { backgroundColor: colors.card, borderColor: colors.fatal + "55" }]}
        onPress={() =>
          confirmAction({
            title: "Sign Out",
            message: "Are you sure you want to sign out?",
            confirmText: "Sign Out",
            destructive: true,
            onConfirm: () => router.replace("/logout"),
          })
        }
      >
        <Feather name="log-out" size={17} color={colors.fatal} />
        <Text style={[styles.logoutText, { color: colors.fatal }]}>Sign Out</Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  hero: { backgroundColor: "#344054", alignItems: "center", padding: 28 },
  name: { color: "#fff", fontSize: 22, fontFamily: "Inter_700Bold", marginTop: 10, textAlign: "center" },
  role: { color: "rgba(255,255,255,0.78)", fontSize: 13, fontFamily: "Inter_600SemiBold", marginTop: 4 },
  card: { borderWidth: 1, borderRadius: 16, margin: 16, padding: 16, gap: 6 },
  sectionLabel: { fontSize: 13, fontFamily: "Inter_700Bold", marginHorizontal: 16, marginBottom: 8 },
  toolsCard: { marginHorizontal: 16, marginBottom: 16, gap: 10 },
  toolBtn: { borderWidth: 1, borderRadius: 16, padding: 14, flexDirection: "row", alignItems: "center", gap: 12 },
  toolIcon: { width: 38, height: 38, borderRadius: 13, backgroundColor: "#34405412", alignItems: "center", justifyContent: "center" },
  toolTitle: { fontSize: 14, fontFamily: "Inter_700Bold" },
  toolSub: { fontSize: 12, fontFamily: "Inter_500Medium", marginTop: 2 },
  label: { fontSize: 12, fontFamily: "Inter_700Bold" },
  value: { fontSize: 14, fontFamily: "Inter_600SemiBold", marginBottom: 10 },
  logout: { marginHorizontal: 16, height: 50, borderRadius: 14, borderWidth: 1, flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "center" },
  logoutText: { fontSize: 15, fontFamily: "Inter_700Bold" },
});
