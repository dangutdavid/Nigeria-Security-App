import { Feather } from "@expo/vector-icons";
import { MyDataCard } from "@/components/MyDataCard";
import * as Haptics from "expo-haptics";
import * as ImagePicker from "expo-image-picker";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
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
  CitizenIncidentReceipt,
  CitizenIncidentType,
  formatCitizenAgencyLabel,
  formatCitizenIncidentStatus,
  getCitizenReportCoordinatesText,
  getCitizenReportLocationText,
  getCitizenStatusMessage,
} from "@/services/citizenIncidentApi";
import {
  removeWaitingReport,
  sendWaitingPhoto,
  sendWaitingReports,
  trackCitizenReportByReference,
  WaitingReport,
  watchWaitingReports,
} from "@/services/reportRepository";
import { listReportKeys, type MyReportKey } from "@/services/myReportKeys";
import { citizenHistory } from "@/utils/citizenTimeline";
import { confirmAction, notify } from "@/utils/confirm";

const INCIDENT_TYPE_LABELS: Record<CitizenIncidentType, string> = {
  road_crash: "Road Crash",
  traffic_obstruction: "Traffic Obstruction",
  dangerous_driving: "Dangerous Driving",
  vehicle_breakdown: "Vehicle Breakdown",
  road_hazard: "Road Hazard",
  vehicle_theft: "Vehicle Theft Referral",
  theft: "Theft",
  robbery: "Robbery",
  assault: "Assault",
  missing_vehicle_alert: "Missing Vehicle Alert",
  security_incident: "Security Incident",
  crime: "Crime",
  fire_rescue: "Fire / Rescue",
  disaster_response: "Disaster Response",
  public_threat: "Public Threat",
  crowd_control: "Crowd Control",
  infrastructure_risk: "Infrastructure Risk",
  suspicious_activity: "Suspicious Activity",
  civil_emergency: "Civil Emergency",
  community_safety: "Community Safety",
  security_support_referral: "Security Support Referral",
  vehicle_issue: "Unsafe Vehicle",
  roadworthiness_complaint: "Roadworthiness Complaint",
  dangerous_vehicle: "Dangerous Vehicle",
  vehicle_inspection_concern: "Vehicle Inspection Concern",
  invalid_certificate_concern: "Invalid Certificate Concern",
  commercial_vehicle_safety_issue: "Commercial Vehicle Safety Issue",
  vehicle_documentation_concern: "Vehicle Documentation Concern",
  medical: "Medical Emergency",
  emergency_alert: "Emergency Alert",
  officer_conduct: "Complaint About an Officer",
  other: "Other",
};

// Citizens see plain-language progress, not internal workflow vocabulary
// ("triaged", "assigned"). Agency screens keep the internal terms.
const CITIZEN_STATUS_LABELS: Record<string, string> = {
  submitted: "Received",
  triaged: "Being reviewed",
  assigned: "Team assigned",
  in_progress: "In progress",
  resolved: "Resolved",
  closed: "Closed",
  rejected: "Could not be actioned",
};

function citizenStatusLabel(status: string): string {
  return CITIZEN_STATUS_LABELS[status] ?? formatCitizenIncidentStatus(status as never);
}

export default function TrackReportScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const [reference, setReference] = useState("");
  const [report, setReport] = useState<CitizenIncidentReceipt | null>(null);
  const [searched, setSearched] = useState(false);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState("");
  // Why the server could not be asked. Kept apart from "not found": a lookup
  // that failed says nothing about whether the report exists.
  const [checkError, setCheckError] = useState("");
  // Reports this phone is still holding, and those it has since sent.
  const [waiting, setWaiting] = useState<WaitingReport[]>([]);
  const [sendingNow, setSendingNow] = useState(false);
  useEffect(() => watchWaitingReports(setWaiting), []);
  // References of every report this phone has sent, so a person who lost the
  // receipt can still check it.
  const [sentHere, setSentHere] = useState<MyReportKey[]>([]);
  useEffect(() => {
    void listReportKeys().then(setSentHere);
  }, []);
  const listedAbove = new Set(waiting.map((item) => item.sent?.reference.toUpperCase()).filter(Boolean));
  const sentHereShown = sentHere.filter((key) => !listedAbove.has(key.reference)).slice(0, 10);

  const topPad = insets.top + (Platform.OS === "web" ? 16 : 0);

  // A shared link (/track-report?ref=...) opens with that reference looked up.
  const { ref: linkedRef } = useLocalSearchParams<{ ref?: string }>();
  useEffect(() => {
    const linked = typeof linkedRef === "string" ? linkedRef.trim().toUpperCase() : "";
    if (!/^[A-Z0-9-]{4,40}$/.test(linked)) return;
    setReference(linked);
    void handleSearch(linked);
    // Only when the link changes; handleSearch reads nothing else that matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedRef]);

  async function sendNow() {
    setSendingNow(true);
    await sendWaitingReports();
    setSendingNow(false);
  }

  function remove(item: WaitingReport) {
    // If the phone cannot store the change the report simply stays listed.
    const drop = () => void removeWaitingReport(item.submission.clientId).catch(() => undefined);
    if (item.sent || item.refusedReason) return drop();
    confirmAction({
      title: "Delete this report?",
      message: "It has not been sent. Deleting it means no agency will ever receive it.",
      confirmText: "Delete",
      destructive: true,
      onConfirm: drop,
    });
  }

  async function addPhotoAgain(item: WaitingReport) {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (permission.status !== "granted") {
      notify("Permission needed", "Please allow photo access to attach an image.");
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.7 });
    if (result.canceled || !result.assets[0]) return;
    if (!(await sendWaitingPhoto(item.submission.clientId, result.assets[0].uri))) {
      notify("Photo not sent", "The photo could not be sent. Check your connection and try again.");
    }
  }

  async function handleSearch(lookFor = reference) {
    const normalized = lookFor.trim().toUpperCase();
    if (!normalized) {
      setError("Enter your report reference number.");
      setReport(null);
      setSearched(false);
      return;
    }

    setSearching(true);
    setError("");
    setCheckError("");
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    try {
      const result = await trackCitizenReportByReference(normalized);
      setReport(result);
      setSearched(true);
      if (result) {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
    } catch (failure) {
      setReport(null);
      setSearched(false);
      setCheckError(failure instanceof Error ? failure.message : "The report could not be checked.");
    } finally {
      setSearching(false);
    }
  }

  return (
    <KeyboardAvoidingView
      style={[styles.root, { backgroundColor: colors.background }]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <View style={[styles.header, { paddingTop: topPad + 12 }]}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Go back" onPress={() => router.back()} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
          <Feather name="arrow-left" size={22} color="#fff" />
        </TouchableOpacity>
        <View style={styles.headerCopy}>
          <Text style={styles.headerTitle}>Track Report</Text>
          <Text style={styles.headerSub}>Check the status of your report</Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 28 }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {waiting.length > 0 ? (
          <View style={[styles.searchCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.title, { color: colors.text }]}>Reports kept on this phone</Text>
            {waiting.some((item) => !item.sent && !item.refusedReason) ? (
              <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>
                A report marked "Not sent yet" has not reached any agency. The app sends it by itself when it is
                open and the connection is back. For a life-threatening emergency, call 112 now.
              </Text>
            ) : null}
            {waiting.map((item) => {
              const { submission, sent, refusedReason } = item;
              const pill = sent ? styles.sentPill : refusedReason ? styles.refusedPill : styles.waitingPill;
              return (
                <View key={submission.clientId} style={[styles.waitingItem, { borderTopColor: colors.border }]}>
                  <View style={[styles.statusPill, pill]}>
                    <Text style={[styles.statusPillText, { color: "#111827" }]}>
                      {sent ? "Sent" : refusedReason ? "Could not be sent" : "Not sent yet"}
                    </Text>
                  </View>
                  <Text style={[styles.waitingWhat, { color: colors.text }]}>
                    {INCIDENT_TYPE_LABELS[submission.incidentType]} · {submission.location}
                  </Text>
                  {sent ? (
                    <Text style={[styles.subtitle, { color: colors.text }]} selectable>
                      Reference number: {sent.reference}
                    </Text>
                  ) : (
                    <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>
                      {refusedReason
                        ? `The server did not accept this report (${refusedReason}). No agency has received it: please report it again.`
                        : `Saved ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(item.savedAt))}. It has no reference number yet.`}
                    </Text>
                  )}
                  {sent && item.photoNotSent ? (
                    <Text style={styles.errorText}>The photo was not sent with this report. Add it again.</Text>
                  ) : null}
                  <View style={styles.waitingActions}>
                    {sent ? (
                      <TouchableOpacity
                        style={styles.smallButton}
                        onPress={() => {
                          setReference(sent.reference);
                          void handleSearch(sent.reference);
                        }}
                      >
                        <Text style={styles.smallButtonText}>View Status</Text>
                      </TouchableOpacity>
                    ) : null}
                    {sent && item.photoNotSent ? (
                      <TouchableOpacity style={styles.smallButton} onPress={() => addPhotoAgain(item)}>
                        <Text style={styles.smallButtonText}>Add Photo</Text>
                      </TouchableOpacity>
                    ) : null}
                    {!sent && !refusedReason ? (
                      <TouchableOpacity style={[styles.smallButton, sendingNow && { opacity: 0.7 }]} onPress={sendNow} disabled={sendingNow}>
                        {sendingNow ? <ActivityIndicator color="#fff" size="small" /> : null}
                        <Text style={styles.smallButtonText}>Send Now</Text>
                      </TouchableOpacity>
                    ) : null}
                    <TouchableOpacity style={[styles.smallButton, styles.smallButtonPlain]} onPress={() => remove(item)}>
                      <Text style={[styles.smallButtonText, { color: "#0F4C81" }]}>
                        {sent || refusedReason ? "Remove From List" : "Delete"}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              );
            })}
          </View>
        ) : null}

        <View style={[styles.searchCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.title, { color: colors.text }]}>Enter report reference</Text>
          <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>
            Type the reference you were given when you sent your report.
          </Text>

          <TextInput
            style={[styles.input, { backgroundColor: colors.muted, borderColor: error ? "#C0392B" : colors.border, color: colors.text }]}
            value={reference}
            onChangeText={(value) => {
              setReference(value.toUpperCase());
              setError("");
            }}
            placeholder="Example: CIR-ABC123"
            placeholderTextColor={colors.mutedForeground}
            autoCapitalize="characters"
            autoCorrect={false}
            returnKeyType="search"
            onSubmitEditing={() => handleSearch()}
          />
          {error ? <Text style={styles.errorText}>{error}</Text> : null}

          <TouchableOpacity
            style={[styles.searchButton, searching && { opacity: 0.7 }]}
            onPress={() => handleSearch()}
            disabled={searching}
            activeOpacity={0.86}
          >
            {searching ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <>
                <Feather name="file-text" size={18} color="#fff" />
                <Text style={styles.searchText}>Find Report</Text>
              </>
            )}
          </TouchableOpacity>
        </View>

        {sentHereShown.length > 0 ? (
          <View style={[styles.searchCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.title, { color: colors.text }]}>Sent from this phone</Text>
            {sentHereShown.map((key) => (
              <TouchableOpacity
                key={key.reference}
                accessibilityRole="button"
                accessibilityLabel={`Check report ${key.reference}`}
                style={[styles.sentHereRow, { borderTopColor: colors.border }]}
                onPress={() => {
                  setReference(key.reference);
                  void handleSearch(key.reference);
                }}
              >
                <View style={styles.sentHereCopy}>
                  <Text style={[styles.waitingWhat, { color: colors.text }]}>{key.reference}</Text>
                  <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>
                    Sent {new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(key.submittedAt))}
                  </Text>
                </View>
                <Feather name="chevron-right" size={18} color={colors.mutedForeground} />
              </TouchableOpacity>
            ))}
          </View>
        ) : null}

        {checkError ? (
          <View style={[styles.notFoundCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={styles.notFoundIcon}>
              <Feather name="wifi-off" size={30} color="#C0392B" />
            </View>
            <Text style={[styles.notFoundTitle, { color: colors.text }]}>Could not check the report</Text>
            <Text style={[styles.notFoundText, { color: colors.mutedForeground }]}>
              {checkError} This does not mean the report is missing. Try again in a moment.
            </Text>
            <TouchableOpacity style={styles.smallButton} onPress={() => void handleSearch()} disabled={searching}>
              <Text style={styles.smallButtonText}>Try Again</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {searched && !report ? (
          <View style={[styles.notFoundCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={styles.notFoundIcon}>
              <Feather name="alert-circle" size={30} color="#C0392B" />
            </View>
            <Text style={[styles.notFoundTitle, { color: colors.text }]}>Report not found</Text>
            <Text style={[styles.notFoundText, { color: colors.mutedForeground }]}>
              We could not find a report with that reference. Check it and try again.
            </Text>
          </View>
        ) : null}

        {report ? <ReportDetails report={report} colors={colors} /> : null}
        {report ? <MyDataCard reference={report.reference} /> : null}

        <TouchableOpacity style={styles.homeButton} onPress={() => router.replace("/")}>
          <Feather name="home" size={17} color={colors.infoText} />
          <Text style={[styles.homeText, { color: colors.infoText }]}>Back to Home</Text>
        </TouchableOpacity>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function ReportDetails({
  report,
  colors,
}: {
  report: CitizenIncidentReceipt;
  colors: ReturnType<typeof useColors>;
}) {
  const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  const submittedAt = when.format(new Date(report.submittedAt));
  const history = citizenHistory(report.timeline);
  const coordinates = getCitizenReportCoordinatesText(report);
  const area = [report.lga, report.state].filter(Boolean).join(", ");

  return (
    <View style={[styles.detailCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={styles.detailHeader}>
        <View style={styles.detailIcon}>
          <Feather name="check-circle" size={24} color="#1B5E3B" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.detailTitle, { color: colors.text }]}>Report Found</Text>
          <Text style={[styles.detailSub, { color: colors.mutedForeground }]}>
            {getCitizenStatusMessage(report.status)}
          </Text>
        </View>
      </View>

      <View style={styles.statusPill}>
        <Text style={styles.statusPillText}>{citizenStatusLabel(report.status)}</Text>
      </View>

      <View style={styles.infoList}>
        <InfoRow label="Reference number" value={report.reference} />
        <InfoRow label="Incident type" value={INCIDENT_TYPE_LABELS[report.incidentType]} />
        <InfoRow label="Submitted" value={submittedAt} />
        <InfoRow label="Handling agency" value={formatCitizenAgencyLabel(report.suggestedAgency)} />
        <InfoRow
          label="How urgent"
          value={report.emergencyLevel.charAt(0).toUpperCase() + report.emergencyLevel.slice(1)}
        />
        <InfoRow label="Current status" value={citizenStatusLabel(report.status)} />
        <InfoRow label="Location" value={getCitizenReportLocationText(report)} />
        {area ? <InfoRow label="Area" value={area} /> : null}
        {coordinates ? <InfoRow label="Coordinates" value={coordinates} /> : null}
        <InfoRow label="Location source" value={report.locationSource === "gps" ? "GPS captured" : "Manual location"} />
      </View>

      {history.length > 0 ? (
        <View style={styles.history}>
          <Text style={[styles.historyTitle, { color: colors.text }]}>History</Text>
          {history.map((item, index) => {
            const latest = index === history.length - 1;
            return (
              <View key={item.id} style={styles.historyRow}>
                <View style={styles.historyRail}>
                  <View style={[styles.historyDot, { backgroundColor: latest ? colors.infoText : colors.mutedForeground }]} />
                  {latest ? null : <View style={[styles.historyLine, { backgroundColor: colors.border }]} />}
                </View>
                <View style={styles.historyCopy}>
                  <Text style={[styles.historyLabel, { color: colors.text }]}>{item.label}</Text>
                  <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>{when.format(new Date(item.timestamp))}</Text>
                </View>
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  const colors = useColors();
  return (
    <View style={styles.infoRow}>
      <Text style={[styles.infoLabel, { color: colors.mutedForeground }]}>{label}</Text>
      <Text style={[styles.infoValue, { color: colors.text }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    backgroundColor: "#0F4C81",
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingBottom: 16,
  },
  headerCopy: { flex: 1, marginLeft: 12 },
  headerTitle: { color: "#fff", fontFamily: "Inter_700Bold", fontSize: 22 },
  headerSub: { color: "rgba(255,255,255,0.9)", fontFamily: "Inter_500Medium", fontSize: 13, marginTop: 2 },
  scroll: { padding: 16, gap: 16 },
  searchCard: { borderWidth: 1, borderRadius: 16, padding: 18, gap: 12 },
  title: { fontFamily: "Inter_700Bold", fontSize: 20 },
  subtitle: { fontFamily: "Inter_500Medium", fontSize: 13, lineHeight: 19 },
  input: {
    minHeight: 52,
    borderWidth: 1,
    borderRadius: 13,
    paddingHorizontal: 14,
    fontFamily: "Inter_700Bold",
    fontSize: 16,
    letterSpacing: 0.5,
  },
  errorText: { color: "#C0392B", fontFamily: "Inter_600SemiBold", fontSize: 12 },
  searchButton: {
    minHeight: 52,
    borderRadius: 14,
    backgroundColor: "#0F4C81",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
  },
  searchText: { color: "#fff", fontFamily: "Inter_700Bold", fontSize: 15 },
  notFoundCard: { borderWidth: 1, borderRadius: 16, padding: 20, alignItems: "center", gap: 10 },
  notFoundIcon: {
    width: 58,
    height: 58,
    borderRadius: 20,
    backgroundColor: "#FEE8E8",
    alignItems: "center",
    justifyContent: "center",
  },
  notFoundTitle: { fontFamily: "Inter_700Bold", fontSize: 18 },
  notFoundText: { fontFamily: "Inter_500Medium", fontSize: 13, lineHeight: 19, textAlign: "center" },
  detailCard: { borderWidth: 1, borderRadius: 16, padding: 18, gap: 16 },
  detailHeader: { flexDirection: "row", gap: 12, alignItems: "center" },
  detailIcon: {
    width: 52,
    height: 52,
    borderRadius: 16,
    backgroundColor: "#E8F8EE",
    alignItems: "center",
    justifyContent: "center",
  },
  detailTitle: { fontFamily: "Inter_700Bold", fontSize: 18 },
  detailSub: { fontFamily: "Inter_500Medium", fontSize: 13, lineHeight: 19, marginTop: 3 },
  statusPill: {
    alignSelf: "flex-start",
    backgroundColor: "#0F4C8118",
    borderColor: "#0F4C8140",
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 13,
    paddingVertical: 7,
  },
  statusPillText: { color: "#0F4C81", fontFamily: "Inter_700Bold", fontSize: 12 },
  infoList: { gap: 11 },
  history: { borderTopWidth: 1, borderTopColor: "rgba(107,114,128,0.18)", paddingTop: 14 },
  historyTitle: { fontFamily: "Inter_700Bold", fontSize: 15, marginBottom: 10 },
  historyRow: { flexDirection: "row", gap: 12 },
  historyRail: { width: 12, alignItems: "center" },
  historyDot: { width: 12, height: 12, borderRadius: 6, marginTop: 3 },
  historyLine: { width: 2, flex: 1, marginTop: 2 },
  historyCopy: { flex: 1, paddingBottom: 14 },
  historyLabel: { fontFamily: "Inter_700Bold", fontSize: 14, lineHeight: 19 },
  infoRow: {
    borderTopWidth: 1,
    borderTopColor: "rgba(107,114,128,0.18)",
    paddingTop: 11,
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 16,
  },
  infoLabel: { color: "#6B7280", fontFamily: "Inter_600SemiBold", fontSize: 12, flex: 0.9 },
  infoValue: { color: "#111827", fontFamily: "Inter_700Bold", fontSize: 12, textAlign: "right", flex: 1.1 },
  homeButton: {
    minHeight: 50,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#0F4C8140",
    backgroundColor: "#0F4C8112",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  homeText: { fontFamily: "Inter_700Bold", fontSize: 15 },
  waitingItem: { borderTopWidth: 1, paddingTop: 12, gap: 8 },
  sentHereRow: { borderTopWidth: 1, minHeight: 52, paddingTop: 10, flexDirection: "row", alignItems: "center", gap: 8 },
  sentHereCopy: { flex: 1 },
  waitingWhat: { fontFamily: "Inter_700Bold", fontSize: 14, lineHeight: 19 },
  waitingPill: { backgroundColor: "#FDF3E0", borderColor: "#B45309" },
  sentPill: { backgroundColor: "#E8F8EE", borderColor: "#1B5E3B" },
  refusedPill: { backgroundColor: "#FEE8E8", borderColor: "#C0392B" },
  waitingActions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  smallButton: {
    minHeight: 44,
    borderRadius: 12,
    paddingHorizontal: 14,
    backgroundColor: "#0F4C81",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  smallButtonPlain: { backgroundColor: "#0F4C8112", borderWidth: 1, borderColor: "#0F4C8140" },
  smallButtonText: { color: "#fff", fontFamily: "Inter_700Bold", fontSize: 13 },
});
