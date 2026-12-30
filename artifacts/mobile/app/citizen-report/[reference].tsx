import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ReportPhotos } from "@/components/ReportPhotos";
import { ScreenHeader } from "@/components/ScreenHeader";
import { useAgencyBrand } from "@/context/AgencyContext";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import {
  formatCitizenAgencyLabel,
  formatCitizenIncidentStatus,
  type CitizenIncidentReceipt,
  type CitizenIncidentStatus,
} from "@/services/citizenIncidentApi";
import { addReportNote, getReportById, rejectReport, type StaffChangeResult } from "@/services/reportRepository";
import { confirmAction, notify } from "@/utils/confirm";

/** Fallback header colours of the agencies that open this screen. */
const BRAND_FALLBACK: Record<string, string> = { frsc: "#1B5E3B", police: "#1A3A6C" };
const NOTE_LIMIT = 2000;

/** "road_crash" -> "Road Crash". */
const words = (code: string) => code.replaceAll("_", " ").replace(/\b\w/g, (char) => char.toUpperCase());

/** "23 Dec, 10:24". */
const when = (iso: string) => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(date);
};

const isFinished = (status: CitizenIncidentStatus) => status === "closed" || status === "rejected";

type Sheet = "note" | "reject" | null;

/**
 * One citizen report, for the FRSC or police staff handling it: what was
 * reported, the photos, the timeline with staff notes, and Add Note / Reject.
 */
export default function CitizenReportScreen() {
  const { reference: param } = useLocalSearchParams<{ reference: string }>();
  const reference = String(param ?? "");
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const agency = user?.agency ?? "frsc";
  const { primary } = useAgencyBrand(agency, { primary: BRAND_FALLBACK[agency] ?? colors.primary });

  const [report, setReport] = useState<CitizenIncidentReceipt | null>(null);
  const [loading, setLoading] = useState(true);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setReport(await getReportById(reference).catch(() => null));
    setLoading(false);
  }, [reference]);

  useEffect(() => {
    void load();
  }, [load]);

  const actorName = user?.name ?? "Agency";
  const agencyLabel = formatCitizenAgencyLabel(agency);

  function openSheet(kind: Exclude<Sheet, null>) {
    setText("");
    setSheet(kind);
  }

  /** A refused change: say why, and when the report has moved on, show it as it is now. */
  async function refused(title: string, result: Extract<StaffChangeResult, { ok: false }>) {
    notify(title, result.error);
    if (result.conflict) {
      setSheet(null);
      await load();
    }
  }

  async function saveNote() {
    if (!text.trim() || saving) return;
    setSaving(true);
    const result = await addReportNote({ reference, text, actorName });
    setSaving(false);
    if (!result.ok) return refused("Note Not Saved", result);
    setReport(result.report);
    setSheet(null);
    setText("");
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
  }

  function askToReject() {
    if (!report || !text.trim() || saving) return;
    const shown = report;
    const reason = text.trim();
    confirmAction({
      title: "Reject This Report?",
      message: "The person who sent it will be told it could not be actioned. Only an administrator can reopen it.",
      confirmText: "Reject Report",
      destructive: true,
      onConfirm: () => void reject(shown, reason),
    });
  }

  async function reject(shown: CitizenIncidentReceipt, reason: string) {
    setSaving(true);
    const result = await rejectReport({ reference, expectedStatus: shown.status, actorName, actorAgencyLabel: agencyLabel });
    if (!result.ok) {
      setSaving(false);
      return refused("Report Not Rejected", result);
    }
    setReport(result.report);
    const noted = await addReportNote({ reference, text: `Reason for rejecting: ${reason}`, actorName });
    setSaving(false);
    setSheet(null);
    setText("");
    if (noted.ok) {
      setReport(noted.report);
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
    } else {
      notify("Reason Not Saved", `The report was rejected, but the reason could not be saved. ${noted.error} Add the reason as a note.`);
    }
  }

  if (!report) {
    return (
      <View style={[styles.root, { backgroundColor: colors.background }]}>
        <ScreenHeader title="Citizen Report" subtitle={reference} color={primary} />
        <View style={styles.center}>
          {loading ? (
            <ActivityIndicator color={colors.mutedForeground} />
          ) : (
            <>
              <Feather name="alert-circle" size={32} color={colors.mutedForeground} />
              <Text style={[styles.centerText, { color: colors.text }]}>This report could not be loaded.</Text>
              <Text style={[styles.centerHint, { color: colors.mutedForeground }]}>Check your connection and try again.</Text>
              <TouchableOpacity accessibilityRole="button" onPress={() => void load()} style={[styles.outlineBtn, { borderColor: colors.border }]}>
                <Feather name="refresh-cw" size={15} color={colors.text} />
                <Text style={[styles.outlineBtnText, { color: colors.text }]}>Try Again</Text>
              </TouchableOpacity>
            </>
          )}
        </View>
      </View>
    );
  }

  const status = statusLook(report.status, colors);
  const timeline = [...(report.timeline ?? [])].reverse();
  const details = [
    { label: "Location", value: report.location },
    ...(report.lga || report.state ? [{ label: "Area", value: [report.lga, report.state].filter(Boolean).join(", ") }] : []),
    { label: "How Urgent", value: words(report.emergencyLevel) },
    ...(report.vehicleRegistration ? [{ label: "Vehicle", value: report.vehicleRegistration }] : []),
    { label: "Sent", value: when(report.submittedAt) },
  ];

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <ScreenHeader title={words(report.incidentType)} subtitle={report.reference} color={primary} />
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 32 }]}>
        <View style={[styles.section, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={[styles.statusPill, { backgroundColor: status.bg }]}>
            <Text style={[styles.statusText, { color: status.text }]}>{formatCitizenIncidentStatus(report.status)}</Text>
          </View>
          <Text style={[styles.description, { color: colors.text }]}>{report.description}</Text>
          {details.map((row) => (
            <View key={row.label} style={[styles.detailRow, { borderTopColor: colors.border }]}>
              <Text style={[styles.detailLabel, { color: colors.mutedForeground }]}>{row.label}</Text>
              <Text style={[styles.detailValue, { color: colors.text }]}>{row.value}</Text>
            </View>
          ))}
        </View>

        <View style={[styles.section, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <ReportPhotos reference={report.reference} devicePhotoUri={report.photoUri} />
        </View>

        <View style={styles.actions}>
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => openSheet("note")}
            disabled={saving}
            style={[styles.fillBtn, { backgroundColor: primary }]}
          >
            <Feather name="edit-3" size={16} color="#fff" />
            <Text style={styles.fillBtnText}>Add Note</Text>
          </TouchableOpacity>
          {!isFinished(report.status) ? (
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => openSheet("reject")}
              disabled={saving}
              style={[styles.fillBtn, { backgroundColor: colors.destructive }]}
            >
              <Feather name="x-circle" size={16} color="#fff" />
              <Text style={styles.fillBtnText}>Reject Report</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        <View style={[styles.section, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>Timeline</Text>
          {timeline.length === 0 ? (
            <Text style={[styles.detailLabel, { color: colors.mutedForeground }]}>Nothing has happened on this report yet.</Text>
          ) : (
            timeline.map((entry, index) => (
              <View key={entry.id} style={[styles.entry, index > 0 && { borderTopWidth: 1, borderTopColor: colors.border }]}>
                {entry.internal ? (
                  <View style={styles.noteTag}>
                    <Feather name="lock" size={12} color={colors.infoText} />
                    <Text style={[styles.noteTagText, { color: colors.infoText }]}>Staff Note</Text>
                  </View>
                ) : null}
                <Text style={[styles.entryText, { color: colors.text }]}>{entry.action}</Text>
                <Text style={[styles.entryMeta, { color: colors.mutedForeground }]}>
                  {[entry.action.includes(entry.by) ? "" : entry.by, when(entry.timestamp)].filter(Boolean).join(" · ")}
                </Text>
              </View>
            ))
          )}
        </View>
      </ScrollView>

      <Modal visible={sheet !== null} animationType="slide" transparent onRequestClose={() => { if (!saving) setSheet(null); }}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.backdrop}>
          <View style={[styles.sheet, { backgroundColor: colors.card, paddingBottom: insets.bottom + 16 }]}>
            <View style={styles.sheetHead}>
              <Text style={[styles.sheetTitle, { color: colors.text }]}>{sheet === "reject" ? "Reject Report" : "Add Note"}</Text>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Close"
                onPress={() => setSheet(null)}
                disabled={saving}
                style={styles.closeBtn}
              >
                <Feather name="x" size={22} color={colors.text} />
              </TouchableOpacity>
            </View>
            <Text style={[styles.sheetHint, { color: colors.mutedForeground }]}>
              {sheet === "reject"
                ? "Say why this report is being rejected. The reason is kept for staff; the person who sent the report is told it could not be actioned."
                : "Notes are for staff only. The person who sent the report does not see them."}
            </Text>
            <TextInput
              value={text}
              onChangeText={setText}
              placeholder={sheet === "reject" ? "Reason for rejecting" : "Write a note"}
              placeholderTextColor={colors.mutedForeground}
              accessibilityLabel={sheet === "reject" ? "Reason for rejecting" : "Note"}
              multiline
              maxLength={NOTE_LIMIT}
              editable={!saving}
              style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.background }]}
            />
            <TouchableOpacity
              accessibilityRole="button"
              onPress={sheet === "reject" ? askToReject : () => void saveNote()}
              disabled={!text.trim() || saving}
              style={[
                styles.fillBtn,
                { backgroundColor: sheet === "reject" ? colors.destructive : primary, opacity: !text.trim() || saving ? 0.5 : 1 },
              ]}
            >
              <View style={styles.iconSlot}>
                {saving ? <ActivityIndicator color="#fff" size="small" /> : <Feather name={sheet === "reject" ? "x-circle" : "check"} size={16} color="#fff" />}
              </View>
              <Text style={styles.fillBtnText}>{sheet === "reject" ? "Reject Report" : "Save Note"}</Text>
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

function statusLook(status: CitizenIncidentStatus, colors: ReturnType<typeof useColors>) {
  if (status === "rejected") return { bg: colors.muted, text: colors.mutedForeground };
  if (status === "resolved" || status === "closed") return { bg: colors.successLight, text: colors.successText };
  if (status === "submitted") return { bg: colors.warningLight, text: colors.warningText };
  return { bg: colors.infoLight, text: colors.infoText };
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: 14, gap: 12 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, padding: 24 },
  centerText: { fontSize: 16, fontFamily: "Inter_600SemiBold", textAlign: "center" },
  centerHint: { fontSize: 13, fontFamily: "Inter_400Regular", textAlign: "center" },
  section: { borderWidth: 1, borderRadius: 14, padding: 14, gap: 10 },
  sectionTitle: { fontSize: 15, fontFamily: "Inter_700Bold" },
  statusPill: { alignSelf: "flex-start", borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 },
  statusText: { fontSize: 12, fontFamily: "Inter_700Bold" },
  description: { fontSize: 14, fontFamily: "Inter_400Regular", lineHeight: 21 },
  detailRow: { flexDirection: "row", justifyContent: "space-between", gap: 12, paddingTop: 8, borderTopWidth: 1 },
  detailLabel: { fontSize: 13, fontFamily: "Inter_400Regular" },
  detailValue: { fontSize: 13, fontFamily: "Inter_600SemiBold", flex: 1, textAlign: "right" },
  actions: { flexDirection: "row", gap: 10 },
  fillBtn: { flex: 1, minHeight: 48, borderRadius: 12, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingHorizontal: 14 },
  fillBtnText: { color: "#fff", fontSize: 14, fontFamily: "Inter_700Bold" },
  outlineBtn: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 16, marginTop: 6 },
  outlineBtnText: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  entry: { paddingVertical: 10, gap: 3 },
  noteTag: { flexDirection: "row", alignItems: "center", gap: 5 },
  noteTagText: { fontSize: 11, fontFamily: "Inter_700Bold" },
  entryText: { fontSize: 14, fontFamily: "Inter_500Medium", lineHeight: 20 },
  entryMeta: { fontSize: 12, fontFamily: "Inter_400Regular" },
  backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.45)" },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 16, gap: 12 },
  sheetHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sheetTitle: { fontSize: 18, fontFamily: "Inter_700Bold" },
  closeBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center", marginRight: -10 },
  sheetHint: { fontSize: 13, fontFamily: "Inter_400Regular", lineHeight: 19 },
  input: { minHeight: 110, borderWidth: 1, borderRadius: 12, padding: 12, fontSize: 14, fontFamily: "Inter_400Regular", textAlignVertical: "top" },
  iconSlot: { width: 18, height: 18, alignItems: "center", justifyContent: "center" },
});
