import { Feather } from "@expo/vector-icons";
import { Stack, useRouter } from "expo-router";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";

import { useColors } from "@/hooks/useColors";

export default function NotFoundScreen() {
  const colors = useColors();
  const router = useRouter();

  return (
    <>
      <Stack.Screen options={{ title: "Not Found" }} />
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <Text style={[styles.title, { color: colors.foreground }]}>
          This page could not be found.
        </Text>

        {/* The same button as on the Restricted Area screen. */}
        <TouchableOpacity
          accessibilityRole="button"
          style={[styles.homeBtn, { borderColor: colors.border }]}
          onPress={() => router.replace("/")}
        >
          <Feather name="home" size={17} color={colors.infoText} />
          <Text style={[styles.homeText, { color: colors.infoText }]}>Back to Home</Text>
        </TouchableOpacity>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
    gap: 20,
  },
  title: {
    fontSize: 20,
    fontFamily: "Inter_700Bold",
    textAlign: "center",
  },
  homeBtn: {
    minHeight: 48,
    alignSelf: "stretch",
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  homeText: { fontSize: 15, fontFamily: "Inter_700Bold" },
});
