import { Feather } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useEffect, useState } from "react";
import { ActivityIndicator, Image, Linking, Platform, ScrollView, Share, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { QrCode } from "@/components/QrCode";
import { ScreenHeader } from "@/components/ScreenHeader";
import { useColors } from "@/hooks/useColors";
import { useReadableColor } from "@/hooks/useReadableColor";
import {
  AGENCY_NAMES,
  certificateLink,
  certificatePdfUrl,
  ROLE_NAMES,
  verifyCertificate,
  type Certificate,
  type Signatory,
} from "@/services/trainingApi";
import { notify } from "@/utils/confirm";

const NAVY = "#0F1B2D";
const GOLD = "#C8960C";
const EMBLEM = require("../../assets/images/emblem.jpg");

/**
 * An e-certificate, looked up on the server by its code: this page is also
 * where a QR code or a shared link lands, so it doubles as the public check
 * that a certificate is genuine.
 */
export default function CertificateScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const green = useReadableColor("#1B5E3B");
  const { id } = useLocalSearchParams<{ id: string }>();
  const code = typeof id === "string" ? id.trim().toUpperCase() : "";

  const [certificate, setCertificate] = useState<Certificate | null>(null);
  const [signatory, setSignatory] = useState<Signatory>({ name: null, title: "Head of Training" });
  const [error, setError] = useState("");

  useEffect(() => {
    if (!code) return;
    void verifyCertificate(code).then((answer) => {
      if (answer.ok) {
        setCertificate(answer.data.certificate);
        if (answer.data.signatory) setSignatory(answer.data.signatory);
      }
      else setError(answer.status === 404 ? "No certificate has this code. Check every letter and number." : answer.error);
    });
  }, [code]);

  const link = certificate ? certificateLink(certificate.id) : null;

  async function download() {
    const url = certificate ? certificatePdfUrl(certificate.id) : null;
    if (!url) {
      notify("Download not available", "The certificate file needs a connection to the server.");
      return;
    }
    if (Platform.OS === "web") window.open(url, "_blank", "noopener");
    else await Linking.openURL(url).catch(() => notify("Download not available", "The file could not be opened on this phone."));
  }

  async function share() {
    if (!certificate) return;
    const message = `${certificate.holderName} completed "${certificate.courseTitle}" on the Safety & Security Platform. Certificate code ${certificate.id}.${link ? ` Check it here: ${link}` : ""}`;
    try {
      await Share.share({ message });
    } catch (failure) {
      if ((failure as { name?: string })?.name !== "AbortError") notify("Sharing not available", message);
    }
  }

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <ScreenHeader title="E-Certificate" subtitle={code || undefined} color={NAVY} />
      <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 28 }]}>
        {!certificate && !error ? <ActivityIndicator style={{ marginTop: 24 }} color={colors.infoText} /> : null}
        {error ? (
          <View style={[styles.panel, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Feather name="alert-circle" size={30} color="#C0392B" />
            <Text style={[styles.heading, { color: colors.text }]}>Certificate not found</Text>
            <Text style={[styles.body, { color: colors.mutedForeground }]}>{error}</Text>
          </View>
        ) : null}

        {certificate ? (
          <>
            <View style={[styles.verified, { borderColor: green }]}>
              <Feather name="check-circle" size={18} color={green} />
              <Text style={[styles.verifiedText, { color: green }]}>Genuine: issued by the Safety & Security Platform</Text>
            </View>

            {/* The certificate keeps its own light paper look in both themes. */}
            <View style={styles.paper} accessible accessibilityLabel={`E-certificate for ${certificate.holderName}, ${certificate.courseTitle}`}>
              <View style={styles.band}>
                <Image
                  source={EMBLEM}
                  style={styles.emblem}
                  accessibilityLabel="Safety & Security Platform emblem"
                />
                <Text style={styles.bandTitle}>SAFETY & SECURITY PLATFORM</Text>
                <Text style={styles.bandSub}>E-Learning Programme</Text>
              </View>
              <View style={styles.inner}>
                <Feather name="award" size={38} color={GOLD} />
                <Text style={styles.certTitle}>Certificate of Completion</Text>
                <Text style={styles.certSmall}>This certifies that</Text>
                <Text style={styles.holder}>{certificate.holderName}</Text>
                <View style={styles.rule} />
                <Text style={styles.certSmall}>has successfully completed the e-learning course</Text>
                <Text style={styles.course}>{certificate.courseTitle}</Text>
                <Text style={styles.certMeta}>
                  Score {certificate.score} of {certificate.total} ({Math.round((certificate.score / certificate.total) * 100)}%) ·{" "}
                  {new Intl.DateTimeFormat(undefined, { dateStyle: "long" }).format(new Date(certificate.issuedAt))}
                </Text>
                <Text style={styles.certMeta}>
                  {ROLE_NAMES[certificate.role] ?? certificate.role}
                  {certificate.agency ? ` · ${AGENCY_NAMES[certificate.agency] ?? certificate.agency.toUpperCase()}` : ""}
                </Text>
                <View style={styles.sign}>
                  {signatory.name ? (
                    <Text style={styles.signName}>{signatory.name}</Text>
                  ) : (
                    <Text style={styles.signNote}>Signed electronically</Text>
                  )}
                  <View style={styles.signLine} />
                  <Text style={styles.signTitle}>{signatory.title}</Text>
                  <Text style={styles.codeLabel}>Safety & Security Platform</Text>
                </View>
                <View style={styles.foot}>
                  <View style={styles.footCopy}>
                    <Text style={styles.codeLabel}>Certificate code</Text>
                    <Text style={styles.code} selectable>{certificate.id}</Text>
                    {link ? <Text style={styles.codeLabel}>Scan the code to check it is genuine.</Text> : null}
                  </View>
                  {link ? <QrCode value={link} size={124} label="QR code that opens this certificate's check page" /> : null}
                </View>
              </View>
            </View>

            <TouchableOpacity style={styles.button} onPress={() => void download()}>
              <Feather name="download" size={17} color="#fff" />
              <Text style={styles.buttonText}>Download PDF</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.button, styles.grey]} onPress={() => void share()}>
              <Feather name="share-2" size={17} color="#fff" />
              <Text style={styles.buttonText}>Share Certificate</Text>
            </TouchableOpacity>
          </>
        ) : null}
        <TouchableOpacity style={[styles.button, styles.plain]} onPress={() => router.push("/training" as never)}>
          <Feather name="book-open" size={17} color={colors.infoText} />
          <Text style={[styles.buttonText, { color: colors.infoText }]}>E-Learning Courses</Text>
        </TouchableOpacity>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { padding: 16, gap: 14 },
  panel: { borderWidth: 1, borderRadius: 16, padding: 20, gap: 10, alignItems: "center" },
  heading: { fontFamily: "Inter_700Bold", fontSize: 18 },
  body: { fontFamily: "Inter_500Medium", fontSize: 14, lineHeight: 20, textAlign: "center" },
  verified: { flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderRadius: 12, padding: 12 },
  verifiedText: { flex: 1, fontFamily: "Inter_700Bold", fontSize: 13 },
  paper: { backgroundColor: "#FFFFFF", borderWidth: 3, borderColor: NAVY, borderRadius: 6, overflow: "hidden" },
  band: { backgroundColor: NAVY, paddingVertical: 14, paddingHorizontal: 60, minHeight: 64, alignItems: "center", justifyContent: "center", borderBottomWidth: 2, borderBottomColor: GOLD },
  emblem: { position: "absolute", left: 10, top: 10, width: 44, height: 44, borderRadius: 4 },
  sign: { alignItems: "center", alignSelf: "stretch", marginTop: 16, gap: 2 },
  signName: { color: NAVY, fontFamily: "Inter_500Medium", fontStyle: "italic", fontSize: 16 },
  signNote: { color: "#4A5868", fontFamily: "Inter_500Medium", fontStyle: "italic", fontSize: 12 },
  signLine: { height: 1, width: "62%", backgroundColor: "#1C2733", marginVertical: 3 },
  signTitle: { color: "#1C2733", fontFamily: "Inter_700Bold", fontSize: 12 },
  bandTitle: { color: "#FFFFFF", fontFamily: "Inter_700Bold", fontSize: 13, letterSpacing: 1.2 },
  bandSub: { color: "#D9E2EC", fontFamily: "Inter_500Medium", fontSize: 11, marginTop: 2 },
  inner: { padding: 20, alignItems: "center", gap: 6 },
  certTitle: { color: NAVY, fontFamily: "Inter_700Bold", fontSize: 22, textAlign: "center", marginTop: 4 },
  certSmall: { color: "#4A5868", fontFamily: "Inter_500Medium", fontSize: 13, textAlign: "center", marginTop: 6 },
  holder: { color: "#0F4C81", fontFamily: "Inter_700Bold", fontSize: 24, textAlign: "center" },
  rule: { height: 1, alignSelf: "stretch", marginHorizontal: 30, backgroundColor: GOLD },
  course: { color: "#1C2733", fontFamily: "Inter_700Bold", fontSize: 17, textAlign: "center", lineHeight: 23 },
  certMeta: { color: "#3D4B5C", fontFamily: "Inter_500Medium", fontSize: 12, textAlign: "center" },
  foot: { alignSelf: "stretch", flexDirection: "row", alignItems: "center", gap: 12, marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderTopColor: "#E3E8EE" },
  footCopy: { flex: 1, gap: 2 },
  codeLabel: { color: "#4A5868", fontFamily: "Inter_500Medium", fontSize: 11 },
  code: { color: NAVY, fontFamily: "Inter_700Bold", fontSize: 16, letterSpacing: 0.5 },
  button: {
    minHeight: 50,
    borderRadius: 14,
    backgroundColor: "#0F4C81",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  grey: { backgroundColor: "#475569" },
  plain: { backgroundColor: "#0F4C8112", borderWidth: 1, borderColor: "#0F4C8140" },
  buttonText: { color: "#fff", fontFamily: "Inter_700Bold", fontSize: 15 },
});
