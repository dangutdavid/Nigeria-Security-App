import { Feather } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useState } from "react";
import {
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ReferModal } from "@/components/ReferModal";
import { useAuth } from "@/context/AuthContext";
import { confirmAction } from "@/utils/confirm";
import { CrimeStatus, CRIME_TYPE_LABELS, CrimeType, useCrimeReports } from "@/context/CrimeReportContext";
import { ScreenHeader } from "@/components/ScreenHeader";
import { useBrandText } from "@/hooks/useBrandText";
import { useColors } from "@/hooks/useColors";
import { usePermissions } from "@/lib/permissions";
import { NotSentNotice } from "@/components/NotSentNotice";

const PRIMARY = "#1A3A6C";

const STATUS_COLORS: Record<CrimeStatus, string> = {
  open: "#E53935",
  investigating: "#F57C00",
  arrested: "#388E3C",
  closed: "#9E9E9E",
};

const STATUS_TRANSITIONS: Record<CrimeStatus, CrimeStatus[]> = {
  open: ["investigating", "closed"],
  investigating: ["arrested", "closed"],
  arrested: ["closed"],
  closed: [],
};

/** "in_progress" -> "In progress": status and severity codes in words. */
function words(code: string) {
  const text = code.replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function timeAgo(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export default function CrimeDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useColors();
  const BRAND_TEXT = useBrandText(PRIMARY);
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user } = useAuth();
  const { getReport, updateReport, unsent, takeTheirs, sendMine } = useCrimeReports();
  const { can } = usePermissions();
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [showRefer, setShowRefer] = useState(false);
  const canRefer = can("refer", "crime_report");

  const report = getReport(id ?? "");

  if (!report) {
    return (
      <View style={[styles.root, { backgroundColor: colors.background, alignItems: "center", justifyContent: "center" }]}>
        <Text style={{ color: colors.mutedForeground, fontSize: 16, fontFamily: "Inter_400Regular" }}>Report not found</Text>
        <TouchableOpacity onPress={() => router.back()} style={{ marginTop: 16, minHeight: 44, justifyContent: "center" }}>
          <Text style={{ color: BRAND_TEXT, fontSize: 14, fontFamily: "Inter_600SemiBold" }}>Go Back</Text>
        </TouchableOpacity>
      </View>
    );
  }

  async function changeStatus(newStatus: CrimeStatus) {
    if (!report) return;
    setSaving(true);
    await updateReport(report.id, {
      status: newStatus,
      ...(newStatus === "closed" ? { closedAt: new Date().toISOString() } : {}),
    });
    setSaving(false);
  }

  async function addNote() {
    if (!report || !note.trim()) return;
    const updated = report.notes ? `${report.notes}\n[${new Date().toLocaleString()}] ${user?.name}: ${note.trim()}` : `[${new Date().toLocaleString()}] ${user?.name}: ${note.trim()}`;
    await updateReport(report.id, { notes: updated });
    setNote("");
  }

  const nextStatuses = report ? STATUS_TRANSITIONS[report.status] : [];

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      {/* Header */}
      <ScreenHeader
        title={report.title}
        subtitle={report.caseNumber}
        color={PRIMARY}
        right={
          <View style={[styles.statusChip, { backgroundColor: "rgba(255,255,255,0.2)" }]}>
            <Text style={[styles.statusChipText, { color: "#fff" }]}>{words(report.status)}</Text>
          </View>
        }
      />

      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]} showsVerticalScrollIndicator={false}>
        <NotSentNotice info={unsent.get(report.id)} onTakeTheirs={() => takeTheirs(report.id)} onSendMine={() => sendMine(report.id)} />
        {/* Severity + type */}
        <View style={[styles.metaRow, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={[styles.metaItem, { borderRightWidth: 1, borderRightColor: colors.border }]}>
            <Text style={[styles.metaLabel, { color: colors.mutedForeground }]}>Crime Type</Text>
            <Text style={[styles.metaValue, { color: colors.text }]}>{CRIME_TYPE_LABELS[report.crimeType as CrimeType]}</Text>
          </View>
          <View style={[styles.metaItem, { borderRightWidth: 1, borderRightColor: colors.border }]}>
            <Text style={[styles.metaLabel, { color: colors.mutedForeground }]}>Severity</Text>
            <Text style={[styles.metaValue, { color: colors.text }]}>{words(report.severity)}</Text>
          </View>
          <View style={styles.metaItem}>
            <Text style={[styles.metaLabel, { color: colors.mutedForeground }]}>Reported</Text>
            <Text style={[styles.metaValue, { color: colors.text }]}>{timeAgo(report.reportedAt)}</Text>
          </View>
        </View>

        {/* Details */}
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.cardSectionTitle, { color: colors.text }]}>Incident Details</Text>
          <View style={{ gap: 8 }}>
            {[
              { label: "Location", value: `${report.location}, ${report.lga}, ${report.state}` },
              ...(report.plate ? [{ label: "Vehicle Plate", value: report.plate }] : []),
              ...(report.vehicleDescription ? [{ label: "Vehicle", value: report.vehicleDescription }] : []),
              { label: "Reported By", value: report.reportedByName },
              ...(report.assignedToName ? [{ label: "Assigned To", value: report.assignedToName }] : []),
            ].map((f) => (
              <View key={f.label} style={[styles.detailRow, { borderBottomColor: colors.border }]}>
                <Text style={[styles.detailLabel, { color: colors.mutedForeground }]}>{f.label}</Text>
                <Text style={[styles.detailValue, { color: colors.text }]}>{f.value}</Text>
              </View>
            ))}
          </View>
          {report.description ? (
            <View style={{ marginTop: 12 }}>
              <Text style={[styles.detailLabel, { color: colors.mutedForeground, marginBottom: 4 }]}>Description</Text>
              <Text style={[{ fontSize: 14, fontFamily: "Inter_400Regular", color: colors.text, lineHeight: 20 }]}>{report.description}</Text>
            </View>
          ) : null}
        </View>

        {/* Suspects */}
        {report.suspects.length > 0 && (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.cardSectionTitle, { color: colors.text }]}>Suspects ({report.suspects.length})</Text>
            {report.suspects.map((s) => (
              <View key={s.id} style={[styles.suspectRow, { backgroundColor: colors.muted, borderColor: colors.border }]}>
                <View style={[styles.suspectStatus, { backgroundColor: s.status === "arrested" ? "#388E3C22" : s.status === "released" ? "#9E9E9E22" : "#E5393522" }]}>
                  <Text style={{ fontSize: 11, fontFamily: "Inter_600SemiBold", color: colors.text }}>
                    {words(s.status)}
                  </Text>
                </View>
                <Text style={{ fontSize: 13, fontFamily: "Inter_400Regular", color: colors.text, flex: 1 }}>{s.description}</Text>
              </View>
            ))}
          </View>
        )}

        {/* Status Update */}
        {nextStatuses.length > 0 && (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.cardSectionTitle, { color: colors.text }]}>Update Status</Text>
            <View style={{ flexDirection: "row", gap: 10 }}>
              {nextStatuses.map((s) => (
                <TouchableOpacity
                  key={s}
                  style={[styles.statusBtn, { backgroundColor: STATUS_COLORS[s] + "22", borderColor: STATUS_COLORS[s] + "44", opacity: saving ? 0.6 : 1 }]}
                  onPress={() => {
                    confirmAction({
                      title: `Mark As ${words(s)}?`,
                      message: `Change the case status to ${words(s)}?`,
                      confirmText: `Mark ${words(s)}`,
                      onConfirm: () => changeStatus(s),
                    });
                  }}
                  disabled={saving}
                >
                  <Text style={{ fontSize: 13, fontFamily: "Inter_700Bold", color: colors.text }}>
                    → {s.charAt(0).toUpperCase() + s.slice(1)}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
        )}

        {/* Cross-agency referral */}
        {canRefer && (
          <TouchableOpacity
            style={[styles.referBtn, { backgroundColor: colors.card, borderColor: BRAND_TEXT + "55" }]}
            onPress={() => setShowRefer(true)}
          >
            <View style={[styles.referIcon, { backgroundColor: PRIMARY + "15" }]}>
              <Feather name="git-pull-request" size={18} color={BRAND_TEXT} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.referTitle, { color: colors.text }]}>Refer to Another Agency</Text>
              <Text style={[styles.referSub, { color: colors.mutedForeground }]}>Share this case with another agency</Text>
            </View>
            <Feather name="chevron-right" size={20} color={colors.mutedForeground} />
          </TouchableOpacity>
        )}

        {/* Notes */}
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.cardSectionTitle, { color: colors.text }]}>Case Notes</Text>
          {report.notes ? (
            <Text style={{ fontSize: 13, fontFamily: "Inter_400Regular", color: colors.text, lineHeight: 20, marginBottom: 12 }}>{report.notes}</Text>
          ) : (
            <Text style={{ fontSize: 13, fontFamily: "Inter_400Regular", color: colors.mutedForeground, marginBottom: 12 }}>No notes yet.</Text>
          )}
          <View style={{ gap: 8 }}>
            <TextInput
              value={note}
              onChangeText={setNote}
              placeholder="Add a note..."
              placeholderTextColor={colors.mutedForeground}
              multiline
              style={[styles.noteInput, { backgroundColor: colors.muted, borderColor: colors.border, color: colors.text }]}
            />
            <TouchableOpacity
              style={[styles.addNoteBtn, { backgroundColor: note.trim() ? PRIMARY : colors.muted }]}
              onPress={addNote}
              disabled={!note.trim()}
            >
              <Text style={{ color: note.trim() ? "#fff" : colors.mutedForeground, fontSize: 14, fontFamily: "Inter_600SemiBold" }}>Add Note</Text>
            </TouchableOpacity>
          </View>
        </View>
      </ScrollView>

      <ReferModal
        visible={showRefer}
        onClose={() => setShowRefer(false)}
        recordType="crime_report"
        recordId={report.id}
        snapshot={{
          title: report.title,
          plate: report.plate,
          severity: report.severity,
          location: `${report.location}, ${report.lga}, ${report.state}`,
          summary: report.description,
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  statusChip: { borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4, marginLeft: 8 },
  statusChipText: { fontSize: 12, fontFamily: "Inter_700Bold" },
  content: { padding: 14, gap: 12 },
  metaRow: { flexDirection: "row", borderWidth: 1, borderRadius: 14, overflow: "hidden" },
  metaItem: { flex: 1, padding: 12, alignItems: "center" },
  metaLabel: { fontSize: 12, fontFamily: "Inter_400Regular", marginBottom: 3 },
  metaValue: { fontSize: 13, fontFamily: "Inter_700Bold", textAlign: "center" },
  card: { borderWidth: 1, borderRadius: 14, padding: 14, gap: 8 },
  cardSectionTitle: { fontSize: 15, fontFamily: "Inter_700Bold", marginBottom: 4 },
  detailRow: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 8, borderBottomWidth: 1, gap: 12 },
  detailLabel: { fontSize: 13, fontFamily: "Inter_400Regular" },
  detailValue: { fontSize: 13, fontFamily: "Inter_600SemiBold", textAlign: "right", flex: 1 },
  suspectRow: { flexDirection: "row", alignItems: "flex-start", gap: 10, borderRadius: 10, borderWidth: 1, padding: 10 },
  suspectStatus: { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3 },
  statusBtn: { flex: 1, borderWidth: 1, borderRadius: 10, paddingVertical: 12, alignItems: "center", minHeight: 44 },
  noteInput: { borderWidth: 1, borderRadius: 12, padding: 12, fontSize: 13, fontFamily: "Inter_400Regular", minHeight: 70, textAlignVertical: "top" },
  addNoteBtn: { borderRadius: 12, paddingVertical: 12, alignItems: "center" },
  referBtn: { flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1, borderRadius: 14, padding: 14 },
  referIcon: { width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center" },
  referTitle: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  referSub: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 2 },
});
