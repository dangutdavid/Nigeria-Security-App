import { BlurView } from "expo-blur";
import { Feather } from "@expo/vector-icons";
import { Redirect, Tabs, useSegments } from "expo-router";
import React from "react";
import { Platform, StyleSheet, View, useColorScheme } from "react-native";
import { useBrandText } from "@/hooks/useBrandText";
import { useColors } from "@/hooks/useColors";
import { useAgencyBrand } from "@/context/AgencyContext";
import { routeAwayFrom, useAuth } from "@/context/AuthContext";

const FALLBACK_PRIMARY = "#1A3A6C";

export default function PoliceTabLayout() {
  const { user, isLoading } = useAuth();
  // The screen being opened ("map", "profile", ...): a user who belongs
  // elsewhere is sent to the screen of that name in their own workspace.
  const screen = (useSegments() as string[])[1];
  const colors = useColors();
  const { primary: PRIMARY } = useAgencyBrand("police", { primary: FALLBACK_PRIMARY });
  const brandText = useBrandText(PRIMARY);
  const colorScheme = useColorScheme();
  const isDark = colorScheme === "dark";
  const isIOS = Platform.OS === "ios";
  const isWeb = Platform.OS === "web";

  if (isLoading) return null;
  // Not "/": from inside this group that address means this group's own home,
  // which sends a signed-out visitor straight back here, round and round.
  if (!user) return <Redirect href="/logout" />;
  if (user.agency !== "police") return <Redirect href={routeAwayFrom("/(police)", user, screen) as any} />;

  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: brandText,
        tabBarInactiveTintColor: colors.mutedForeground,
        headerShown: false,
        tabBarStyle: {
          position: "absolute",
          backgroundColor: isIOS ? "transparent" : colors.card,
          borderTopWidth: 1,
          borderTopColor: colors.border,
          elevation: 0,
          ...(isWeb ? { height: 84 } : {}),
        },
        tabBarBackground: () =>
          isIOS ? (
            <BlurView intensity={100} tint={isDark ? "dark" : "light"} style={StyleSheet.absoluteFill} />
          ) : isWeb ? (
            <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.card }]} />
          ) : null,
        tabBarLabelStyle: { fontSize: 12, fontFamily: "Inter_600SemiBold", marginBottom: 2 },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "Home",
          tabBarIcon: ({ color }) => <Feather name="home" size={22} color={color as string} />,
        }}
      />
      <Tabs.Screen
        name="crime-reports"
        options={{
          title: "Cases",
          tabBarIcon: ({ color }) => <Feather name="file-text" size={22} color={color as string} />,
        }}
      />
      <Tabs.Screen
        name="vehicle-check"
        options={{
          title: "Vehicles",
          tabBarIcon: ({ color }) => <Feather name="truck" size={22} color={color as string} />,
        }}
      />
      <Tabs.Screen
        name="map"
        options={{
          title: "Map",
          tabBarIcon: ({ color }) => <Feather name="map" size={22} color={color as string} />,
        }}
      />
      <Tabs.Screen
        name="stolen-alerts"
        options={{
          title: "Alerts",
          tabBarIcon: ({ color }) => <Feather name="alert-triangle" size={22} color={color as string} />,
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: "Profile",
          tabBarIcon: ({ color }) => <Feather name="user" size={22} color={color as string} />,
        }}
      />
    </Tabs>
  );
}
