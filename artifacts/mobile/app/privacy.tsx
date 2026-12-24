import { Feather } from "@expo/vector-icons";
import { ScreenHeader } from "@/components/ScreenHeader";
import { useRouter } from "expo-router";
import React from "react";
import { Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";

/**
 * Privacy notice (transparency: GDPR Arts. 13-14, NDPA s.27, PIPEDA
 * Principle 8). Text in [brackets] must be completed by the data controller —
 * see docs/compliance/README.md. Keep in sync with the legal privacy policy.
 * The placeholders show only in development: a published build leaves out any
 * section still waiting for its value.
 */
const CONTROLLER = process.env.EXPO_PUBLIC_DATA_CONTROLLER ?? "[Data controller — name of the operating agency/ministry]";
const DPO_CONTACT = process.env.EXPO_PUBLIC_DPO_CONTACT ?? "[Data protection officer — e-mail and phone]";
// Matches the server default CITIZEN_REPORT_RETENTION_DAYS=2555 (7 years).
const RETENTION_YEARS = process.env.EXPO_PUBLIC_RETENTION_YEARS ?? "7";
const HOSTING = process.env.EXPO_PUBLIC_HOSTING_STATEMENT ?? "[Hosting location and the safeguards for any transfer outside Nigeria — complete before launch.]";

const SECTIONS: Array<{ title: string; body: string[] }> = [
  {
    title: "Who is responsible",
    body: [`${CONTROLLER} is responsible for your information. Contact our data protection officer: ${DPO_CONTACT}.`],
  },
  {
    title: "What we collect when you report",
    body: [
      "What you tell us: the incident type, description, location, and optional photos or vehicle plate.",
      "Your location, if you allow it, so the right agency can respond.",
      "A random code created on your phone, so you can track your report and manage your data. We don't need your name or phone number to accept a report.",
      "An emergency alert sends your current location to the Police, with a callback number only if you type one.",
      "Renewal reminders for your licence and vehicle papers stay on your phone and are never sent to us.",
    ],
  },
  {
    title: "Why we use it",
    body: [
      "To route your report to the responsible agency (such as FRSC or the Police) and to respond to it. This is a public-safety task carried out under law.",
      "To keep services secure and to produce anonymous statistics, such as crash hotspots.",
      "Road alerts show the public how many crashes and hazards were reported in an area of about one kilometre. They never show a report's text, exact position or who sent it.",
    ],
  },
  {
    title: "Who can see it",
    body: [
      "Only officers of the agency handling your report, and platform administrators. The system enforces this in the database itself.",
      "A complaint about an officer goes to the oversight desk. Officers of the agency you name cannot see it unless an administrator passes it to that agency to act on.",
      "Service providers who host and secure the system under contract (hosting, error monitoring, logging, SMS). They may not use your information for anything else.",
    ],
  },
  {
    title: "How long we keep it",
    body: [`Closed reports are kept for up to ${RETENTION_YEARS} years, then personal details are removed and only anonymous statistics remain. Some records must be kept longer by law.`],
  },
  {
    title: "Your rights",
    body: [
      "Get a copy of your report: open Track Report on the phone you used and tap “Download my data”.",
      "Ask for deletion: tap “Request deletion”. We answer within one month. We may keep some information where the law requires it, for example during an investigation.",
      "Correct information, object, or complain: contact the data protection officer. You can also complain to the Nigeria Data Protection Commission (NDPC).",
    ],
  },
  {
    title: "Where it is stored",
    body: [HOSTING],
  },
].filter((section) => __DEV__ || !section.body.some((line) => line.includes("[")));

export default function PrivacyScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
    <ScreenHeader title="How We Use Your Information" />
    <ScrollView style={{ flex: 1 }} contentContainerStyle={[styles.scroll, { paddingTop: 16 }]}>
      {SECTIONS.map((section) => (
        <View key={section.title} style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.cardTitle, { color: colors.text }]}>{section.title}</Text>
          {section.body.map((line) => (
            <Text key={line} style={[styles.body, { color: colors.text }]}>
              {line}
            </Text>
          ))}
        </View>
      ))}
    </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 16, paddingBottom: 48, gap: 12 },
  back: { flexDirection: "row", alignItems: "center", gap: 8 },
  backText: { fontSize: 15, fontFamily: "Inter_500Medium" },
  title: { fontSize: 24, fontFamily: "Inter_700Bold", marginBottom: 4 },
  card: { borderRadius: 14, borderWidth: 1, padding: 16, gap: 8 },
  cardTitle: { fontSize: 16, fontFamily: "Inter_600SemiBold" },
  body: { fontSize: 14, fontFamily: "Inter_400Regular", lineHeight: 21 },
});
