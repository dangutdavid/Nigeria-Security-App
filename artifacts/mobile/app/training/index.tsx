import { Feather } from "@expo/vector-icons";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ScreenHeader } from "@/components/ScreenHeader";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import { savedCertificates, type SavedCertificate } from "@/services/savedCertificates";
import { listCourses, myCertificates, type CourseSummary } from "@/services/trainingApi";

const LEADER_ROLES = ["supervisor", "commander", "admin", "super_admin"];

/**
 * E-Learning: the courses for the user's role, the e-certificates they hold,
 * and a box to check anyone's certificate by its code.
 */
export default function TrainingScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user } = useAuth();
  const signedIn = !!user;

  const [courses, setCourses] = useState<CourseSummary[] | null>(null);
  const [held, setHeld] = useState<SavedCertificate[]>([]);
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState("");

  const load = useCallback(async () => {
    setError("");
    const [list, mine, local] = await Promise.all([
      listCourses(signedIn),
      signedIn ? myCertificates() : Promise.resolve(null),
      savedCertificates(),
    ]);
    if (list.ok) setCourses(list.data.courses);
    else setError(list.error);
    const fromServer = mine?.ok ? mine.data.certificates : [];
    const seen = new Set(fromServer.map((item) => item.id));
    // On a shared phone, list only this account's certificates when signed in.
    setHeld(signedIn ? fromServer : [...fromServer, ...local.filter((item) => !seen.has(item.id))]);
  }, [signedIn]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const certifiedIn = new Set(held.map((item) => item.courseId));
  const yours = courses?.filter((course) => course.required) ?? [];
  const others = courses?.filter((course) => !course.required) ?? [];
  const done = yours.filter((course) => certifiedIn.has(course.id)).length;

  function checkCode() {
    const value = code.trim().toUpperCase();
    if (!/^CERT-[A-Z0-9]{10}$/.test(value)) {
      setCodeError("Enter the code exactly as printed, for example CERT-7KQ2M9XH4P.");
      return;
    }
    setCodeError("");
    router.push({ pathname: "/certificate/[id]", params: { id: value } });
  }

  const courseRow = (course: CourseSummary) => {
    const certified = certifiedIn.has(course.id);
    return (
      <TouchableOpacity
        key={course.id}
        accessibilityRole="button"
        accessibilityLabel={`${course.title}${certified ? ", certified" : ""}`}
        style={[styles.course, { backgroundColor: colors.card, borderColor: colors.border }]}
        onPress={() => router.push({ pathname: "/training/[id]", params: { id: course.id } })}
        activeOpacity={0.86}
      >
        <View style={[styles.courseIcon, { backgroundColor: certified ? "#E8F8EE" : "#0F4C8114" }]}>
          <Feather name={certified ? "award" : "book-open"} size={22} color={certified ? "#1B5E3B" : colors.infoText} />
        </View>
        <View style={styles.courseCopy}>
          <Text style={[styles.courseTitle, { color: colors.text }]}>{course.title}</Text>
          <Text style={[styles.small, { color: colors.mutedForeground }]}>{course.audience}</Text>
          <Text style={[styles.small, { color: colors.mutedForeground }]}>
            {course.lessonCount} lessons · {course.questionCount} questions · about {course.minutes} min
          </Text>
          <View style={styles.tags}>
            {certified ? (
              <View style={[styles.tag, styles.tagDone]}>
                <Text style={[styles.tagText, { color: "#1B5E3B" }]}>Certified</Text>
              </View>
            ) : null}
            {!course.enabled ? (
              <View style={[styles.tag, styles.tagOff]}>
                <Text style={[styles.tagText, { color: "#7A2E0E" }]}>Switched Off</Text>
              </View>
            ) : null}
          </View>
        </View>
        <Feather name="chevron-right" size={20} color={colors.mutedForeground} />
      </TouchableOpacity>
    );
  };

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <ScreenHeader title="E-Learning" subtitle="Learn, pass the quiz, get your e-certificate" />
      <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 28 }]} keyboardShouldPersistTaps="handled">
        {courses === null && !error ? <ActivityIndicator style={{ marginTop: 24 }} color={colors.infoText} /> : null}
        {error ? (
          <View style={[styles.panel, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.heading, { color: colors.text }]}>Courses could not be loaded</Text>
            <Text style={[styles.body, { color: colors.mutedForeground }]}>{error}</Text>
            <TouchableOpacity style={styles.button} onPress={() => void load()}>
              <Text style={styles.buttonText}>Try Again</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {courses && courses.length === 0 ? (
          <View style={[styles.panel, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.heading, { color: colors.text }]}>No courses open right now</Text>
            <Text style={[styles.body, { color: colors.mutedForeground }]}>
              The administrators have not opened any course for you yet. Check again later.
            </Text>
          </View>
        ) : null}

        {yours.length > 0 ? (
          <View style={styles.section}>
            <Text style={[styles.heading, { color: colors.text }]}>{signedIn ? "Your Courses" : "Course for the Public"}</Text>
            <Text style={[styles.body, { color: colors.mutedForeground }]}>
              {signedIn
                ? `${done} of ${yours.length} completed. Pass each quiz with 80% or more to earn its e-certificate.`
                : "Pass the quiz with 80% or more to earn an e-certificate in your name."}
            </Text>
            {yours.map(courseRow)}
          </View>
        ) : null}

        {others.length > 0 ? (
          <View style={styles.section}>
            <Text style={[styles.heading, { color: colors.text }]}>Other Courses</Text>
            <Text style={[styles.body, { color: colors.mutedForeground }]}>Open to you, but not part of your role's training.</Text>
            {others.map(courseRow)}
          </View>
        ) : null}

        {held.length > 0 ? (
          <View style={styles.section}>
            <Text style={[styles.heading, { color: colors.text }]}>My E-Certificates</Text>
            {held.map((item) => (
              <TouchableOpacity
                key={item.id}
                accessibilityRole="button"
                style={[styles.course, { backgroundColor: colors.card, borderColor: colors.border }]}
                onPress={() => router.push({ pathname: "/certificate/[id]", params: { id: item.id } })}
              >
                <Feather name="award" size={22} color="#B7791F" />
                <View style={styles.courseCopy}>
                  <Text style={[styles.courseTitle, { color: colors.text }]}>{item.courseTitle}</Text>
                  <Text style={[styles.small, { color: colors.mutedForeground }]}>
                    {item.holderName} · {new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(item.issuedAt))} · {item.id}
                  </Text>
                </View>
                <Feather name="chevron-right" size={20} color={colors.mutedForeground} />
              </TouchableOpacity>
            ))}
          </View>
        ) : null}

        <View style={[styles.panel, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.heading, { color: colors.text }]}>Check a Certificate</Text>
          <Text style={[styles.body, { color: colors.mutedForeground }]}>
            Type the code printed on an e-certificate to confirm it is genuine.
          </Text>
          <TextInput
            style={[styles.input, { backgroundColor: colors.muted, borderColor: codeError ? "#C0392B" : colors.border, color: colors.text }]}
            value={code}
            onChangeText={(value) => {
              setCode(value.toUpperCase());
              setCodeError("");
            }}
            placeholder="CERT-XXXXXXXXXX"
            placeholderTextColor={colors.mutedForeground}
            autoCapitalize="characters"
            autoCorrect={false}
            returnKeyType="search"
            onSubmitEditing={checkCode}
          />
          {codeError ? <Text style={styles.error}>{codeError}</Text> : null}
          <TouchableOpacity style={styles.button} onPress={checkCode}>
            <Feather name="check-circle" size={17} color="#fff" />
            <Text style={styles.buttonText}>Check Certificate</Text>
          </TouchableOpacity>
        </View>

        {user && LEADER_ROLES.includes(user.role) ? (
          <TouchableOpacity
            style={[styles.button, styles.buttonPlain]}
            onPress={() => router.push("/training-records" as never)}
          >
            <Feather name="users" size={17} color={colors.infoText} />
            <Text style={[styles.buttonText, { color: colors.infoText }]}>
              {user.role === "admin" || user.role === "super_admin" ? "Manage Courses and Records" : "Training Records"}
            </Text>
          </TouchableOpacity>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { padding: 16, gap: 18 },
  section: { gap: 10 },
  panel: { borderWidth: 1, borderRadius: 16, padding: 18, gap: 12 },
  heading: { fontFamily: "Inter_700Bold", fontSize: 18 },
  body: { fontFamily: "Inter_500Medium", fontSize: 13, lineHeight: 19 },
  small: { fontFamily: "Inter_500Medium", fontSize: 12, lineHeight: 17 },
  course: { borderWidth: 1, borderRadius: 14, padding: 14, flexDirection: "row", alignItems: "center", gap: 12, minHeight: 64 },
  courseIcon: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  courseCopy: { flex: 1, gap: 2 },
  courseTitle: { fontFamily: "Inter_700Bold", fontSize: 15, lineHeight: 20 },
  tags: { flexDirection: "row", gap: 6, marginTop: 4 },
  tag: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 3 },
  tagDone: { backgroundColor: "#E8F8EE", borderColor: "#1B5E3B" },
  tagOff: { backgroundColor: "#FDF3E0", borderColor: "#B45309" },
  tagText: { fontFamily: "Inter_700Bold", fontSize: 11 },
  input: { minHeight: 52, borderWidth: 1, borderRadius: 13, paddingHorizontal: 14, fontFamily: "Inter_700Bold", fontSize: 16, letterSpacing: 0.5 },
  error: { color: "#C0392B", fontFamily: "Inter_600SemiBold", fontSize: 12 },
  button: {
    minHeight: 50,
    borderRadius: 14,
    backgroundColor: "#0F4C81",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 16,
  },
  buttonPlain: { backgroundColor: "#0F4C8112", borderWidth: 1, borderColor: "#0F4C8140" },
  buttonText: { color: "#fff", fontFamily: "Inter_700Bold", fontSize: 15 },
});
