import { Feather } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import type { ScrollViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ScreenHeader } from "@/components/ScreenHeader";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import { useReadableColor } from "@/hooks/useReadableColor";
import { saveCertificate } from "@/services/savedCertificates";
import { getCourse, submitQuiz, type Course, type QuizResult } from "@/services/trainingApi";

type Stage = { kind: "lesson"; index: number } | { kind: "quiz" } | { kind: "result"; result: QuizResult };

/** One course: its lessons one by one, then the quiz, then the marked result. */
export default function CourseScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user } = useAuth();
  const signedIn = !!user;
  const { id } = useLocalSearchParams<{ id: string }>();
  const scrollRef = useRef<ScrollViewInstance>(null);
  const green = useReadableColor("#1B5E3B");
  const red = useReadableColor("#C0392B");

  const [course, setCourse] = useState<Course | null>(null);
  const [error, setError] = useState("");
  const [stage, setStage] = useState<Stage>({ kind: "lesson", index: 0 });
  const [answers, setAnswers] = useState<Array<number | undefined>>([]);
  const [name, setName] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");

  useEffect(() => {
    if (typeof id !== "string") return;
    void getCourse(id, signedIn).then((answer) => {
      if (answer.ok) setCourse(answer.data.course);
      else setError(answer.status === 404 ? "This course is not available to you, or it has been switched off." : answer.error);
    });
  }, [id, signedIn]);

  function go(next: Stage) {
    setStage(next);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }

  if (!course) {
    return (
      <View style={[styles.root, { backgroundColor: colors.background }]}>
        <ScreenHeader title="E-Learning" />
        <View style={styles.scroll}>
          {error ? (
            <View style={[styles.panel, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Text style={[styles.heading, { color: colors.text }]}>Course not available</Text>
              <Text style={[styles.body, { color: colors.mutedForeground }]}>{error}</Text>
              <TouchableOpacity style={styles.button} onPress={() => router.replace("/training" as never)}>
                <Text style={styles.buttonText}>All Courses</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <ActivityIndicator style={{ marginTop: 24 }} color={colors.infoText} />
          )}
        </View>
      </View>
    );
  }

  const total = course.questions.length;
  const answered = answers.filter((answer) => answer !== undefined).length;
  const needName = !signedIn;
  const nameOk = !needName || /^\p{L}[\p{L} .'-]{1,79}$/u.test(name.trim());

  async function send() {
    if (!course) return;
    if (answered < total) {
      setSendError(`Answer every question first: ${total - answered} still to go.`);
      return;
    }
    if (!nameOk) {
      setSendError("Enter your full name as it should appear on the e-certificate.");
      return;
    }
    setSending(true);
    setSendError("");
    const answer = await submitQuiz(course.id, answers as number[], needName ? name.trim() : undefined, signedIn);
    setSending(false);
    if (!answer.ok) {
      setSendError(answer.error);
      return;
    }
    // A citizen has no account: the phone remembers their certificates. Staff ones are on the server.
    if (answer.data.certificate && !signedIn) await saveCertificate(answer.data.certificate);
    go({ kind: "result", result: answer.data });
  }

  const header = (subtitle: string, onBack?: () => void) => <ScreenHeader title={course.title} subtitle={subtitle} onBack={onBack} />;

  // ---- Lessons
  if (stage.kind === "lesson") {
    const lesson = course.lessons[stage.index]!;
    const last = stage.index === course.lessons.length - 1;
    const progress = (stage.index + 1) / (course.lessons.length + 1);
    return (
      <View style={[styles.root, { backgroundColor: colors.background }]}>
        {header(`Lesson ${stage.index + 1} of ${course.lessons.length}`)}
        <View style={[styles.track, { backgroundColor: colors.border }]}>
          <View style={[styles.fill, { width: `${progress * 100}%` }]} />
        </View>
        <ScrollView ref={scrollRef} contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 28 }]}>
          {stage.index === 0 ? (
            <View style={[styles.panel, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Text style={[styles.kicker, { color: colors.infoText }]}>About This Course</Text>
              <Text style={[styles.body, { color: colors.text }]}>{course.summary}</Text>
              <Text style={[styles.body, { color: colors.mutedForeground }]}>
                {course.lessons.length} short lessons, then a quiz of {total} questions. Score {Math.round(course.passMark * 100)}% or
                more to earn your e-certificate. About {course.minutes} minutes.
              </Text>
            </View>
          ) : null}
          <View style={[styles.panel, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.kicker, { color: colors.infoText }]}>Lesson {stage.index + 1}</Text>
            <Text style={[styles.title, { color: colors.text }]}>{lesson.title}</Text>
            {lesson.points.map((point, index) => (
              <View key={index} style={styles.point}>
                <View style={[styles.dot, { backgroundColor: colors.infoText }]} />
                <Text style={[styles.pointText, { color: colors.text }]}>{point}</Text>
              </View>
            ))}
          </View>
          <View style={styles.row}>
            {stage.index > 0 ? (
              <TouchableOpacity style={[styles.button, styles.buttonPlain, styles.flex]} onPress={() => go({ kind: "lesson", index: stage.index - 1 })}>
                <Feather name="chevron-left" size={17} color={colors.infoText} />
                <Text style={[styles.buttonText, { color: colors.infoText }]}>Previous</Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity
              style={[styles.button, styles.flex]}
              onPress={() => go(last ? { kind: "quiz" } : { kind: "lesson", index: stage.index + 1 })}
            >
              <Text style={styles.buttonText}>{last ? "Start Quiz" : "Next Lesson"}</Text>
              <Feather name={last ? "edit-3" : "chevron-right"} size={17} color="#fff" />
            </TouchableOpacity>
          </View>
        </ScrollView>
      </View>
    );
  }

  // ---- Quiz
  if (stage.kind === "quiz") {
    return (
      <View style={[styles.root, { backgroundColor: colors.background }]}>
        {header(`Quiz · ${answered} of ${total} answered`, () => go({ kind: "lesson", index: course.lessons.length - 1 }))}
        <View style={[styles.track, { backgroundColor: colors.border }]}>
          <View style={[styles.fill, { width: `${(answered / total) * 100}%` }]} />
        </View>
        <ScrollView ref={scrollRef} contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 28 }]} keyboardShouldPersistTaps="handled">
          {needName ? (
            <View style={[styles.panel, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Text style={[styles.heading, { color: colors.text }]}>Your Name</Text>
              <Text style={[styles.body, { color: colors.mutedForeground }]}>As it should appear on your e-certificate.</Text>
              <TextInput
                style={[styles.input, { backgroundColor: colors.muted, borderColor: colors.border, color: colors.text }]}
                value={name}
                onChangeText={setName}
                placeholder="Full name"
                placeholderTextColor={colors.mutedForeground}
                autoCapitalize="words"
                maxLength={80}
              />
            </View>
          ) : null}
          {course.questions.map((question, qi) => (
            <View key={question.id} style={[styles.panel, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Text style={[styles.kicker, { color: colors.infoText }]}>Question {qi + 1} of {total}</Text>
              <Text style={[styles.question, { color: colors.text }]}>{question.text}</Text>
              {question.options.map((option, oi) => {
                const chosen = answers[qi] === oi;
                return (
                  <TouchableOpacity
                    key={oi}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: chosen }}
                    style={[
                      styles.option,
                      { borderColor: chosen ? "#0F4C81" : colors.border, backgroundColor: chosen ? "#0F4C81" : colors.background },
                    ]}
                    onPress={() => {
                      setAnswers((prev) => {
                        const next = [...prev];
                        next[qi] = oi;
                        return next;
                      });
                      setSendError("");
                    }}
                  >
                    <View style={[styles.radio, { borderColor: chosen ? "#fff" : colors.mutedForeground }]}>
                      {chosen ? <View style={styles.radioOn} /> : null}
                    </View>
                    <Text style={[styles.optionText, { color: chosen ? "#fff" : colors.text }]}>{option}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          ))}
          {sendError ? <Text style={[styles.error, { color: red }]}>{sendError}</Text> : null}
          <TouchableOpacity style={[styles.button, sending && { opacity: 0.7 }]} onPress={() => void send()} disabled={sending}>
            {sending ? <ActivityIndicator color="#fff" /> : <Feather name="send" size={17} color="#fff" />}
            <Text style={styles.buttonText}>Submit Answers</Text>
          </TouchableOpacity>
        </ScrollView>
      </View>
    );
  }

  // ---- Result
  const { result } = stage;
  const percent = Math.round((result.score / result.total) * 100);
  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      {header(result.passed ? "Passed" : "Not passed yet", () => router.replace("/training" as never))}
      <ScrollView ref={scrollRef} contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 28 }]}>
        <View style={[styles.panel, styles.center, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={[styles.badge, { backgroundColor: result.passed ? "#E8F8EE" : "#FEE8E8" }]}>
            <Feather name={result.passed ? "award" : "rotate-ccw"} size={34} color={result.passed ? "#1B5E3B" : "#C0392B"} />
          </View>
          <Text style={[styles.score, { color: colors.text }]}>
            {result.score} of {result.total} ({percent}%)
          </Text>
          <Text style={[styles.body, styles.centerText, { color: colors.mutedForeground }]}>
            {result.passed
              ? result.alreadyHeld
                ? "You passed again. You already hold the e-certificate for this course."
                : "Well done. Your e-certificate has been issued."
              : `You need ${Math.round(course.passMark * 100)}% to pass. Read the explanations below, review the lessons and try again.`}
          </Text>
          {result.certificate ? (
            <TouchableOpacity
              style={[styles.button, styles.full]}
              onPress={() => router.push({ pathname: "/certificate/[id]", params: { id: result.certificate!.id } })}
            >
              <Feather name="award" size={17} color="#fff" />
              <Text style={styles.buttonText}>View E-Certificate</Text>
            </TouchableOpacity>
          ) : (
            <View style={[styles.row, styles.full]}>
              <TouchableOpacity style={[styles.button, styles.buttonPlain, styles.flex]} onPress={() => go({ kind: "lesson", index: 0 })}>
                <Text style={[styles.buttonText, { color: colors.infoText }]}>Review Lessons</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.button, styles.flex]}
                onPress={() => {
                  setAnswers([]);
                  go({ kind: "quiz" });
                }}
              >
                <Text style={styles.buttonText}>Try Again</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>

        <Text style={[styles.heading, { color: colors.text }]}>Your Answers</Text>
        {course.questions.map((question, qi) => {
          const marked = result.results[qi];
          if (!marked) return null;
          return (
            <View key={question.id} style={[styles.panel, { backgroundColor: colors.card, borderColor: marked.correct ? "#1B5E3B55" : "#C0392B55" }]}>
              <View style={styles.markRow}>
                <Feather name={marked.correct ? "check-circle" : "x-circle"} size={18} color={marked.correct ? green : red} />
                <Text style={[styles.kicker, { color: marked.correct ? green : red }]}>
                  {marked.correct ? "Correct" : "Not correct"}
                </Text>
              </View>
              <Text style={[styles.question, { color: colors.text }]}>{question.text}</Text>
              {!marked.correct ? (
                <Text style={[styles.body, { color: colors.text }]}>
                  Right answer: <Text style={styles.bold}>{question.options[marked.answer]}</Text>
                </Text>
              ) : null}
              <Text style={[styles.body, { color: colors.mutedForeground }]}>{marked.explain}</Text>
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { padding: 16, gap: 14 },
  panel: { borderWidth: 1, borderRadius: 16, padding: 18, gap: 10 },
  center: { alignItems: "center" },
  centerText: { textAlign: "center" },
  full: { alignSelf: "stretch" },
  kicker: { fontFamily: "Inter_700Bold", fontSize: 12, letterSpacing: 0.4 },
  title: { fontFamily: "Inter_700Bold", fontSize: 21, lineHeight: 27 },
  heading: { fontFamily: "Inter_700Bold", fontSize: 17 },
  body: { fontFamily: "Inter_500Medium", fontSize: 14, lineHeight: 21 },
  bold: { fontFamily: "Inter_700Bold" },
  point: { flexDirection: "row", gap: 12, alignItems: "flex-start" },
  dot: { width: 7, height: 7, borderRadius: 4, marginTop: 8 },
  pointText: { flex: 1, fontFamily: "Inter_500Medium", fontSize: 15, lineHeight: 23 },
  track: { height: 5 },
  fill: { height: 5, backgroundColor: "#C8960C" },
  row: { flexDirection: "row", gap: 10 },
  flex: { flex: 1 },
  question: { fontFamily: "Inter_700Bold", fontSize: 15, lineHeight: 21 },
  option: { minHeight: 48, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, flexDirection: "row", alignItems: "center", gap: 12 },
  optionText: { flex: 1, fontFamily: "Inter_600SemiBold", fontSize: 14, lineHeight: 19 },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  radioOn: { width: 10, height: 10, borderRadius: 5, backgroundColor: "#fff" },
  input: { minHeight: 52, borderWidth: 1, borderRadius: 13, paddingHorizontal: 14, fontFamily: "Inter_600SemiBold", fontSize: 16 },
  error: { color: "#C0392B", fontFamily: "Inter_600SemiBold", fontSize: 13 },
  badge: { width: 72, height: 72, borderRadius: 24, alignItems: "center", justifyContent: "center" },
  score: { fontFamily: "Inter_700Bold", fontSize: 26 },
  markRow: { flexDirection: "row", alignItems: "center", gap: 6 },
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
