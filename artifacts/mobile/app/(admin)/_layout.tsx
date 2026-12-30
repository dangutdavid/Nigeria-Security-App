import { Feather } from "@expo/vector-icons";
import { BlurView } from "expo-blur";
import { Redirect, Tabs, useSegments } from "expo-router";
import React from "react";
import { Platform, StyleSheet, View, useColorScheme } from "react-native";

import { useAgencyBrand } from "@/context/AgencyContext";
import { routeAwayFrom, useAuth } from "@/context/AuthContext";
import { useBrandText } from "@/hooks/useBrandText";
import { useColors } from "@/hooks/useColors";
import { isAdminRole } from "@/lib/permissions";

const FALLBACK_PRIMARY = "#344054";

export default function AdminLayout() {
  const { user, isLoading } = useAuth();
  // The screen being opened ("map", "profile", ...): a user who belongs
  // elsewhere is sent to the screen of that name in their own workspace.
  const screen = (useSegments() as string[])[1];
  const colors = useColors();
  const { primary: PRIMARY } = useAgencyBrand("admin", { primary: FALLBACK_PRIMARY });
  const brandText = useBrandText(PRIMARY);
  const scheme = useColorScheme();
  const isIOS = Platform.OS === "ios";
  const isWeb = Platform.OS === "web";

  if (isLoading) return null;
  // Not "/": from inside this group that address means this group's own home,
  // which sends a signed-out visitor straight back here, round and round.
  if (!user) return <Redirect href="/logout" />;
  if (!isAdminRole(user.role)) return <Redirect href={routeAwayFrom("/(admin)", user, screen) as any} />;

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: brandText,
        tabBarInactiveTintColor: colors.mutedForeground,
        tabBarStyle: {
          position: "absolute",
          backgroundColor: isIOS ? "transparent" : colors.card,
          borderTopColor: colors.border,
          borderTopWidth: 1,
          elevation: 0,
          ...(isWeb ? { height: 84 } : {}),
        },
        tabBarBackground: () => isIOS ? <BlurView intensity={100} tint={scheme === "dark" ? "dark" : "light"} style={StyleSheet.absoluteFill} /> : isWeb ? <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.card }]} /> : null,
        tabBarLabelStyle: { fontSize: 12, fontFamily: "Inter_600SemiBold", marginBottom: 2 },
      }}
    >
      <Tabs.Screen name="index" options={{ title: "Home", tabBarIcon: ({ color }) => <Feather name="grid" size={22} color={color as string} /> }} />
      <Tabs.Screen name="incidents" options={{ title: "Incidents", tabBarIcon: ({ color }) => <Feather name="file-text" size={22} color={color as string} /> }} />
      <Tabs.Screen name="map" options={{ title: "Map", tabBarIcon: ({ color }) => <Feather name="map" size={22} color={color as string} /> }} />
      <Tabs.Screen name="profile" options={{ title: "Profile", tabBarIcon: ({ color }) => <Feather name="user" size={22} color={color as string} /> }} />
      {/* Admin tools — reachable from the Profile › Admin Tools section, hidden from the tab bar to keep it usable on iPhone */}
      <Tabs.Screen name="agencies" options={{ href: null }} />
      <Tabs.Screen name="users" options={{ href: null }} />
      <Tabs.Screen name="referrals" options={{ href: null }} />
      <Tabs.Screen name="audit" options={{ href: null }} />
      <Tabs.Screen name="erase-data" options={{ href: null }} />
    </Tabs>
  );
}
