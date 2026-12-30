import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useAuth } from "@/context/AuthContext";
import { ScreenHeader } from "@/components/ScreenHeader";
import { useColors } from "@/hooks/useColors";
import { newPinProblem } from "@/services/apiConfig";
import { notify } from "@/utils/confirm";

export default function ResetPinScreen() {
  const colors = useColors();
  const router = useRouter();
  const { badge } = useLocalSearchParams<{ badge: string }>();
  const { resetPinWithOtp } = useAuth();

  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  // A problem with the new PIN, shown under that field.
  const [pinError, setPinError] = useState("");

  const strength =
    newPin.length >= 8 ? "strong" : newPin.length >= 6 ? "moderate" : "weak";

  async function handleReset() {
    if (!newPin) {
      setPinError("Enter a new PIN.");
      return;
    }
    const problem = newPinProblem(newPin);
    if (problem) {
      setPinError(problem);
      return;
    }
    setPinError("");
    // The confirm field already says "PINs do not match" under it.
    if (newPin !== confirmPin) return;
    setSaving(true);
    const result = await resetPinWithOtp(badge, newPin);
    setSaving(false);

    if (result === "failed") {
      // The code still holds: the user can try again from here.
      notify("Could Not Reset PIN", "Check your connection and try again.");
    } else if (result === "ok") {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      notify(
        "PIN Reset Successful",
        "Your PIN has been updated. You can now sign in with your new PIN.",
        () => router.replace("/"),
        "Sign In"
      );
    } else {
      notify(
        "Session Expired",
        "Your OTP session has expired. Please start over.",
        () => router.replace("/forgot-pin")
      );
    }
  }

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <View style={[styles.root, { backgroundColor: colors.background }]}>
        <ScreenHeader title="Set New PIN" color={colors.primary} showBack={false} />

        <View style={styles.body}>
          <View style={[styles.iconWrap, { backgroundColor: colors.successLight }]}>
            <Feather name="check-circle" size={36} color={colors.successText} />
          </View>
          <Text style={[styles.title, { color: colors.text }]}>
            Identity Verified
          </Text>
          <Text style={[styles.desc, { color: colors.text }]}>
            Create a new PIN for badge{" "}
            <Text style={{ color: colors.tint, fontFamily: "Inter_600SemiBold" }}>
              {badge}
            </Text>
            . Use at least 6 digits for a secure PIN.
          </Text>

          {/* New PIN */}
          <View style={styles.fieldWrap}>
            <Text style={[styles.label, { color: colors.text }]}>
              New PIN <Text style={{ color: colors.fatal }}>*</Text>
            </Text>
            <View
              style={[
                styles.inputRow,
                { borderColor: pinError ? colors.fatal : colors.border, backgroundColor: colors.card },
              ]}
            >
              <Feather name="lock" size={18} color={colors.mutedForeground} />
              <TextInput
                style={[styles.input, { color: colors.text }]}
                placeholder="Enter new PIN"
                placeholderTextColor={colors.mutedForeground}
                value={newPin}
                onChangeText={(v) => {
                  setNewPin(v.replace(/[^0-9]/g, ""));
                  setPinError("");
                }}
                accessibilityLabel="New PIN, required"
                secureTextEntry={!showNew}
                keyboardType="number-pad"
                maxLength={12}
              />
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Show or hide PIN" hitSlop={13} onPress={() => setShowNew((s) => !s)}>
                <Feather
                  name={showNew ? "eye-off" : "eye"}
                  size={18}
                  color={colors.mutedForeground}
                />
              </TouchableOpacity>
            </View>

            {/* Strength bar */}
            {newPin.length > 0 && (
              <View
                style={[
                  styles.strengthBar,
                  {
                    backgroundColor:
                      strength === "strong"
                        ? colors.successLight
                        : strength === "moderate"
                        ? colors.warningLight
                        : colors.fatalLight,
                  },
                ]}
              >
                <Feather
                  name={strength === "weak" ? "alert-circle" : "shield"}
                  size={13}
                  color={
                    strength === "strong"
                      ? colors.successText
                      : strength === "moderate"
                      ? colors.warningText
                      : colors.fatal
                  }
                />
                <Text
                  style={[
                    styles.strengthText,
                    {
                      color:
                        strength === "strong"
                          ? colors.successText
                          : strength === "moderate"
                          ? colors.warningText
                          : colors.fatal,
                    },
                  ]}
                >
                  {strength === "strong"
                    ? "Strong PIN"
                    : strength === "moderate"
                    ? "Moderate PIN"
                    : "Weak — use at least 6 digits"}
                </Text>
              </View>
            )}
            {pinError ? (
              <Text style={[styles.matchError, { color: colors.fatal }]}>{pinError}</Text>
            ) : null}
          </View>

          {/* Confirm PIN */}
          <View style={styles.fieldWrap}>
            <Text style={[styles.label, { color: colors.text }]}>
              Confirm New PIN <Text style={{ color: colors.fatal }}>*</Text>
            </Text>
            <View
              style={[
                styles.inputRow,
                {
                  borderColor:
                    confirmPin && confirmPin !== newPin
                      ? colors.fatal
                      : colors.border,
                  backgroundColor: colors.card,
                },
              ]}
            >
              <Feather name="lock" size={18} color={colors.mutedForeground} />
              <TextInput
                style={[styles.input, { color: colors.text }]}
                placeholder="Re-enter new PIN"
                placeholderTextColor={colors.mutedForeground}
                value={confirmPin}
                onChangeText={(v) => setConfirmPin(v.replace(/[^0-9]/g, ""))}
                accessibilityLabel="Confirm New PIN, required"
                secureTextEntry={!showConfirm}
                keyboardType="number-pad"
                maxLength={12}
              />
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Show or hide PIN" hitSlop={13} onPress={() => setShowConfirm((s) => !s)}>
                <Feather
                  name={showConfirm ? "eye-off" : "eye"}
                  size={18}
                  color={colors.mutedForeground}
                />
              </TouchableOpacity>
            </View>
            {/* Always rendered so the button does not move while typing. */}
            <Text style={[styles.matchError, { color: colors.fatal }]}>
              {confirmPin && confirmPin !== newPin ? "PINs do not match" : ""}
            </Text>
          </View>

          <TouchableOpacity
            style={[
              styles.submitBtn,
              {
                backgroundColor: colors.primary,
                opacity: saving ? 0.7 : 1,
              },
            ]}
            onPress={handleReset}
            disabled={saving}
            activeOpacity={0.85}
          >
            <Feather name="check" size={18} color="#fff" />
            <Text style={styles.submitBtnText}>
              {saving ? "Saving…" : "Set New PIN"}
            </Text>
          </TouchableOpacity>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  body: {
    flex: 1,
    padding: 24,
    gap: 18,
    justifyContent: "center",
  },
  iconWrap: {
    width: 80,
    height: 80,
    borderRadius: 40,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
    marginBottom: 4,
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
  },
  fieldWrap: { gap: 8 },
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
    fontSize: 20,
    fontFamily: "Inter_700Bold",
    letterSpacing: 4,
    padding: 0,
  },
  strengthBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 10,
    borderRadius: 10,
  },
  strengthText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
  },
  matchError: {
    minHeight: 16,
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    marginLeft: 4,
  },
  submitBtn: {
    height: 52,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 10,
    marginTop: 8,
  },
  submitBtnText: {
    color: "#fff",
    fontSize: 16,
    fontFamily: "Inter_700Bold",
  },
});
