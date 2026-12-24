import { Feather } from "@expo/vector-icons";
import { ScreenHeader } from "@/components/ScreenHeader";
import { useRouter } from "expo-router";
import React, { useEffect, useState } from "react";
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

import { useColors } from "@/hooks/useColors";
import {
  addRenewal,
  daysLeft,
  formatExpiry,
  listRenewals,
  parseExpiry,
  removeRenewal,
  RENEWAL_KINDS,
  type Renewal,
  type RenewalKind,
} from "@/services/renewalReminders";
import { confirmAction, notify } from "@/utils/confirm";
import { EmptyState } from "@/components/EmptyState";

const ACCENT = "#0B7A3B";

function statusOf(expiry: string, colors: ReturnType<typeof useColors>): { text: string; color: string } {
  const days = daysLeft(expiry);
  if (days < 0) return { text: `Expired ${-days} day${days === -1 ? "" : "s"} ago`, color: colors.fatal };
  if (days === 0) return { text: "Expires today", color: colors.fatal };
  if (days <= 30) return { text: `${days} day${days === 1 ? "" : "s"} left`, color: colors.warningText };
  return { text: `${days} days left`, color: colors.successText };
}

/** A citizen's own list of papers and when they expire, with reminders from the phone. */
export default function RenewalsScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const [renewals, setRenewals] = useState<Renewal[]>([]);
  const [kind, setKind] = useState<RenewalKind>(RENEWAL_KINDS[0]);
  const [note, setNote] = useState("");
  const [expiryText, setExpiryText] = useState("");
  const [saving, setSaving] = useState(false);
  const [expiryError, setExpiryError] = useState("");

  useEffect(() => {
    void listRenewals().then(setRenewals);
  }, []);

  async function save() {
    const expiry = parseExpiry(expiryText);
    if (!expiry) return setExpiryError("Enter the date as day/month/year, for example 31/12/2027.");
    setExpiryError("");
    setSaving(true);
    const result = await addRenewal(kind, note, expiry);
    setSaving(false);
    setRenewals(result.renewals);
    setNote("");
    setExpiryText("");
    if (!result.remindersSet && daysLeft(expiry) >= 0) {
      notify(
        "Saved Without Reminders",
        Platform.OS === "web"
          ? "Reminders are sent by the phone app. This list still shows the days left."
          : "Notifications are off for this app, so the phone will not remind you. Turn them on in your phone settings, then add the item again.",
      );
    }
  }

  function remove(item: Renewal) {
    confirmAction({
      title: "Remove This Reminder?",
      message: `${item.kind}${item.note ? ` (${item.note})` : ""}`,
      confirmText: "Remove",
      destructive: true,
      onConfirm: () => void removeRenewal(item.id).then(setRenewals),
    });
  }

  const input = [styles.input, { borderColor: colors.border, color: colors.text, backgroundColor: colors.card }];

  return (
    <KeyboardAvoidingView
      style={[styles.root, { backgroundColor: colors.background }]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScreenHeader title="Renewal Reminders" subtitle="Licence and vehicle papers" />
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: 16, paddingBottom: insets.bottom + 28 }]}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={[styles.sub, { color: colors.text }]}>
          Add your licence and vehicle papers. Your phone reminds you 30 days before, 7 days before and on the day
          they expire. This list stays on your phone.
        </Text>

        {renewals.length === 0 ? (
          <EmptyState icon="calendar" title="Nothing Added Yet" text="Choose a document below to get your first reminder." />
        ) : (
          renewals.map((item) => {
            const status = statusOf(item.expiry, colors);
            return (
              <View key={item.id} style={[styles.row, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[styles.rowTitle, { color: colors.text }]}>
                    {item.kind}
                    {item.note ? ` · ${item.note}` : ""}
                  </Text>
                  <Text style={[styles.sub, { color: colors.mutedForeground }]}>Expires {formatExpiry(item.expiry)}</Text>
                  <Text style={[styles.status, { color: status.color }]}>{status.text}</Text>
                </View>
                <TouchableOpacity onPress={() => remove(item)} accessibilityLabel="Remove reminder" style={styles.remove}>
                  <Feather name="trash-2" size={18} color={colors.mutedForeground} />
                </TouchableOpacity>
              </View>
            );
          })
        )}

        <Text style={[styles.section, { color: colors.text }]}>Add a Document</Text>
        <View style={styles.chips}>
          {RENEWAL_KINDS.map((item) => {
            const active = item === kind;
            return (
              <TouchableOpacity
                key={item}
                style={[
                  styles.chip,
                  { borderColor: active ? ACCENT : colors.border, backgroundColor: active ? ACCENT : colors.card },
                ]}
                onPress={() => setKind(item)}
              >
                <Text style={[styles.chipText, { color: active ? "#fff" : colors.text }]}>{item}</Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <Text style={[styles.label, { color: colors.text }]}>Note (Optional)</Text>
        <TextInput
          style={input}
          value={note}
          onChangeText={setNote}
          placeholder="For example the plate number"
          placeholderTextColor={colors.mutedForeground}
          maxLength={40}
        />

        <Text style={[styles.label, { color: colors.text }]}>
          Expiry Date <Text style={{ color: colors.fatal }}>*</Text>
        </Text>
        <TextInput
          style={[...input, expiryError ? { borderColor: colors.fatal } : null]}
          value={expiryText}
          onChangeText={(t) => {
            setExpiryText(t);
            setExpiryError("");
          }}
          accessibilityLabel="Expiry Date, required"
          placeholder="DD/MM/YYYY"
          placeholderTextColor={colors.mutedForeground}
          keyboardType="numbers-and-punctuation"
          maxLength={10}
        />
        {/* Always rendered so the button does not move when an error appears. */}
        <Text style={[styles.error, { color: colors.fatal }]}>{expiryError}</Text>

        <TouchableOpacity style={[styles.button, saving && { opacity: 0.6 }]} onPress={() => void save()} disabled={saving}>
          <Text style={styles.buttonText}>{saving ? "Saving…" : "Add Reminder"}</Text>
        </TouchableOpacity>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { paddingHorizontal: 18, gap: 10 },
  back: { width: 42, height: 42, borderRadius: 14, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  title: { fontSize: 24, fontFamily: "Inter_700Bold", marginTop: 6 },
  sub: { fontSize: 14, fontFamily: "Inter_400Regular", lineHeight: 20 },
  section: { fontSize: 18, fontFamily: "Inter_700Bold", marginTop: 14 },
  label: { fontSize: 14, fontFamily: "Inter_600SemiBold", marginTop: 6 },
  row: { flexDirection: "row", alignItems: "center", borderWidth: 1, borderRadius: 14, padding: 14, gap: 10 },
  rowTitle: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  status: { fontSize: 13, fontFamily: "Inter_700Bold" },
  remove: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  error: { minHeight: 18, fontSize: 13, fontFamily: "Inter_500Medium" },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    fontFamily: "Inter_400Regular",
  },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 11 },
  chipText: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  button: { backgroundColor: ACCENT, borderRadius: 14, paddingVertical: 15, alignItems: "center", marginTop: 2 },
  buttonText: { fontSize: 16, fontFamily: "Inter_700Bold", color: "#fff" },
});
