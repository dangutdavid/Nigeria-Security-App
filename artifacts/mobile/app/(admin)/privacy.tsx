import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { EmptyState } from "@/components/EmptyState";
import { ScreenHeader } from "@/components/ScreenHeader";
import { useAgencyBrand } from "@/context/AgencyContext";
import { useBrandText } from "@/hooks/useBrandText";
import { useColors } from "@/hooks/useColors";
import {
  CitizenIncidentReceipt,
  formatCitizenAgencyLabel,
  formatCitizenIncidentStatus,
} from "@/services/citizenIncidentApi";
import {
  eraseCitizenReportData,
  ErasureRequest,
  listPendingErasureRequests,
  lookUpReportForErasure,
  normalizeReportReference,
} from "@/services/privacyRepository";
import { confirmAction } from "@/utils/confirm";

/** "23 Dec 2026, 10:24". */
const dateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-NG", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
/** "22 Jan 2027". */
const day = (ms: number) => new Date(ms).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" });
const RESPOND_WITHIN_MS = 30 * 24 * 60 * 60 * 1000;

const ERASED_ITEMS = [
  "The description, location, address and map position",
  "The vehicle plate number",
  "Every photo and evidence file",
  "Staff names and notes in the report's history",
  "The link to the citizen's phone",
];

type Lookup = { report: CitizenIncidentReceipt; alreadyErased: boolean };
type Requests = { state: "loading" } | { state: "failed"; message: string } | { state: "ready"; requests: ErasureRequest[] };

export default function AdminPrivacyScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { primary: ADMIN } = useAgencyBrand("admin", { primary: "#344054" });
  const adminText = useBrandText(ADMIN);

  const [requests, setRequests] = useState<Requests>({ state: "loading" });
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  const [looking, setLooking] = useState(false);
  const [erasing, setErasing] = useState(false);
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const loadRequests = useCallback(async () => {
    setRequests({ state: "loading" });
    const result = await listPendingErasureRequests();
    setRequests(result.ok ? { state: "ready", requests: result.requests } : { state: "failed", message: result.message });
  }, []);

  useFocusEffect(useCallback(() => { void loadRequests(); }, [loadRequests]));

  async function lookUp(value: string = reference) {
    const normalized = normalizeReportReference(value);
    setLookup(null);
    setDone(null);
    if (!normalized) {
      setError("Enter a report reference, such as CIR-POL-2026-BPD198.");
      return;
    }
    setReference(normalized);
    setError(null);
    setLooking(true);
    const result = await lookUpReportForErasure(normalized);
    setLooking(false);
    if (result.ok) setLookup({ report: result.report, alreadyErased: result.alreadyErased });
    else setError(result.message);
  }

  function pickRequest(request: ErasureRequest) {
    setReason(`Citizen erasure request of ${day(Date.parse(request.requestedAt))}`);
    void lookUp(request.reference);
  }

  function confirmErase() {
    if (!lookup) return;
    if (reason.trim().length < 3) {
      setError("Give a reason of at least 3 characters, such as the date of the citizen's request.");
      return;
    }
    const target = lookup.report.reference;
    confirmAction({
      title: "Erase This Citizen's Data?",
      message: `The personal details in report ${target} will be removed for good. This cannot be undone.`,
      confirmText: "Erase Data",
      destructive: true,
      onConfirm: () => void erase(target),
    });
  }

  async function erase(target: string) {
    setError(null);
    setErasing(true);
    const result = await eraseCitizenReportData(target, reason);
    setErasing(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
    const files = result.evidenceDeleted === 1 ? "1 photo or file was deleted" : `${result.evidenceDeleted} photos or files were deleted`;
    setDone(`The personal data in report ${target} has been erased. ${files}.`);
    setLookup(null);
    setReference("");
    setReason("");
    void loadRequests();
  }

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <ScreenHeader
        title="Erase Citizen Data"
        subtitle="Remove a citizen's personal details from a report."
        color={ADMIN}
        onBack={() => (router.canGoBack() ? router.back() : router.replace("/(admin)/profile" as any))}
      />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 110, gap: 12 }}>
        <Text style={[styles.sectionTitle, { color: colors.text }]}>Waiting Requests</Text>
        <Text style={[styles.hint, { color: colors.mutedForeground }]}>
          Citizens who asked for their report to be erased. Answer each within one month.
        </Text>
        {requests.state === "loading" ? (
          <View style={styles.slot}><ActivityIndicator color={colors.mutedForeground} accessibilityLabel="Loading requests" /></View>
        ) : requests.state === "failed" ? (
          <View style={styles.inlineRow}>
            <Text style={[styles.message, { color: colors.fatal, flex: 1 }]}>{requests.message}</Text>
            <TouchableOpacity accessibilityRole="button" onPress={() => void loadRequests()} style={[styles.outlineBtn, { borderColor: colors.border }]}>
              <Feather name="refresh-cw" size={15} color={adminText} />
              <Text style={[styles.outlineText, { color: adminText }]}>Try Again</Text>
            </TouchableOpacity>
          </View>
        ) : requests.requests.length === 0 ? (
          <EmptyState icon="inbox" title="No Waiting Requests" text="No citizen is waiting for their data to be erased." />
        ) : (
          requests.requests.map((request) => (
            <TouchableOpacity
              key={request.id}
              accessibilityRole="button"
              accessibilityLabel={`Open request for report ${request.reference}`}
              onPress={() => pickRequest(request)}
              style={[styles.requestRow, { backgroundColor: colors.card, borderColor: colors.border }]}
              activeOpacity={0.84}
            >
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={[styles.requestRef, { color: colors.text }]}>{request.reference}</Text>
                <Text style={[styles.hint, { color: colors.mutedForeground }]}>
                  Asked on {dateTime(request.requestedAt)} · Answer by {day(Date.parse(request.requestedAt) + RESPOND_WITHIN_MS)}
                </Text>
                {request.reason ? <Text style={[styles.hint, { color: colors.text }]} numberOfLines={2}>{request.reason}</Text> : null}
              </View>
              <Feather name="chevron-right" size={18} color={colors.mutedForeground} />
            </TouchableOpacity>
          ))
        )}

        <Text style={[styles.sectionTitle, { color: colors.text, marginTop: 12 }]}>Find a Report</Text>
        <View style={styles.inlineRow}>
          <TextInput
            value={reference}
            onChangeText={(value) => {
              setReference(value.toUpperCase());
              setLookup(null);
              setError(null);
              setDone(null);
            }}
            onSubmitEditing={() => void lookUp()}
            placeholder="Example: CIR-POL-2026-BPD198"
            placeholderTextColor={colors.mutedForeground}
            autoCapitalize="characters"
            autoCorrect={false}
            returnKeyType="search"
            accessibilityLabel="Report reference"
            style={[styles.input, { flex: 1, color: colors.text, backgroundColor: colors.card, borderColor: colors.border }]}
          />
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => void lookUp()}
            disabled={looking}
            style={[styles.fillBtn, styles.lookUpBtn, { backgroundColor: ADMIN }]}
          >
            {looking ? <ActivityIndicator color="#fff" accessibilityLabel="Looking up" /> : <Text style={styles.fillText}>Look Up</Text>}
          </TouchableOpacity>
        </View>

        {error ? <Text style={[styles.message, { color: colors.fatal }]}>{error}</Text> : null}
        {done ? (
          <View style={styles.inlineRow}>
            <Feather name="check-circle" size={18} color={colors.successText} />
            <Text style={[styles.message, { color: colors.successText, flex: 1 }]}>{done}</Text>
          </View>
        ) : null}

        {lookup ? (
          <View style={[styles.panel, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.requestRef, { color: colors.text }]}>{lookup.report.reference}</Text>
            <Text style={[styles.hint, { color: colors.mutedForeground }]}>
              {formatCitizenAgencyLabel(lookup.report.suggestedAgency)} · {formatCitizenIncidentStatus(lookup.report.status)} · Sent {dateTime(lookup.report.submittedAt)}
            </Text>
            {lookup.alreadyErased ? (
              <Text style={[styles.message, { color: colors.mutedForeground }]}>
                The personal data in this report has already been erased. There is nothing more to remove.
              </Text>
            ) : (
              <>
                <Text style={[styles.hint, { color: colors.text }]} numberOfLines={3}>{lookup.report.description}</Text>
                <Text style={[styles.hint, { color: colors.mutedForeground }]} numberOfLines={1}>{lookup.report.location}</Text>

                <Text style={[styles.label, { color: colors.text }]}>What Will Be Erased</Text>
                {ERASED_ITEMS.map((item) => (
                  <View key={item} style={styles.bullet}>
                    <Feather name="minus-circle" size={14} color={colors.fatal} />
                    <Text style={[styles.hint, { color: colors.text, flex: 1 }]}>{item}</Text>
                  </View>
                ))}
                <Text style={[styles.hint, { color: colors.mutedForeground }]}>
                  The report itself stays, without personal details, so the statistics remain correct.
                </Text>

                <Text style={[styles.label, { color: colors.text }]}>Reason</Text>
                <TextInput
                  value={reason}
                  onChangeText={setReason}
                  placeholder="Example: Citizen asked for erasure on 23 Dec"
                  placeholderTextColor={colors.mutedForeground}
                  maxLength={300}
                  accessibilityLabel="Reason for erasure"
                  style={[styles.input, { color: colors.text, backgroundColor: colors.background, borderColor: colors.border }]}
                />
                <TouchableOpacity
                  accessibilityRole="button"
                  onPress={confirmErase}
                  disabled={erasing}
                  style={[styles.fillBtn, { backgroundColor: colors.destructive }]}
                >
                  {erasing ? (
                    <ActivityIndicator color="#fff" accessibilityLabel="Erasing" />
                  ) : (
                    <>
                      <Feather name="trash-2" size={16} color="#fff" />
                      <Text style={styles.fillText}>Erase Data</Text>
                    </>
                  )}
                </TouchableOpacity>
              </>
            )}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  sectionTitle: { fontSize: 16, fontFamily: "Inter_700Bold" },
  hint: { fontSize: 13, fontFamily: "Inter_500Medium", lineHeight: 18 },
  message: { fontSize: 14, fontFamily: "Inter_600SemiBold", lineHeight: 20 },
  label: { fontSize: 13, fontFamily: "Inter_700Bold", marginTop: 6 },
  slot: { height: 64, alignItems: "center", justifyContent: "center" },
  inlineRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  requestRow: { borderWidth: 1, borderRadius: 14, padding: 14, minHeight: 44, flexDirection: "row", alignItems: "center", gap: 10 },
  requestRef: { fontSize: 15, fontFamily: "Inter_700Bold" },
  input: { minHeight: 48, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, fontSize: 14, fontFamily: "Inter_500Medium" },
  fillBtn: { minHeight: 48, borderRadius: 12, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, marginTop: 6 },
  lookUpBtn: { marginTop: 0, width: 104 },
  fillText: { color: "#fff", fontSize: 15, fontFamily: "Inter_700Bold" },
  outlineBtn: { minHeight: 44, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, flexDirection: "row", alignItems: "center", gap: 8 },
  outlineText: { fontSize: 14, fontFamily: "Inter_700Bold" },
  panel: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 8 },
  bullet: { flexDirection: "row", alignItems: "center", gap: 8 },
});
