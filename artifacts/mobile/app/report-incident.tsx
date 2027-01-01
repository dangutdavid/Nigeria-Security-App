import { Feather } from "@expo/vector-icons";
import { randomId } from "@/utils/randomId";
import { rememberReportKey } from "@/services/myReportKeys";
import * as Haptics from "expo-haptics";
import * as ImagePicker from "expo-image-picker";
import * as Location from "expo-location";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import type { ScrollViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAgency } from "@/context/AgencyContext";
import { useColors } from "@/hooks/useColors";
import { useReadableColor } from "@/hooks/useReadableColor";
import {
  BuiltInCitizenAgencyRoute,
  CitizenAgencyRoute,
  CitizenEmergencyLevel,
  CitizenLocationSource,
  CitizenIncidentReceipt,
  CitizenIncidentType,
  formatCitizenAgencyLabel,
} from "@/services/citizenIncidentApi";
import {
  keepReportForLater,
  KeptSubmission,
  removeWaitingReport,
  sendCitizenReport,
  sendWaitingReports,
  SendResult,
  WaitingReport,
  watchWaitingReports,
} from "@/services/reportRepository";
import { uploadReportPhoto } from "@/services/evidenceRepository";
import { dial } from "@/utils/dial";
import { notify } from "@/utils/confirm";
import { shareReference } from "@/utils/shareReference";
import { describePosition } from "@/utils/distance";

// Broad, citizen-friendly categories shown first; the detailed type grid is
// filtered by the chosen category so a stressed reporter never faces all
// thirty types at once.
type TypeCategory = "road" | "crime" | "emergency" | "vehicle";

const TYPE_CATEGORIES: Array<{
  key: TypeCategory;
  label: string;
  hint: string;
  icon: keyof typeof Feather.glyphMap;
}> = [
  { key: "road", label: "Road & Traffic", hint: "Crash, hazard, breakdown", icon: "truck" },
  { key: "crime", label: "Crime & Security", hint: "Theft, assault, suspicious activity", icon: "shield" },
  { key: "emergency", label: "Fire & Emergency", hint: "Fire, disaster, medical", icon: "alert-octagon" },
  { key: "vehicle", label: "Vehicle & Documents", hint: "Unsafe vehicle, certificates", icon: "clipboard" },
];

const CATEGORY_FOR_AGENCY: Record<BuiltInCitizenAgencyRoute, TypeCategory> = {
  frsc: "road",
  police: "crime",
  civil_defence: "emergency",
  vio: "vehicle",
};

const INCIDENT_TYPES: Array<{
  value: CitizenIncidentType;
  label: string;
  agency: BuiltInCitizenAgencyRoute;
  icon: keyof typeof Feather.glyphMap;
}> = [
  { value: "road_crash", label: "Road Crash", agency: "frsc", icon: "truck" },
  { value: "traffic_obstruction", label: "Traffic Obstruction", agency: "frsc", icon: "slash" },
  { value: "dangerous_driving", label: "Dangerous Driving", agency: "frsc", icon: "alert-triangle" },
  { value: "vehicle_breakdown", label: "Vehicle Breakdown", agency: "frsc", icon: "tool" },
  { value: "road_hazard", label: "Road Hazard", agency: "frsc", icon: "alert-circle" },
  { value: "vehicle_theft", label: "Vehicle Theft", agency: "police", icon: "radio" },
  { value: "crime", label: "Crime", agency: "police", icon: "shield" },
  { value: "theft", label: "Theft", agency: "police", icon: "archive" },
  { value: "robbery", label: "Robbery", agency: "police", icon: "alert-octagon" },
  { value: "assault", label: "Assault", agency: "police", icon: "user-x" },
  { value: "missing_vehicle_alert", label: "Missing Vehicle", agency: "police", icon: "search" },
  { value: "security_incident", label: "Security Incident", agency: "police", icon: "shield" },
  { value: "fire_rescue", label: "Fire / Rescue", agency: "civil_defence", icon: "alert-octagon" },
  { value: "disaster_response", label: "Disaster Response", agency: "civil_defence", icon: "cloud-lightning" },
  { value: "public_threat", label: "Public Threat", agency: "civil_defence", icon: "alert-triangle" },
  { value: "crowd_control", label: "Crowd Control", agency: "civil_defence", icon: "users" },
  { value: "infrastructure_risk", label: "Infrastructure Risk", agency: "civil_defence", icon: "home" },
  { value: "suspicious_activity", label: "Suspicious Activity", agency: "police", icon: "eye" },
  { value: "civil_emergency", label: "Civil Emergency", agency: "civil_defence", icon: "life-buoy" },
  { value: "community_safety", label: "Community Safety", agency: "civil_defence", icon: "shield" },
  { value: "security_support_referral", label: "Security Support", agency: "civil_defence", icon: "git-pull-request" },
  { value: "vehicle_issue", label: "Unsafe Vehicle", agency: "vio", icon: "clipboard" },
  { value: "roadworthiness_complaint", label: "Roadworthiness Complaint", agency: "vio", icon: "clipboard" },
  { value: "dangerous_vehicle", label: "Dangerous Vehicle", agency: "vio", icon: "alert-triangle" },
  { value: "vehicle_inspection_concern", label: "Inspection Concern", agency: "vio", icon: "check-square" },
  { value: "invalid_certificate_concern", label: "Invalid Certificate", agency: "vio", icon: "award" },
  { value: "commercial_vehicle_safety_issue", label: "Commercial Vehicle Safety", agency: "vio", icon: "truck" },
  { value: "vehicle_documentation_concern", label: "Vehicle Documentation", agency: "vio", icon: "file-text" },
  { value: "medical", label: "Medical Emergency", agency: "civil_defence", icon: "heart" },
  { value: "other", label: "Other", agency: "civil_defence", icon: "more-horizontal" },
];

const EMERGENCY_LEVELS: Array<{
  value: CitizenEmergencyLevel;
  label: string;
  color: string;
}> = [
  { value: "low", label: "Low", color: "#2E7D52" },
  { value: "medium", label: "Medium", color: "#C8960C" },
  { value: "high", label: "High", color: "#D35400" },
  { value: "critical", label: "Critical", color: "#C0392B" },
];

const AGENCY_LABELS: Record<BuiltInCitizenAgencyRoute, string> = {
  frsc: "FRSC",
  police: "Nigeria Police",
  vio: "VIO",
  civil_defence: "Civil Defence",
};

type Errors = Partial<Record<
  "incidentType" | "description" | "location" | "emergencyLevel" | "suggestedAgency",
  string
>>;

export default function CitizenIncidentReportScreen() {
  const colors = useColors();
  // Brand blue and alert red, readable on the dark theme's cards too.
  const accent = useReadableColor("#0F4C81", 3);
  const accentText = useReadableColor("#0F4C81");
  const requiredColor = useReadableColor("#C0392B");
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const scrollRef = useRef<ScrollViewInstance>(null);
  // Stable per-form idempotency key: tapping Submit twice (or retrying after
  // a lost response) can never create a duplicate report server-side.
  const clientIdRef = useRef(randomId("citizen"));

  const [incidentType, setIncidentType] = useState<CitizenIncidentType | "">("");
  const [typeCategory, setTypeCategory] = useState<TypeCategory | "">("");
  const [description, setDescription] = useState("");
  const [location, setLocation] = useState("");
  const [latitude, setLatitude] = useState<number | undefined>();
  const [longitude, setLongitude] = useState<number | undefined>();
  const [locationState, setLocationState] = useState("");
  const [locationLga, setLocationLga] = useState("");
  const [locationSource, setLocationSource] = useState<CitizenLocationSource>("manual");
  const [accuracy, setAccuracy] = useState<number | undefined>();
  const [locationMessage, setLocationMessage] = useState("");
  const [photoUri, setPhotoUri] = useState<string | undefined>();
  const [vehicleRegistration, setVehicleRegistration] = useState("");
  const [emergencyLevel, setEmergencyLevel] = useState<CitizenEmergencyLevel | "">("");
  const [agencyOverride, setAgencyOverride] = useState<BuiltInCitizenAgencyRoute | "">("");
  const [errors, setErrors] = useState<Errors>({});
  const [locating, setLocating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<CitizenIncidentReceipt | null>(null);
  // Set when the last attempt failed: the report has not been sent.
  const [notSent, setNotSent] = useState<Extract<SendResult, { ok: false }> | null>(null);
  // The person chose to leave the report on this phone to be sent later.
  const [kept, setKept] = useState(false);
  const [triedAgain, setTriedAgain] = useState(false);
  // The photo of a report sent at once: on its way, gone, or not sent.
  const [photoState, setPhotoState] = useState<"sending" | "sent" | "failed" | null>(null);
  const [waiting, setWaiting] = useState<WaitingReport[]>([]);
  useEffect(() => watchWaitingReports(setWaiting), []);
  const keptReport = kept ? waiting.find((item) => item.submission.clientId === clientIdRef.current) : undefined;

  const topPad = insets.top + (Platform.OS === "web" ? 16 : 0);

  // "Report Sighting" on a stolen vehicle alert opens the form with the
  // vehicle filled in; the person adds where and when they saw it.
  const { sighting, vehicle } = useLocalSearchParams<{ sighting?: string; vehicle?: string }>();
  useEffect(() => {
    const plate = typeof sighting === "string" ? sighting.trim().toUpperCase() : "";
    if (!/^[A-Z0-9][A-Z0-9 -]{1,14}$/.test(plate)) return;
    const what = typeof vehicle === "string" ? vehicle.replace(/[^A-Za-z0-9 ()-]/g, "").trim().slice(0, 60) : "";
    setTypeCategory("crime");
    setIncidentType("vehicle_theft");
    setVehicleRegistration(plate);
    setEmergencyLevel("high");
    setDescription(`I saw the stolen vehicle ${plate}${what ? ` (${what})` : ""} from Stolen Vehicle Alerts. `);
  }, [sighting, vehicle]);

  // An agency that is switched off takes no reports: its incident types go to
  // the agency standing in for it (the server applies the same rule).
  const { agencies } = useAgency();
  const isOff = (agency: string) => agencies.find((item) => item.id === agency)?.isActive === false;
  const routable = (Object.keys(AGENCY_LABELS) as BuiltInCitizenAgencyRoute[]).filter((agency) => !isOff(agency));

  const suggestedAgency = useMemo<BuiltInCitizenAgencyRoute | "">(() => {
    if (agencyOverride) return agencyOverride;
    const agency = INCIDENT_TYPES.find((type) => type.value === incidentType)?.agency ?? "";
    if (!agency || !isOff(agency)) return agency;
    return agency === "vio" ? "frsc" : "police";
  }, [agencyOverride, incidentType, agencies]);

  async function captureLocation() {
    setLocating(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") {
        setLocationSource("manual");
        setLocationMessage("GPS permission was denied. You can still continue by typing the nearest street, landmark, state, or LGA.");
        setErrors((next) => ({ ...next, location: "Location permission was denied. Type your location manually." }));
        return;
      }

      const current = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      setLatitude(current.coords.latitude);
      setLongitude(current.coords.longitude);
      setAccuracy(current.coords.accuracy ?? undefined);
      setLocationSource("gps");

      const [geo] = await Location.reverseGeocodeAsync({
        latitude: current.coords.latitude,
        longitude: current.coords.longitude,
      });
      const stateName = geo?.region ?? "";
      const lgaName = geo?.subregion || geo?.district || geo?.city || "";
      setLocationState(stateName);
      setLocationLga(lgaName);
      const parts = geo ? [geo.street, geo.district, geo.city, geo.region].filter(Boolean) : [];
      setLocation(parts.length > 0 ? parts.join(", ") : `${current.coords.latitude.toFixed(5)}, ${current.coords.longitude.toFixed(5)}`);
      setLocationMessage("GPS location captured. You can refine the text field with a landmark if needed.");
      setErrors((next) => ({ ...next, location: undefined }));
    } catch {
      setLocationSource("manual");
      setLocationMessage("GPS could not be captured. Type the closest landmark or address to continue.");
      setErrors((next) => ({ ...next, location: "Could not capture your location. Type the nearest landmark instead." }));
    } finally {
      setLocating(false);
    }
  }

  async function pickPhoto(source: "camera" | "library") {
    const permission = source === "camera"
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();

    if (permission.status !== "granted") {
      notify("Permission needed", "Please allow photo access to attach an image.");
      return;
    }

    const result = source === "camera"
      ? await ImagePicker.launchCameraAsync({ quality: 0.7, allowsEditing: true, aspect: [4, 3] })
      : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.7, allowsEditing: true, aspect: [4, 3] });

    if (!result.canceled && result.assets[0]) {
      setPhotoUri(result.assets[0].uri);
    }
  }

  function validate() {
    const next: Errors = {};
    if (!incidentType) next.incidentType = "Choose the type of incident.";
    if (!description.trim() || description.trim().length < 12) {
      next.description = "Describe what happened in at least 12 characters.";
    }
    if (!location.trim()) next.location = "Capture or type the incident location.";
    if (!emergencyLevel) next.emergencyLevel = "Choose how urgent it is.";
    if (!suggestedAgency) next.suggestedAgency = "Choose a receiving agency.";
    setErrors(next);
    return next;
  }

  // Returns true when the form can go. Scrolls to the top only when a field
  // up there is wrong; the urgency and agency errors sit beside the buttons.
  function checkForm() {
    const next = validate();
    if (Object.keys(next).length === 0) return true;
    if (next.incidentType || next.description || next.location) {
      scrollRef.current?.scrollTo({ y: 0, animated: true });
    }
    return false;
  }

  function currentSubmission(): KeptSubmission {
    return {
      clientId: clientIdRef.current,
      incidentType: incidentType as CitizenIncidentType,
      description: description.trim(),
      location: location.trim(),
      latitude,
      longitude,
      address: location.trim(),
      state: locationState.trim() || undefined,
      lga: locationLga.trim() || undefined,
      locationSource,
      accuracy,
      photoUri,
      vehicleRegistration: vehicleRegistration.trim().toUpperCase() || undefined,
      emergencyLevel: emergencyLevel as CitizenEmergencyLevel,
      suggestedAgency: suggestedAgency as CitizenAgencyRoute,
    };
  }

  async function handleSubmit() {
    if (!checkForm()) return;

    setSubmitting(true);
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      const result = await sendCitizenReport(currentSubmission());
      if (!result.ok) {
        setNotSent(result);
        setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 100);
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        return;
      }
      setNotSent(null);
      // The photo goes after the report; the receipt says whether it went.
      // The clientId proves to the backend that this device filed the report.
      if (photoUri) void sendPhoto(result.report.reference);
      // Keep this device's proof of ownership so the citizen can later export
      // or request erasure of their own report (privacy screen / tracking).
      void rememberReportKey(result.report.reference, clientIdRef.current);
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setReceipt(result.report);
    } catch {
      setNotSent({ ok: false, refused: false, reason: "Something went wrong while sending." });
    } finally {
      setSubmitting(false);
    }
  }

  async function sendPhoto(reference: string) {
    if (!photoUri) return;
    setPhotoState("sending");
    const uploaded = await uploadReportPhoto(reference, photoUri, clientIdRef.current).catch(() => false);
    setPhotoState(uploaded ? "sent" : "failed");
  }

  // For a person who cannot wait for the connection: the report stays on this
  // phone and the app sends it by itself, under the same clientId.
  async function keepForLater() {
    if (!checkForm()) return;
    try {
      await keepReportForLater(currentSubmission());
      setKept(true);
    } catch {
      notify("Report not saved", "This phone could not store the report. Stay on this screen and try sending it again.");
    }
  }

  async function sendKeptNow() {
    setSubmitting(true);
    await sendWaitingReports();
    setTriedAgain(true);
    setSubmitting(false);
  }

  // The server refused the kept report: bring the form back so it can be changed.
  function editKept() {
    setNotSent({ ok: false, refused: true, reason: keptReport?.refusedReason ?? "" });
    void removeWaitingReport(clientIdRef.current).catch(() => undefined);
    setKept(false);
  }

  async function call112() {
    if (!(await dial("112"))) notify("Calling is unavailable", "Dial 112 from your phone.");
  }

  // A kept report that has since gone shows the same receipt as one sent at once.
  const shownReceipt = receipt ?? keptReport?.sent ?? null;

  if (kept && !shownReceipt) {
    const refusedReason = keptReport?.refusedReason;
    return (
      <View style={[styles.root, { backgroundColor: colors.background }]}>
        <ScrollView contentContainerStyle={[styles.keptWrap, { paddingTop: topPad + 24, paddingBottom: insets.bottom + 24 }]}>
          <View style={[styles.successIcon, { backgroundColor: "#FDF3E0" }]}>
            <Feather name={refusedReason ? "x-circle" : "clock"} size={46} color="#B45309" />
          </View>
          <Text style={[styles.successTitle, { color: colors.text }]}>
            {refusedReason ? "Report not sent" : "Saved on this phone. Not sent yet."}
          </Text>
          <Text style={[styles.successText, { color: colors.mutedForeground }]}>
            {refusedReason
              ? `The server did not accept this report (${refusedReason}). No agency has received it.`
              : `Your report has NOT reached ${formatCitizenAgencyLabel(suggestedAgency)} yet. The app sends it by itself when it is open and the connection is back. Track Report shows the reference number once it has gone.`}
          </Text>
          {photoUri && !refusedReason ? (
            <Text style={[styles.successText, { color: colors.mutedForeground }]}>
              If your photo cannot be sent with it, Track Report will ask you to add it again.
            </Text>
          ) : null}
          {triedAgain && !refusedReason ? (
            <Text style={[styles.successText, { color: "#8E1B10" }]}>Still not sent. The app keeps trying.</Text>
          ) : null}
          <Text style={[styles.successText, { color: colors.text }]}>
            For a life-threatening emergency, call 112 now.
          </Text>
          <TouchableOpacity style={[styles.doneButton, styles.callButton]} onPress={call112}>
            <Feather name="phone-call" size={17} color="#fff" />
            <Text style={styles.doneText}>Call 112</Text>
          </TouchableOpacity>
          {refusedReason ? (
            <TouchableOpacity style={styles.doneButton} onPress={editKept}>
              <Feather name="edit-2" size={17} color="#fff" />
              <Text style={styles.doneText}>Change the Report</Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity style={[styles.doneButton, submitting && { opacity: 0.7 }]} onPress={sendKeptNow} disabled={submitting}>
              {submitting ? <ActivityIndicator color="#fff" /> : <Feather name="upload-cloud" size={17} color="#fff" />}
              <Text style={styles.doneText}>Try Sending Now</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity style={styles.plainButton} onPress={() => router.replace("/track-report")}>
            <Text style={styles.plainButtonText}>Track Report</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.plainButton} onPress={() => router.replace("/")}>
            <Text style={styles.plainButtonText}>Return Home</Text>
          </TouchableOpacity>
        </ScrollView>
      </View>
    );
  }

  if (shownReceipt) {
    return (
      <View style={[styles.root, { backgroundColor: colors.background }]}>
        <View style={[styles.successWrap, { paddingTop: topPad, paddingBottom: insets.bottom + 24 }]}>
          <View style={[styles.successIcon, { backgroundColor: "#E8F8EE" }]}>
            <Feather name="check-circle" size={46} color="#1B5E3B" />
          </View>
          <Text style={[styles.successTitle, { color: colors.text }]}>Incident Report Submitted</Text>
          <Text style={styles.reference}>{shownReceipt.reference}</Text>
          <Text style={[styles.successText, { color: colors.mutedForeground }]}>
            Your report has been routed to {formatCitizenAgencyLabel(shownReceipt.suggestedAgency)} for review.
          </Text>
          {receipt && photoState === "sending" ? (
            <Text style={[styles.successText, { color: colors.mutedForeground }]}>Sending your photo...</Text>
          ) : null}
          {receipt && photoState === "sent" ? (
            <Text style={[styles.successText, { color: colors.mutedForeground }]}>Photo attached.</Text>
          ) : null}
          {receipt && photoState === "failed" ? (
            <>
              <Text style={[styles.successText, { color: colors.text }]}>
                Your photo was not sent with the report. The report itself has gone.
              </Text>
              <TouchableOpacity style={styles.plainButton} onPress={() => void sendPhoto(receipt.reference)}>
                <Text style={styles.plainButtonText}>Send Photo Again</Text>
              </TouchableOpacity>
            </>
          ) : null}
          {keptReport?.photoNotSent ? (
            <Text style={[styles.successText, { color: colors.text }]}>
              Your photo was not sent with it. Open Track Report to add it again.
            </Text>
          ) : null}
          <View style={[styles.receiptCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <ReceiptRow
              label="How urgent"
              value={EMERGENCY_LEVELS.find((level) => level.value === shownReceipt.emergencyLevel)?.label ?? shownReceipt.emergencyLevel}
            />
            <ReceiptRow label="Location" value={shownReceipt.location} />
            {shownReceipt.state || shownReceipt.lga ? (
              <ReceiptRow label="Area" value={[shownReceipt.lga, shownReceipt.state].filter(Boolean).join(", ")} />
            ) : null}
            <ReceiptRow label="Status" value="Sent" />
          </View>
          <TouchableOpacity
            style={[styles.doneButton, { backgroundColor: "#475569" }]}
            onPress={() => void shareReference(shownReceipt.reference)}
            accessibilityRole="button"
            accessibilityHint="Send the reference to someone who will follow up with you"
          >
            <Feather name="share-2" size={17} color="#fff" />
            <Text style={styles.doneText}>Share Reference</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.doneButton, { marginTop: 12 }]} onPress={() => router.replace("/")}>
            <Feather name="home" size={17} color="#fff" />
            <Text style={styles.doneText}>Return Home</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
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
          <Text style={styles.headerTitle}>Report Incident</Text>
          <Text style={styles.headerSub}>Tell us what happened</Text>
        </View>
      </View>

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 30 }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            {typeCategory ? "Incident type" : "What happened?"}
            <Text style={[styles.required, { color: requiredColor }]}> *</Text>
          </Text>
          {!typeCategory ? (
            <View style={styles.typeGrid}>
              {TYPE_CATEGORIES.map((cat) => (
                <TouchableOpacity
                  key={cat.key}
                  style={[styles.categoryCard, { backgroundColor: colors.card, borderColor: colors.border }]}
                  onPress={() => setTypeCategory(cat.key)}
                >
                  <Feather name={cat.icon} size={20} color={accent} />
                  <Text style={[styles.typeText, { color: colors.text }]}>{cat.label}</Text>
                  <Text style={[styles.categoryHint, { color: colors.mutedForeground }]}>{cat.hint}</Text>
                </TouchableOpacity>
              ))}
            </View>
          ) : (
            <>
              <TouchableOpacity
                style={styles.categoryBack}
                onPress={() => {
                  setTypeCategory("");
                  setIncidentType("");
                }}
              >
                <Feather name="chevron-left" size={14} color={accent} />
                <Text style={[styles.categoryBackText, { color: accentText }]}>
                  {TYPE_CATEGORIES.find((c) => c.key === typeCategory)?.label} · change category
                </Text>
              </TouchableOpacity>
              <View style={styles.typeGrid}>
                {INCIDENT_TYPES.filter(
                  (item) => CATEGORY_FOR_AGENCY[item.agency] === typeCategory || item.value === "other",
                ).map((item) => {
                  const active = incidentType === item.value;
                  return (
                    <TouchableOpacity
                      key={item.value}
                      style={[
                        styles.typeCard,
                        { backgroundColor: active ? "#0F4C81" : colors.card, borderColor: active ? "#0F4C81" : colors.border },
                      ]}
                      onPress={() => {
                        setIncidentType(item.value);
                        setAgencyOverride("");
                        setErrors((next) => ({ ...next, incidentType: undefined, suggestedAgency: undefined }));
                      }}
                    >
                      <Feather name={item.icon} size={18} color={active ? "#fff" : accent} />
                      <Text style={[styles.typeText, { color: active ? "#fff" : colors.text }]}>{item.label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </>
          )}
          <ErrorText message={errors.incidentType} />
        </View>

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Field label="Description" required error={errors.description}>
            <TextInput
              style={[styles.textarea, { backgroundColor: colors.muted, borderColor: colors.border, color: colors.text }]}
              value={description}
              onChangeText={(value) => {
                setDescription(value);
                if (value.trim().length >= 12) setErrors((next) => ({ ...next, description: undefined }));
              }}
              maxLength={5000}
              placeholder="Tell responders what happened, who is affected, and what you can see."
              placeholderTextColor={colors.mutedForeground}
              multiline
              numberOfLines={5}
              textAlignVertical="top"
            />
          </Field>

          <Field label="Location" required error={errors.location}>
            <View style={[styles.locationBox, { backgroundColor: colors.muted, borderColor: colors.border }]}>
              <TextInput
                style={[styles.locationInput, { color: colors.text }]}
                value={location}
                onChangeText={(value) => {
                  setLocation(value);
                  if (!latitude || !longitude) setLocationSource("manual");
                  if (value.trim()) setErrors((next) => ({ ...next, location: undefined }));
                }}
                maxLength={500}
                placeholder="Nearest street, landmark, area, or GPS location"
                placeholderTextColor={colors.mutedForeground}
                multiline
              />
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Use my current location" style={styles.locationButton} onPress={captureLocation} disabled={locating}>
                {locating ? <ActivityIndicator color="#fff" size="small" /> : <Feather name="crosshair" size={16} color="#fff" />}
              </TouchableOpacity>
            </View>
            {latitude != null && longitude != null ? (
              <Text style={styles.gpsText}>
                GPS captured: {describePosition(latitude, longitude)}
                {accuracy != null ? ` · accuracy ${Math.round(accuracy)}m` : ""}
              </Text>
            ) : null}
            {locationState || locationLga ? (
              <Text style={[styles.locationMeta, { color: accentText }]}>
                {[locationLga, locationState].filter(Boolean).join(", ")}
              </Text>
            ) : null}
            {locationMessage ? <Text style={styles.locationHint}>{locationMessage}</Text> : null}
          </Field>

          <Field label="Photo (optional)">
            {photoUri ? (
              <View style={styles.photoWrap}>
                <Image source={{ uri: photoUri }} style={styles.photo} resizeMode="cover" />
                <TouchableOpacity accessibilityRole="button" accessibilityLabel="Remove" style={styles.removePhoto} onPress={() => setPhotoUri(undefined)}>
                  <Feather name="x" size={15} color="#fff" />
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.photoActions}>
                <TouchableOpacity style={[styles.photoButton, { backgroundColor: colors.muted, borderColor: colors.border }]} onPress={() => pickPhoto("camera")}>
                  <Feather name="camera" size={18} color={accent} />
                  <Text style={[styles.photoText, { color: colors.text }]}>Take Photo</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.photoButton, { backgroundColor: colors.muted, borderColor: colors.border }]} onPress={() => pickPhoto("library")}>
                  <Feather name="image" size={18} color={accent} />
                  <Text style={[styles.photoText, { color: colors.text }]}>Gallery</Text>
                </TouchableOpacity>
              </View>
            )}
          </Field>

          <Field label="Vehicle registration number (optional)">
            <TextInput
              style={[styles.input, { backgroundColor: colors.muted, borderColor: colors.border, color: colors.text }]}
              value={vehicleRegistration}
              onChangeText={(value) => setVehicleRegistration(value.toUpperCase())}
              maxLength={40}
              placeholder="e.g. ABJ 234 KA"
              placeholderTextColor={colors.mutedForeground}
              autoCapitalize="characters"
              autoCorrect={false}
            />
          </Field>
        </View>

        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            How urgent is it?<Text style={[styles.required, { color: requiredColor }]}> *</Text>
          </Text>
          <View style={styles.levelRow}>
            {EMERGENCY_LEVELS.map((level) => {
              const active = emergencyLevel === level.value;
              return (
                <TouchableOpacity
                  key={level.value}
                  style={[
                    styles.levelChip,
                    { backgroundColor: active ? level.color : colors.card, borderColor: active ? level.color : colors.border },
                  ]}
                  onPress={() => {
                    setEmergencyLevel(level.value);
                    setErrors((next) => ({ ...next, emergencyLevel: undefined }));
                  }}
                >
                  <Text style={[styles.levelText, { color: active ? "#fff" : colors.text }]}>{level.label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
          <ErrorText message={errors.emergencyLevel} />
        </View>

        <View style={[styles.suggestionCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.suggestionHeader}>
            <Feather name="send" size={18} color={accent} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.suggestionTitle, { color: colors.text }]}>Who should receive this report?</Text>
              <Text style={[styles.suggestionSub, { color: colors.mutedForeground }]}>
                {suggestedAgency
                  ? `We suggest ${AGENCY_LABELS[suggestedAgency]}. Tap another agency to change it.`
                  : "Choose what happened above and we will pick the right agency."}
              </Text>
            </View>
          </View>
          <View style={styles.agencyRow}>
            {routable.map((agency) => {
              const active = suggestedAgency === agency;
              return (
                <TouchableOpacity
                  key={agency}
                  style={[styles.agencyChip, { backgroundColor: active ? "#0F4C81" : colors.muted, borderColor: active ? "#0F4C81" : colors.border }]}
                  onPress={() => {
                    setAgencyOverride(agency);
                    setErrors((next) => ({ ...next, suggestedAgency: undefined }));
                  }}
                >
                  <Text style={[styles.agencyText, { color: active ? "#fff" : colors.text }]}>{AGENCY_LABELS[agency]}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
          <ErrorText message={errors.suggestedAgency} />
        </View>

        {notSent ? (
          <View style={styles.notSentBox} accessibilityRole="alert" accessibilityLiveRegion="assertive">
            <View style={styles.notSentHeader}>
              <Feather name="alert-triangle" size={18} color="#C0392B" />
              <Text style={styles.notSentTitle}>Your report has NOT been sent</Text>
            </View>
            <Text style={styles.notSentText}>
              {notSent.refused
                ? `The server did not accept it (${notSent.reason}). Everything you entered is still here: change the report and send it again.`
                : `${notSent.reason} Everything you entered is still here: try again, or keep it on this phone and the app will send it when the connection is back.`}
            </Text>
            <Text style={styles.notSentText}>For a life-threatening emergency, call 112 now.</Text>
            <View style={styles.notSentActions}>
              <TouchableOpacity style={[styles.notSentButton, styles.callButton]} onPress={call112}>
                <Feather name="phone-call" size={15} color="#fff" />
                <Text style={styles.notSentButtonText}>Call 112</Text>
              </TouchableOpacity>
              {notSent.refused ? null : (
                <TouchableOpacity style={[styles.notSentButton, { backgroundColor: "#475569" }]} onPress={keepForLater} disabled={submitting}>
                  <Feather name="clock" size={15} color="#fff" />
                  <Text style={styles.notSentButtonText}>Save and Send Later</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        ) : null}

        <TouchableOpacity
          style={[styles.submitButton, submitting && { opacity: 0.7 }]}
          onPress={handleSubmit}
          disabled={submitting}
          activeOpacity={0.86}
        >
          {submitting ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <>
              <Feather name="upload-cloud" size={18} color="#fff" />
              <Text style={styles.submitText}>{notSent ? "Try Again" : "Submit Incident Report"}</Text>
            </>
          )}
        </TouchableOpacity>
        {/* Transparency at the point of collection (GDPR Art. 13 / NDPA s.27). */}
        <TouchableOpacity onPress={() => router.push("/privacy" as never)} accessibilityRole="link" style={{ marginTop: 4, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ fontSize: 13, color: colors.mutedForeground, textDecorationLine: "underline" }}>
            How we use your information
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Field({
  label,
  required,
  error,
  children,
}: {
  label: string;
  required?: boolean;
  error?: string;
  children: React.ReactNode;
}) {
  const colors = useColors();
  const requiredColor = useReadableColor("#C0392B");
  return (
    <View style={styles.field}>
      <Text style={[styles.fieldLabel, { color: colors.text }]}>{label}{required ? <Text style={[styles.required, { color: requiredColor }]}> *</Text> : null}</Text>
      {children}
      <ErrorText message={error} />
    </View>
  );
}

function ErrorText({ message }: { message?: string }) {
  if (!message) return null;
  return <Text style={styles.errorText}>{message}</Text>;
}

function ReceiptRow({ label, value }: { label: string; value: string }) {
  const colors = useColors();
  return (
    <View style={styles.receiptRow}>
      <Text style={[styles.receiptLabel, { color: colors.mutedForeground }]}>{label}</Text>
      <Text style={[styles.receiptValue, { color: colors.text }]}>{value}</Text>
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
  section: { gap: 10 },
  sectionTitle: { fontFamily: "Inter_700Bold", fontSize: 17 },
  typeGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  typeCard: {
    width: "47.9%",
    minHeight: 74,
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    justifyContent: "space-between",
  },
  typeText: { fontFamily: "Inter_700Bold", fontSize: 13, lineHeight: 17 },
  categoryCard: {
    width: "47.9%",
    minHeight: 96,
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    gap: 6,
    justifyContent: "space-between",
  },
  categoryHint: { fontFamily: "Inter_400Regular", fontSize: 11, lineHeight: 14 },
  categoryBack: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginBottom: 10,
  },
  categoryBackText: { fontFamily: "Inter_600SemiBold", fontSize: 12, color: "#0F4C81" },
  card: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 16 },
  field: { gap: 8 },
  fieldLabel: { fontFamily: "Inter_700Bold", fontSize: 13 },
  required: { color: "#C0392B" },
  input: { minHeight: 48, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, fontFamily: "Inter_500Medium", fontSize: 15 },
  textarea: { minHeight: 118, borderWidth: 1, borderRadius: 12, padding: 14, fontFamily: "Inter_500Medium", fontSize: 15, lineHeight: 21 },
  locationBox: { borderWidth: 1, borderRadius: 12, paddingLeft: 14, flexDirection: "row", alignItems: "center", minHeight: 58 },
  locationInput: { flex: 1, paddingVertical: 12, fontFamily: "Inter_500Medium", fontSize: 15, minHeight: 56 },
  locationButton: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: "#0F4C81",
    alignItems: "center",
    justifyContent: "center",
    marginHorizontal: 8,
  },
  gpsText: { color: "#1B5E3B", fontFamily: "Inter_600SemiBold", fontSize: 12 },
  locationMeta: { color: "#0F4C81", fontFamily: "Inter_600SemiBold", fontSize: 12 },
  locationHint: { color: "#6B7280", fontFamily: "Inter_500Medium", fontSize: 12, lineHeight: 17 },
  photoActions: { flexDirection: "row", gap: 10 },
  photoButton: { flex: 1, minHeight: 64, borderWidth: 1, borderRadius: 14, alignItems: "center", justifyContent: "center", gap: 6 },
  photoText: { fontFamily: "Inter_700Bold", fontSize: 13 },
  photoWrap: { position: "relative", borderRadius: 14, overflow: "hidden" },
  photo: { width: "100%", height: 190, borderRadius: 14 },
  removePhoto: {
    position: "absolute",
    top: 10,
    right: 10,
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: "#C0392B",
    alignItems: "center",
    justifyContent: "center",
  },
  levelRow: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  levelChip: { minHeight: 44, justifyContent: "center", borderWidth: 1, borderRadius: 13, paddingHorizontal: 16, paddingVertical: 12 },
  levelText: { fontFamily: "Inter_700Bold", fontSize: 13 },
  suggestionCard: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 14 },
  suggestionHeader: { flexDirection: "row", gap: 12, alignItems: "center" },
  suggestionTitle: { fontFamily: "Inter_700Bold", fontSize: 15 },
  suggestionSub: { fontFamily: "Inter_500Medium", fontSize: 12, marginTop: 2 },
  agencyRow: { flexDirection: "row", flexWrap: "wrap", gap: 9 },
  agencyChip: { minHeight: 44, justifyContent: "center", borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  agencyText: { fontFamily: "Inter_700Bold", fontSize: 12 },
  errorText: { color: "#C0392B", fontFamily: "Inter_600SemiBold", fontSize: 12, lineHeight: 17 },
  submitButton: {
    minHeight: 54,
    borderRadius: 15,
    backgroundColor: "#0F4C81",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
  },
  submitText: { color: "#fff", fontFamily: "Inter_700Bold", fontSize: 15 },
  successWrap: { flex: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: 28 },
  keptWrap: { flexGrow: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: 28 },
  successIcon: { width: 86, height: 86, borderRadius: 30, alignItems: "center", justifyContent: "center", marginBottom: 18 },
  successTitle: { fontFamily: "Inter_700Bold", fontSize: 23, textAlign: "center" },
  reference: { color: "#0F4C81", fontFamily: "Inter_700Bold", fontSize: 28, marginTop: 12, letterSpacing: 1 },
  successText: { fontFamily: "Inter_500Medium", fontSize: 15, textAlign: "center", lineHeight: 22, marginTop: 12 },
  receiptCard: { alignSelf: "stretch", borderWidth: 1, borderRadius: 16, padding: 16, marginTop: 22, gap: 12 },
  receiptRow: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
  receiptLabel: { color: "#6B7280", fontFamily: "Inter_600SemiBold", fontSize: 12 },
  receiptValue: { color: "#111827", flex: 1, textAlign: "right", fontFamily: "Inter_700Bold", fontSize: 12 },
  doneButton: {
    marginTop: 24,
    minHeight: 52,
    borderRadius: 15,
    paddingHorizontal: 22,
    backgroundColor: "#0F4C81",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  doneText: { color: "#fff", fontFamily: "Inter_700Bold", fontSize: 15 },
  callButton: { backgroundColor: "#C0392B" },
  plainButton: { marginTop: 16, minHeight: 44, justifyContent: "center", paddingHorizontal: 16 },
  plainButtonText: { color: "#0F4C81", fontFamily: "Inter_700Bold", fontSize: 15 },
  notSentBox: { borderWidth: 1, borderColor: "#C0392B", backgroundColor: "#FDECEA", borderRadius: 16, padding: 16, gap: 10 },
  notSentHeader: { flexDirection: "row", alignItems: "center", gap: 8 },
  notSentTitle: { flex: 1, color: "#8E1B10", fontFamily: "Inter_700Bold", fontSize: 16 },
  notSentText: { color: "#3F1D1A", fontFamily: "Inter_500Medium", fontSize: 14, lineHeight: 20 },
  notSentActions: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  notSentButton: {
    minHeight: 46,
    borderRadius: 12,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  notSentButtonText: { color: "#fff", fontFamily: "Inter_700Bold", fontSize: 14 },
});
