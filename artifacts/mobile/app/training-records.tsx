import { Feather } from "@expo/vector-icons";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Switch, Text, TextInput, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ScreenHeader } from "@/components/ScreenHeader";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import { useReadableColor } from "@/hooks/useReadableColor";
import {
  adminCourses,
  AGENCY_NAMES,
  agencyCertificates,
  ROLE_NAMES,
  setCourseEnabled,
  type Certificate,
} from "@/services/trainingApi";
import { confirmAction, notify } from "@/utils/confirm";

type AdminCourse = { id: string; title: string; audience: string; enabled: boolean; certificates: number };

/**
 * Training Records: the e-certificates of the agency's staff (administrators:
 * every agency). Administrators also switch each course on or off here.
 */
export default function TrainingRecordsScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin" || user?.role === "super_admin";
  const amber = useReadableColor("#B45309");

  const [certificates, setCertificates] = useState<Certificate[] | null>(null);
  const [courses, setCourses] = useState<AdminCourse[]>([]);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [switching, setSwitching] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError("");
    const [records, settings] = await Promise.all([agencyCertificates(), isAdmin ? adminCourses() : Promise.resolve(null)]);
    if (records.ok) setCertificates(records.data.certificates);
    else setError(records.error);
    if (settings?.ok) setCourses(settings.data.courses);
  }, [isAdmin]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  function toggle(course: AdminCourse, enabled: boolean) {
    const apply = async () => {
      setSwitching(course.id);
      const answer = await setCourseEnabled(course.id, enabled);
      setSwitching(null);
      if (!answer.ok) {
        notify("Not changed", answer.error);
        return;
      }
      setCourses((prev) => prev.map((item) => (item.id === course.id ? { ...item, enabled } : item)));
    };
    if (enabled) {
      void apply();
      return;
    }
    confirmAction({
      title: "Switch off this course?",
      message: `"${course.title}" will be hidden from ${course.audience.toLowerCase()} and its quiz will take no answers. Certificates already issued stay valid.`,
      confirmText: "Switch Off",
      destructive: true,
      onConfirm: () => void apply(),
    });
  }

  const needle = search.trim().toLowerCase();
  const shown = (certificates ?? []).filter(
    (item) =>
      !needle ||
      [item.holderName, item.courseTitle, item.id, item.agency ?? ""].some((field) => field.toLowerCase().includes(needle)),
  );

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <ScreenHeader
        title={isAdmin ? "Training Management" : "Training Records"}
        subtitle={isAdmin ? "Courses and e-certificates across agencies" : "E-certificates held by your agency's staff"}
      />
      <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 28 }]} keyboardShouldPersistTaps="handled">
        {isAdmin && courses.length > 0 ? (
          <View style={[styles.panel, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.heading, { color: colors.text }]}>Courses</Text>
            <Text style={[styles.body, { color: colors.mutedForeground }]}>
              A course that is switched on is open to its users. Switch one off to take it out of use.
            </Text>
            {courses.map((course) => (
              <View key={course.id} style={[styles.courseRow, { borderTopColor: colors.border }]}>
                <View style={styles.flex}>
                  <Text style={[styles.rowTitle, { color: colors.text }]}>{course.title}</Text>
                  <Text style={[styles.small, { color: colors.mutedForeground }]}>
                    {course.audience} · {course.certificates} certified
                  </Text>
                  <Text style={[styles.small, { color: course.enabled ? colors.text : amber }]}>
                    {course.enabled ? "On: open to users" : "Off: hidden from users"}
                  </Text>
                </View>
                {switching === course.id ? (
                  <ActivityIndicator color={colors.infoText} />
                ) : (
                  <Switch
                    accessibilityLabel={`${course.title} switched ${course.enabled ? "on" : "off"}`}
                    value={course.enabled}
                    onValueChange={(value) => toggle(course, value)}
                    trackColor={{ true: "#1B5E3B", false: "#9AA5B1" }}
                    thumbColor="#FFFFFF"
                  />
                )}
              </View>
            ))}
          </View>
        ) : null}

        <View style={styles.section}>
          <Text style={[styles.heading, { color: colors.text }]}>E-Certificates</Text>
          <TextInput
            style={[styles.input, { backgroundColor: colors.muted, borderColor: colors.border, color: colors.text }]}
            value={search}
            onChangeText={setSearch}
            placeholder="Search by name, course or code"
            placeholderTextColor={colors.mutedForeground}
            autoCorrect={false}
          />
          {certificates === null && !error ? <ActivityIndicator color={colors.infoText} /> : null}
          {error ? <Text style={styles.error}>{error}</Text> : null}
          {certificates && shown.length === 0 ? (
            <Text style={[styles.body, { color: colors.mutedForeground }]}>
              {certificates.length === 0 ? "No e-certificates have been issued yet." : "No certificate matches your search."}
            </Text>
          ) : null}
          {shown.map((item) => (
            <TouchableOpacity
              key={item.id}
              accessibilityRole="button"
              style={[styles.record, { backgroundColor: colors.card, borderColor: colors.border }]}
              onPress={() => router.push({ pathname: "/certificate/[id]", params: { id: item.id } })}
            >
              <Feather name="award" size={20} color="#B7791F" />
              <View style={styles.flex}>
                <Text style={[styles.rowTitle, { color: colors.text }]}>{item.holderName}</Text>
                <Text style={[styles.small, { color: colors.text }]}>{item.courseTitle}</Text>
                <Text style={[styles.small, { color: colors.mutedForeground }]}>
                  {ROLE_NAMES[item.role] ?? item.role}
                  {item.agency ? ` · ${AGENCY_NAMES[item.agency] ?? item.agency.toUpperCase()}` : ""} · {item.score}/{item.total} ·{" "}
                  {new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(item.issuedAt))}
                </Text>
              </View>
              <Feather name="chevron-right" size={18} color={colors.mutedForeground} />
            </TouchableOpacity>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { padding: 16, gap: 18 },
  section: { gap: 10 },
  panel: { borderWidth: 1, borderRadius: 16, padding: 18, gap: 10 },
  heading: { fontFamily: "Inter_700Bold", fontSize: 18 },
  body: { fontFamily: "Inter_500Medium", fontSize: 13, lineHeight: 19 },
  small: { fontFamily: "Inter_500Medium", fontSize: 12, lineHeight: 17 },
  rowTitle: { fontFamily: "Inter_700Bold", fontSize: 14, lineHeight: 19 },
  courseRow: { borderTopWidth: 1, paddingTop: 12, flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56 },
  flex: { flex: 1, gap: 2 },
  input: { minHeight: 48, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, fontFamily: "Inter_500Medium", fontSize: 15 },
  error: { color: "#C0392B", fontFamily: "Inter_600SemiBold", fontSize: 13 },
  record: { borderWidth: 1, borderRadius: 14, padding: 14, flexDirection: "row", alignItems: "center", gap: 12, minHeight: 64 },
});
