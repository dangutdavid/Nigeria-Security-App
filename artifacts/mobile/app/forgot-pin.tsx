import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenHeader } from "@/components/ScreenHeader";
import { useAgency } from "@/context/AgencyContext";
import { useAuth } from "@/context/AuthContext";
import { useBrandText } from "@/hooks/useBrandText";
import { useColors } from "@/hooks/useColors";
import { confirmAction } from "@/utils/confirm";

export default function ForgotPinScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { requestOtp } = useAuth();
  const { selectedAgency } = useAgency();
  // Same colour as the sign-in screen this was opened from.
  const brand = selectedAgency?.primaryColor ?? colors.primary;
  const brandText = useBrandText(brand);

  const [badge, setBadge] = useState("");
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  // Shown under the field it is about; problems with the request as a whole
  // go under the badge field.
  const [error, setError] = useState<{ field: "badge" | "email"; text: string } | null>(null);

  async function handleRequest() {
    if (!badge.trim()) {
      setError({ field: "badge", text: "Enter your badge number." });
      return;
    }
    // The code goes to the phone registered to the badge, so the email is
    // only an extra check for accounts that have one on file.
    if (email.trim() && !email.includes("@")) {
      setError({ field: "email", text: "Enter a valid email address, or leave it empty." });
      return;
    }
    setError(null);
    setLoading(true);
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    const { result, code } = await requestOtp(badge.trim(), email.trim());
    setLoading(false);

    if (result === "not_found") {
      setError({ field: "badge", text: "No account found with that badge number." });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }
    if (result === "email_mismatch") {
      setError({ field: "email", text: "This email address does not match our records for that badge number." });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }

    if (result === "busy" || result === "failed") {
      setError({
        field: "badge",
        text:
          result === "busy"
            ? "Too many requests for this badge. Wait a few minutes, then try again."
            : "Could not reach the server. Check your connection and try again.",
      });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }

    if (result === "no_device") {
      setError({ field: "badge", text: "No device is registered to this badge to receive a code. Ask your agency administrator to reset your PIN." });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }

    // The server sends the code as a notification to the officer's own
    // registered device. Demo and development servers also return it here.
    confirmAction({
      title: "Code Sent",
      message: code
        ? `A 6-digit code has been issued.\n\n(Demo mode — your code is: ${code})`
        : "If this badge has a registered device, a 6-digit code has been sent to it as a notification.\n\nIf no code arrives, ask your agency administrator to reset your PIN.",
      confirmText: "Enter Code",
      cancelText: "Back to Sign In",
      onConfirm: () =>
        router.push({
          pathname: "/otp-verify",
          params: { badge: badge.trim().toUpperCase(), email: email.trim() },
        }),
      onCancel: () => router.replace("/"),
    });
  }

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <View style={[styles.root, { backgroundColor: colors.background }]}>
        <ScreenHeader title="Forgot PIN" color={brand} />

        <ScrollView
          contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 24 }]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <Text style={[styles.title, { color: colors.text }]}>
            Reset Your PIN
          </Text>
          <Text style={[styles.desc, { color: colors.text }]}>
            Enter your badge number. A one-time code is sent as a notification
            to the phone registered to your badge. Add your email address if
            your account has one.
          </Text>

          {/* Badge field */}
          <View style={styles.fieldWrap}>
            <Text style={[styles.label, { color: colors.text }]}>
              Badge Number <Text style={{ color: colors.fatal }}>*</Text>
            </Text>
            <View
              style={[
                styles.inputRow,
                { borderColor: error?.field === "badge" ? colors.fatal : colors.border, backgroundColor: colors.card },
              ]}
            >
              <Feather name="shield" size={18} color={colors.mutedForeground} />
              <TextInput
                accessibilityLabel="Badge Number, required"
                style={[styles.input, { color: colors.text }]}
                placeholder="e.g. FO-001"
                placeholderTextColor={colors.mutedForeground}
                value={badge}
                onChangeText={(t) => {
                  setBadge(t);
                  setError(null);
                }}
                autoCapitalize="characters"
                autoCorrect={false}
              />
            </View>
            {/* Always rendered so the form does not jump when an error appears. */}
            <Text style={[styles.errorText, { color: colors.fatal }]}>
              {error?.field === "badge" ? error.text : ""}
            </Text>
          </View>

          {/* Email field */}
          <View style={styles.fieldWrap}>
            <Text style={[styles.label, { color: colors.text }]}>
              Email Address (Optional)
            </Text>
            <View
              style={[
                styles.inputRow,
                { borderColor: error?.field === "email" ? colors.fatal : colors.border, backgroundColor: colors.card },
              ]}
            >
              <Feather name="mail" size={18} color={colors.mutedForeground} />
              <TextInput
                accessibilityLabel="Email Address, optional"
                style={[styles.input, { color: colors.text }]}
                placeholder="e.g. officer@frsc.gov.ng"
                placeholderTextColor={colors.mutedForeground}
                value={email}
                onChangeText={(t) => {
                  setEmail(t);
                  setError(null);
                }}
                autoCapitalize="none"
                keyboardType="email-address"
                autoCorrect={false}
              />
            </View>
            <Text style={[styles.errorText, { color: colors.fatal }]}>
              {error?.field === "email" ? error.text : ""}
            </Text>
          </View>

          <TouchableOpacity
            style={[
              styles.submitBtn,
              { backgroundColor: brand, opacity: loading ? 0.7 : 1 },
            ]}
            onPress={handleRequest}
            disabled={loading}
            activeOpacity={0.85}
          >
            <Text style={styles.submitBtnText}>
              {loading ? "Sending…" : "Send Code"}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => router.back()}
            style={styles.backLink}
          >
            <Text style={[styles.backLinkText, { color: colors.text }]}>
              Remember your PIN?{" "}
              <Text style={{ color: brandText, fontFamily: "Inter_700Bold" }}>Sign In</Text>
            </Text>
          </TouchableOpacity>
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  body: {
    padding: 24,
    gap: 16,
    alignItems: "stretch",
  },
  title: {
    fontSize: 22,
    fontFamily: "Inter_700Bold",
    textAlign: "center",
  },
  desc: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
    lineHeight: 21,
    marginBottom: 8,
  },
  fieldWrap: { gap: 6 },
  label: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
  },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    height: 52,
  },
  input: {
    flex: 1,
    fontSize: 15,
    fontFamily: "Inter_500Medium",
  },
  errorText: {
    minHeight: 18,
    fontSize: 13,
    fontFamily: "Inter_500Medium",
  },
  submitBtn: {
    height: 52,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 10,
    marginTop: 4,
  },
  submitBtnText: {
    color: "#fff",
    fontSize: 16,
    fontFamily: "Inter_700Bold",
  },
  backLink: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
  },
  backLinkText: {
    fontSize: 14,
    fontFamily: "Inter_500Medium",
  },
});
