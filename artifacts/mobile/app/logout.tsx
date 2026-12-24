import { Feather } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import React, { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAgency } from "@/context/AgencyContext";
import { routeForUser, useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";

export default function LogoutScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user, logout, sessionEnded } = useAuth();
  const { clearAgency } = useAgency();
  // null while signing out; then how many records could not be uploaded
  // (0: signed out, the records on this device are gone).
  const [unsent, setUnsent] = useState<number | null>(null);

  // Clear the authenticated session as soon as this screen mounts. This screen
  // lives at the root (outside the agency tab groups), so it is not affected by
  // their auth-guard redirects — that is exactly why we sign out here instead of
  // inside the guarded profile screens.
  useEffect(() => {
    void logout().then(setUnsent);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleGoToLogin() {
    await clearAgency();
    router.replace("/");
  }

  async function handleSignOutWithoutThem() {
    setUnsent(null);
    setUnsent(await logout({ discardUnsent: true }));
  }

  if (unsent === null) {
    return (
      <View style={[styles.root, { backgroundColor: colors.background, paddingTop: insets.top + 24 }]}>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.title, { color: colors.text }]}>Signing out…</Text>
          <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>
            Uploading anything still waiting on this device.
          </Text>
        </View>
      </View>
    );
  }

  // Signing out removes the staff records kept on this device. These exist
  // nowhere else, so the user chooses: stay and try again, or lose them.
  if (unsent > 0) {
    const records = unsent === 1 ? "1 record has" : `${unsent} records have`;
    return (
      <View style={[styles.root, { backgroundColor: colors.background, paddingTop: insets.top + 24 }]}>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={[styles.iconWrap, { backgroundColor: "#FEF3C7" }]}>
            <Feather name="upload-cloud" size={28} color="#92400E" />
          </View>
          <Text style={[styles.title, { color: colors.text }]}>Not everything is uploaded</Text>
          <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>
            {records} not reached the server and {unsent === 1 ? "exists" : "exist"} only on this device. Signing out
            removes staff records from this device, so {unsent === 1 ? "it" : "they"} would be lost. Stay signed in and
            try again when you have a connection.
          </Text>
          <Pressable
            onPress={() => router.replace(routeForUser(user) as any)}
            style={({ pressed }) => [styles.button, { backgroundColor: "#1B5E3B", opacity: pressed ? 0.85 : 1 }]}
          >
            <Feather name="arrow-left" size={16} color="#fff" />
            <Text style={styles.buttonText}>Stay signed in</Text>
          </Pressable>
          <Pressable
            onPress={handleSignOutWithoutThem}
            style={({ pressed }) => [styles.button, styles.discardButton, { opacity: pressed ? 0.85 : 1 }]}
          >
            <Feather name="trash-2" size={16} color="#C0392B" />
            <Text style={[styles.buttonText, { color: "#C0392B" }]}>Sign out without them</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: colors.background, paddingTop: insets.top + 24 }]}>
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={[styles.iconWrap, { backgroundColor: "#F3F4F6" }]}>
          <Feather name="log-out" size={28} color="#374151" />
        </View>
        <Text style={[styles.title, { color: colors.text }]}>
          {sessionEnded ? "Your session has ended" : "You're signed out"}
        </Text>
        <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>
          {sessionEnded
            ? "Sign in again to keep working. Records not yet uploaded are kept on this device."
            : "Tap below to return to the agency selection screen."}
        </Text>
        <Pressable
          onPress={handleGoToLogin}
          style={({ pressed }) => [
            styles.button,
            { backgroundColor: "#1B5E3B", opacity: pressed ? 0.85 : 1 },
          ]}
        >
          <Feather name="log-in" size={16} color="#fff" />
          <Text style={styles.buttonText}>Select Agency</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, paddingHorizontal: 20, justifyContent: "center" },
  card: { borderWidth: 1, borderRadius: 24, padding: 24, alignItems: "center" },
  iconWrap: { width: 64, height: 64, borderRadius: 20, alignItems: "center", justifyContent: "center", marginBottom: 18 },
  title: { fontSize: 24, fontFamily: "Inter_700Bold", textAlign: "center" },
  subtitle: { fontSize: 14, fontFamily: "Inter_400Regular", textAlign: "center", marginTop: 8, lineHeight: 20 },
  button: { marginTop: 22, height: 52, borderRadius: 14, paddingHorizontal: 18, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, width: "100%" },
  buttonText: { color: "#fff", fontSize: 15, fontFamily: "Inter_700Bold" },
  discardButton: { marginTop: 10, backgroundColor: "transparent", borderWidth: 1, borderColor: "#C0392B" },
});
