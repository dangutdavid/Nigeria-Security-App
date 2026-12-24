import { Feather } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import React from "react";
import { Platform, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/**
 * The coloured band at the top of a screen: back arrow, title and an optional
 * line under it. One look for every screen that is opened from another.
 */
export function ScreenHeader({
  title,
  subtitle,
  color = "#0F4C81",
  showBack = true,
  right,
  onBack,
}: {
  title: string;
  subtitle?: string;
  color?: string;
  showBack?: boolean;
  /** Shown at the end of the band, such as a Share button. */
  right?: React.ReactNode;
  /** Replaces the default back action, such as going to the previous step. */
  onBack?: () => void;
}) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const topPad = insets.top + (Platform.OS === "web" ? 16 : 0);
  return (
    <View style={[styles.header, { backgroundColor: color, paddingTop: topPad + 12 }]}>
      {showBack && (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Go back"
          onPress={onBack ?? (() => (router.canGoBack() ? router.back() : router.replace("/")))}
          style={styles.back}
        >
          <Feather name="arrow-left" size={22} color="#fff" />
        </TouchableOpacity>
      )}
      <View style={styles.copy}>
        <Text style={styles.title}>{title}</Text>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      </View>
      {right}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingBottom: 16 },
  // 44 px target; the negative margin keeps the arrow where it was.
  back: { width: 44, height: 44, marginLeft: -11, marginRight: 1, alignItems: "center", justifyContent: "center" },
  copy: { flex: 1 },
  title: { color: "#fff", fontFamily: "Inter_700Bold", fontSize: 22 },
  subtitle: { color: "rgba(255,255,255,0.9)", fontFamily: "Inter_500Medium", fontSize: 13, marginTop: 2 },
});
