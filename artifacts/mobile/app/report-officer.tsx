import { Feather } from "@expo/vector-icons";
import { ScreenHeader } from "@/components/ScreenHeader";
import { randomId } from "@/utils/randomId";
import { useRouter } from "expo-router";
import React, { useMemo, useRef, useState } from "react";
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

import { useAgency } from "@/context/AgencyContext";
import { useColors } from "@/hooks/useColors";
import { useReadableColor } from "@/hooks/useReadableColor";
import type { BuiltInCitizenAgencyRoute } from "@/services/citizenIncidentApi";
import { rememberReportKey } from "@/services/myReportKeys";
import { submitReportOnline } from "@/services/reportRepository";
import { notify } from "@/utils/confirm";

const ACCENT = "#5B4B8A";

const BUILT_IN_AGENCIES: string[] = ["frsc", "police", "vio", "civil_defence"];

/**
 * The agency field the server accepts. It takes only the four built-in
 * agencies; a complaint goes to the oversight desk whichever is given, and the
 * agency the person chose is named in the complaint's text, so an agency the
 * administrator added is sent as "police" rather than refused.
 */
function complaintAgency(id: string): BuiltInCitizenAgencyRoute {
  return (BUILT_IN_AGENCIES.includes(id) ? id : "police") as BuiltInCitizenAgencyRoute;
}

/**
 * A citizen's complaint about an officer's conduct. It is sent to the
 * platform's oversight desk, not to the officer's own agency.
 */
export default function ReportOfficerScreen() {
  const colors = useColors();
  const red = useReadableColor("#C0392B");
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { agencies } = useAgency();
  const options = useMemo(
    () => agencies.filter((agency) => agency.id !== "admin" && agency.isActive !== false),
    [agencies],
  );

  const [agency, setAgency] = useState("");
  const [officer, setOfficer] = useState("");
  const [place, setPlace] = useState("");
  const [when, setWhen] = useState("");
  const [details, setDetails] = useState("");
  const [phone, setPhone] = useState("");
  const [sending, setSending] = useState(false);
  const [reference, setReference] = useState<string | null>(null);
  // What is missing, shown under each field.
  const [errors, setErrors] = useState<{ agency?: string; place?: string; details?: string }>({});
  // One key per complaint, so sending again after a dropped connection does not file it twice.
  const clientId = useRef(randomId("conduct"));

  async function submit() {
    const chosen = options.find((item) => item.id === agency);
    const next: typeof errors = {};
    if (!chosen) next.agency = "Choose the agency the officer belongs to.";
    if (!place.trim()) next.place = "Enter the place, road or checkpoint.";
    if (details.trim().length < 10) next.details = "Describe what the officer did or said.";
    setErrors(next);
    if (!chosen || Object.keys(next).length > 0) return;

    const lines = [
      `Complaint about an officer of ${chosen.name}.`,
      officer.trim() && `Officer (name, badge or vehicle): ${officer.trim()}`,
      when.trim() && `When: ${when.trim()}`,
      `What happened: ${details.trim()}`,
      phone.trim() ? `Contact number: ${phone.trim()}` : "No contact number given.",
    ].filter(Boolean);

    setSending(true);
    const result = await submitReportOnline({
      clientId: clientId.current,
      incidentType: "officer_conduct",
      description: lines.join("\n"),
      location: place.trim(),
      locationSource: "manual",
      emergencyLevel: "medium",
      suggestedAgency: complaintAgency(chosen.id),
    });
    setSending(false);
    if (!result.ok) {
      return notify(
        "Complaint not sent",
        result.refused
          ? `The complaint was not accepted (${result.reason}). Check what you typed and send it again.`
          : `${result.reason} Try again in a moment.`,
      );
    }
    const receipt = result.report;
    void rememberReportKey(receipt.reference, clientId.current);
    setReference(receipt.reference);
  }

  const input = [styles.input, { borderColor: colors.border, color: colors.text, backgroundColor: colors.card }];

  return (
    <KeyboardAvoidingView
      style={[styles.root, { backgroundColor: colors.background }]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScreenHeader title="Report an Officer" subtitle="Goes to the oversight desk" color={ACCENT} />
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: 16, paddingBottom: insets.bottom + 28 }]}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={[styles.sub, { color: colors.text }]}>
          Use this for bribery, extortion, harassment or other misconduct. Your complaint goes to the oversight
          desk. Officers of the agency you name cannot see it.
        </Text>

        {reference ? (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Feather name="check-circle" size={26} color="#2E7D52" />
            <Text style={[styles.label, { color: colors.text }]}>Complaint received</Text>
            <Text style={[styles.reference, { color: colors.text }]} selectable>
              {reference}
            </Text>
            <Text style={[styles.sub, { color: colors.mutedForeground }]}>
              Keep this reference. You can follow progress under Track Report.
            </Text>
            <TouchableOpacity style={styles.button} onPress={() => router.replace("/track-report")}>
              <Text style={styles.buttonText}>Track Report</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <>
            <Text style={[styles.label, { color: colors.text }]}>
              Officer's agency<Text style={[styles.required, { color: red }]}> *</Text>
            </Text>
            <View style={styles.chips}>
              {options.map((item) => {
                const active = item.id === agency;
                return (
                  <TouchableOpacity
                    key={item.id}
                    style={[
                      styles.chip,
                      { borderColor: active ? ACCENT : colors.border, backgroundColor: active ? ACCENT : colors.card },
                    ]}
                    onPress={() => {
                      setAgency(item.id);
                      setErrors((prev) => ({ ...prev, agency: undefined }));
                    }}
                  >
                    <Text style={[styles.chipText, { color: active ? "#fff" : colors.text }]}>{item.name}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            {errors.agency ? <Text style={[styles.errorText, { color: red }]}>{errors.agency}</Text> : null}

            <Text style={[styles.label, { color: colors.text }]}>Officer's name, badge or vehicle number (if known)</Text>
            <TextInput style={input} value={officer} onChangeText={setOfficer} maxLength={120} accessibilityLabel="Officer's name, badge or vehicle number (if known)" />

            <Text style={[styles.label, { color: colors.text }]}>
              Where it happened<Text style={[styles.required, { color: red }]}> *</Text>
            </Text>
            <TextInput
              style={input}
              value={place}
              accessibilityLabel="Where it happened (required)"
              onChangeText={(value) => {
                setPlace(value);
                if (value.trim()) setErrors((prev) => ({ ...prev, place: undefined }));
              }}
              placeholder="Road, checkpoint, station or landmark"
              placeholderTextColor={colors.mutedForeground}
              maxLength={200}
            />
            {errors.place ? <Text style={[styles.errorText, { color: red }]}>{errors.place}</Text> : null}

            <Text style={[styles.label, { color: colors.text }]}>Date and time (if known)</Text>
            <TextInput
              style={input}
              value={when}
              accessibilityLabel="Date and time (if known)"
              onChangeText={setWhen}
              placeholder="For example: today, about 3 pm"
              placeholderTextColor={colors.mutedForeground}
              maxLength={80}
            />

            <Text style={[styles.label, { color: colors.text }]}>
              What happened<Text style={[styles.required, { color: red }]}> *</Text>
            </Text>
            <TextInput
              style={[input, styles.multiline]}
              value={details}
              accessibilityLabel="What happened (required)"
              onChangeText={(value) => {
                setDetails(value);
                if (value.trim().length >= 10) setErrors((prev) => ({ ...prev, details: undefined }));
              }}
              multiline
              maxLength={1500}
              textAlignVertical="top"
            />
            {errors.details ? <Text style={[styles.errorText, { color: red }]}>{errors.details}</Text> : null}

            <Text style={[styles.label, { color: colors.text }]}>Your phone number (optional)</Text>
            <TextInput
              style={input}
              value={phone}
              accessibilityLabel="Your phone number (optional)"
              onChangeText={setPhone}
              placeholder="Leave empty to stay anonymous"
              placeholderTextColor={colors.mutedForeground}
              keyboardType="phone-pad"
              maxLength={20}
            />

            <TouchableOpacity
              style={[styles.button, sending && { opacity: 0.6 }]}
              onPress={() => void submit()}
              disabled={sending}
            >
              <Text style={styles.buttonText}>{sending ? "Sending…" : "Send Complaint"}</Text>
            </TouchableOpacity>
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { paddingHorizontal: 18, gap: 10 },
  back: {
    width: 42,
    height: 42,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { fontSize: 24, fontFamily: "Inter_700Bold", marginTop: 6 },
  sub: { fontSize: 14, fontFamily: "Inter_400Regular", lineHeight: 20 },
  label: { fontSize: 14, fontFamily: "Inter_600SemiBold", marginTop: 8 },
  required: { color: "#C0392B" },
  errorText: { color: "#C0392B", fontFamily: "Inter_600SemiBold", fontSize: 12, lineHeight: 17 },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    fontFamily: "Inter_400Regular",
  },
  multiline: { minHeight: 120 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { minHeight: 44, justifyContent: "center", borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 11 },
  chipText: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  card: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 8, marginTop: 8 },
  reference: { fontSize: 20, fontFamily: "Inter_700Bold" },
  button: {
    backgroundColor: ACCENT,
    borderRadius: 14,
    paddingVertical: 15,
    alignItems: "center",
    marginTop: 12,
  },
  buttonText: { fontSize: 16, fontFamily: "Inter_700Bold", color: "#fff" },
});
