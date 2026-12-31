import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import * as ImagePicker from "expo-image-picker";
import * as Location from "expo-location";
import { useRouter } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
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
import { ScreenHeader } from "@/components/ScreenHeader";
import { useColors } from "@/hooks/useColors";
import { useReadableColor } from "@/hooks/useReadableColor";
import { useTheftReports } from "@/context/TheftReportContext";
import { shouldUseApi } from "@/services/apiConfig";
import { dial } from "@/utils/dial";
import { shareReference } from "@/utils/shareReference";
import { randomId } from "@/utils/randomId";
import { notify } from "@/utils/confirm";
import { describePosition } from "@/utils/distance";

const COLORS_LIST = [
  "Black", "White", "Silver", "Grey", "Blue", "Red",
  "Green", "Brown", "Gold", "Yellow", "Orange", "Maroon",
];

// How long the first upload is given before the screen says "not sent yet".
const UPLOAD_GRACE_MS = 4000;

const MAKES = [
  "Toyota", "Honda", "Hyundai", "Kia", "Nissan", "Mercedes-Benz",
  "BMW", "Lexus", "Ford", "Chevrolet", "Volkswagen", "Innoson",
  "Peugeot", "Suzuki", "Mitsubishi", "Other",
];

export default function ReportTheftScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { addReport, reports, requestLocationPermission } = useTheftReports();

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [plate, setPlate] = useState("");
  const [make, setMake] = useState("");
  // The make typed in when "Other" is chosen.
  const [otherMake, setOtherMake] = useState("");
  const [model, setModel] = useState("");
  const [color, setColor] = useState("");
  const [year, setYear] = useState("");
  const [description, setDescription] = useState("");
  const [photoUri, setPhotoUri] = useState<string | undefined>();
  const [location, setLocation] = useState("");
  const [latitude, setLatitude] = useState<number | undefined>();
  const [longitude, setLongitude] = useState<number | undefined>();
  const [reporterName, setReporterName] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [locating, setLocating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submittedReport, setSubmittedReport] = useState<{ plate: string; id: string } | null>(null);
  const [graceOver, setGraceOver] = useState(false);
  // What is missing, shown under each field.
  const [errors, setErrors] = useState<Partial<Record<"plate" | "make" | "otherMake" | "color" | "location" | "description", string>>>({});
  const clearError = (key: keyof typeof errors) => setErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  // One key for this form: sending it again (after a refusal) is the same
  // police case on the server, not a second one.
  const formKey = useRef(randomId("theft"));

  // addReport saves the report on this phone and returns while the upload to
  // the shared registry is still under way (the context repeats it every
  // minute until it goes through). Saved is not sent, so the result screen
  // follows the saved record: still waiting, refused by the server, or sent.
  // The demonstration build has no server and keeps everything on the phone.
  const filed = submittedReport ? reports.find((r) => r.id === submittedReport.id) : undefined;
  const outcome: "sent" | "waiting" | "refused" = !shouldUseApi()
    ? "sent"
    : !filed || filed.pendingUpload
      ? "waiting"
      : filed.refused || filed.verified === undefined // only the server sets verified
        ? "refused"
        : "sent";
  useEffect(() => {
    if (!submittedReport) return;
    const timer = setTimeout(() => setGraceOver(true), UPLOAD_GRACE_MS);
    return () => clearTimeout(timer);
  }, [submittedReport]);
  // Until the first upload answers (or the grace runs out) the form stays, busy.
  const showResult = !!submittedReport && (outcome !== "waiting" || graceOver);
  const busy = submitting || (!!submittedReport && !showResult);
  const sent = showResult && outcome === "sent";
  useEffect(() => {
    if (sent) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  }, [sent]);

  const scrollRef = useRef<ScrollViewInstance>(null);
  const topPad = insets.top + (Platform.OS === "web" ? 16 : 0);

  async function detectLocation() {
    setLocating(true);
    try {
      const granted = await requestLocationPermission();
      if (!granted) {
        notify("Location needed", "Please enable location permissions to auto-detect your location.");
        setLocating(false);
        return;
      }
      const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      setLatitude(loc.coords.latitude);
      setLongitude(loc.coords.longitude);

      const [geo] = await Location.reverseGeocodeAsync({
        latitude: loc.coords.latitude,
        longitude: loc.coords.longitude,
      });
      // Without an address (always so in a browser) the coordinates stand in.
      const parts = geo ? [geo.street, geo.district, geo.city, geo.region].filter(Boolean) : [];
      setLocation(parts.length > 0 ? parts.join(", ") : `${loc.coords.latitude.toFixed(5)}, ${loc.coords.longitude.toFixed(5)}`);
      clearError("location");
    } catch {
      notify("Location error", "Could not detect your location. Please type it manually.");
    } finally {
      setLocating(false);
    }
  }

  async function pickPhoto() {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== "granted") {
      notify("Permission needed", "Please allow access to photos to attach an image.");
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 0.7,
      allowsEditing: true,
      aspect: [4, 3],
    });
    if (!result.canceled && result.assets[0]) {
      setPhotoUri(result.assets[0].uri);
    }
  }

  async function takePhoto() {
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== "granted") {
      notify("Permission needed", "Please allow camera access to take a photo.");
      return;
    }
    const result = await ImagePicker.launchCameraAsync({
      quality: 0.7,
      allowsEditing: true,
      aspect: [4, 3],
    });
    if (!result.canceled && result.assets[0]) {
      setPhotoUri(result.assets[0].uri);
    }
  }

  function validateStep1() {
    const next: typeof errors = {};
    if (!plate.trim()) next.plate = "Enter the registration number.";
    if (!make.trim()) next.make = "Choose the make.";
    if (make === "Other" && !otherMake.trim()) next.otherMake = "Type the make.";
    if (!color.trim()) next.color = "Choose the colour.";
    setErrors(next);
    // The registration number and make are above the fold; bring them into view.
    if (next.plate || next.make) scrollRef.current?.scrollTo({ y: 0, animated: true });
    return Object.keys(next).length === 0;
  }

  function validateStep2() {
    const next: typeof errors = {};
    if (!location.trim()) next.location = "Type or detect where it was stolen.";
    if (!description.trim()) next.description = "Say briefly what happened.";
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  async function handleSubmit() {
    if (!validateStep2()) {
      setStep(2);
      return;
    }
    setSubmitting(true);
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      const report = await addReport({
        plate: plate.trim().toUpperCase(),
        make: make === "Other" ? otherMake.trim() : make.trim(),
        model: model.trim(),
        color,
        year: year.trim(),
        description: description.trim(),
        photoUri,
        location: location.trim(),
        latitude,
        longitude,
        reporterName: reporterName.trim() || "Anonymous",
        contactPhone: contactPhone.trim(),
      }, formKey.current);
      setGraceOver(false);
      setSubmittedReport({ plate: report.plate, id: report.id });
    } catch {
      notify("Error", "Could not submit your report. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function call112() {
    if (!(await dial("112"))) notify("Calling is unavailable", "Dial 112 from your phone.");
  }

  // The police case and the registry entry are sent apart; say what each did.
  const caseReference = filed?.citizenReportReference;
  const caseNote =
    !shouldUseApi() || !filed || filed.caseStatus === "sent"
      ? null
      : filed.caseStatus === "refused"
        ? `The police case could not be opened (${filed.caseReason ?? "refused by the server"}).`
        : "The police case has not been opened yet. The app keeps sending it, and Track Report shows its reference number once it has gone.";

  if (submittedReport && showResult && outcome !== "sent") {
    const refused = outcome === "refused";
    return (
      <View style={[styles.root, { backgroundColor: colors.background }]}>
        <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: 32, paddingTop: topPad + 24, paddingBottom: insets.bottom + 24 }}>
          <View style={[styles.successIcon, { backgroundColor: "#FDF3E0" }]}>
            <Feather name={refused ? "x-circle" : "clock"} size={48} color="#B45309" />
          </View>
          <Text style={[styles.successTitle, { color: colors.text, textAlign: "center" }]}>
            {caseReference
              ? "Police case opened. Not on the list yet."
              : refused ? "Report not sent" : "Saved on this phone. Not sent yet."}
          </Text>
          <Text style={[styles.successPlate, { color: "#C0392B" }]}>{submittedReport.plate}</Text>
          <Text style={[styles.successSub, { color: colors.mutedForeground }]}>
            {caseReference
              ? `The police have your case, reference ${caseReference}. The vehicle is not on the shared stolen-vehicle list yet, so officers checking this plate are not warned. ${
                  refused
                    ? "The list did not accept the details: check the registration number, shorten any long text, and send it again."
                    : "The app keeps trying and adds it by itself when it is open and the connection is back."
                }`
              : refused
                ? "The server did not accept this report, so the police have NOT received it. Check the registration number, shorten any long text, and send it again."
                : "Your report has NOT reached the police yet. The app keeps trying and sends it by itself when it is open and the connection is back. This screen changes to \"Report Submitted\" when it has gone."}
          </Text>
          <Text style={[styles.successSub, { color: colors.text }]}>
            For a life-threatening emergency, call 112 now.
          </Text>
          <TouchableOpacity style={[styles.doneBtn, { backgroundColor: "#C0392B" }]} onPress={call112} activeOpacity={0.85}>
            <Feather name="phone-call" size={16} color="#fff" />
            <Text style={styles.doneBtnText}>Call 112</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.doneBtn, { backgroundColor: "#475569", marginTop: 12 }]}
            onPress={() => (refused ? setSubmittedReport(null) : router.back())}
            activeOpacity={0.85}
          >
            <Feather name={refused ? "edit-2" : "arrow-left"} size={16} color="#fff" />
            <Text style={styles.doneBtnText}>{refused ? "Change the Report" : "Done"}</Text>
          </TouchableOpacity>
        </ScrollView>
      </View>
    );
  }

  if (submittedReport && showResult) {
    return (
      <View style={[styles.root, { backgroundColor: colors.background }]}>
        <View style={{ flex: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: 32, paddingTop: topPad }}>
          <View style={[styles.successIcon, { backgroundColor: "#E8F8EE" }]}>
            <Feather name="check-circle" size={48} color="#1B5E3B" />
          </View>
          <Text style={[styles.successTitle, { color: colors.text }]}>Report Submitted!</Text>
          <Text style={[styles.successPlate, { color: "#C0392B" }]}>{submittedReport.plate}</Text>
          <Text style={[styles.successSub, { color: colors.mutedForeground }]}>
            Police and officers of every agency can see your report now. Once police confirm it, nearby users are alerted, and the alert radius expands over the next few hours to reach more people.
          </Text>
          {caseNote ? <Text style={[styles.successSub, { color: colors.text }]}>{caseNote}</Text> : null}
          {!caseNote && caseReference ? (
            <Text style={[styles.successSub, { color: colors.text }]}>Police case reference {caseReference}. Track Report shows its progress.</Text>
          ) : null}
          {shouldUseApi() && photoUri && filed?.photoUpload === "sending" ? (
            <Text style={[styles.successSub, { color: colors.mutedForeground }]}>Sending your photo...</Text>
          ) : null}
          {shouldUseApi() && photoUri && filed?.photoUpload === "failed" ? (
            <Text style={[styles.successSub, { color: colors.text }]}>
              Your photo could not be sent with the report. If the police contact you, give it to them then.
            </Text>
          ) : null}
          <View style={[styles.successCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={styles.successRow}>
              <Feather name="radio" size={14} color="#1B5E3B" />
              <Text style={[styles.successRowText, { color: colors.text }]}>Within 3 km — as soon as police confirm</Text>
            </View>
            <View style={styles.successRow}>
              <Feather name="radio" size={14} color="#E67E22" />
              <Text style={[styles.successRowText, { color: colors.text }]}>Within 8 km — after 30 minutes</Text>
            </View>
            <View style={styles.successRow}>
              <Feather name="radio" size={14} color="#C0392B" />
              <Text style={[styles.successRowText, { color: colors.text }]}>Within 15 km — after 2 hours</Text>
            </View>
            <View style={styles.successRow}>
              <Feather name="radio" size={14} color="#8B0000" />
              <Text style={[styles.successRowText, { color: colors.text }]}>Within 30 km — after 6 hours</Text>
            </View>
          </View>
          {caseReference ? (
            <TouchableOpacity
              style={[styles.doneBtn, { backgroundColor: "#475569", marginBottom: 12 }]}
              onPress={() => void shareReference(caseReference)}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityHint="Send the case reference to someone who will follow up with you"
            >
              <Feather name="share-2" size={16} color="#fff" />
              <Text style={styles.doneBtnText}>Share Reference</Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            style={[styles.doneBtn, { backgroundColor: "#C0392B" }]}
            onPress={() => router.back()}
            activeOpacity={0.85}
          >
            <Feather name="arrow-left" size={16} color="#fff" />
            <Text style={styles.doneBtnText}>Done</Text>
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
      <ScreenHeader
        title="Report Stolen Vehicle"
        subtitle={`Step ${step} of 3`}
        color="#C0392B"
        onBack={step === 1 ? undefined : () => setStep((s) => (s - 1) as 1 | 2 | 3)}
        right={
          <View style={styles.stepIndicator}>
            {[1, 2, 3].map((s) => (
              <View
                key={s}
                style={[styles.stepDot, { backgroundColor: s <= step ? "#fff" : "rgba(255,255,255,0.3)" }]}
              />
            ))}
          </View>
        }
      />

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 32 }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {step === 1 && (
          <>
            <View style={styles.stepHeader}>
              <Text style={[styles.stepTitle, { color: colors.text }]}>Vehicle Details</Text>
              <Text style={[styles.stepSub, { color: colors.mutedForeground }]}>Enter the details of the stolen vehicle</Text>
            </View>

            <View style={[styles.plateWrap, { backgroundColor: "#FFF8DC", borderColor: "#C8960C" }]}>
              <Text style={styles.plateLabel}>
                REGISTRATION NUMBER<Text style={{ color: "#C0392B" }}> *</Text>
              </Text>
              <TextInput
                style={styles.plateInput}
                value={plate}
                onChangeText={(t) => {
                  setPlate(t.toUpperCase());
                  if (t.trim()) clearError("plate");
                }}
                maxLength={15}
                placeholder="e.g. AGL 234 KJ"
                accessibilityLabel="Registration number (required)"
                placeholderTextColor="#7A5A00"
                autoCapitalize="characters"
                autoCorrect={false}
              />
            </View>
            <ErrorText message={errors.plate} />

            <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Field label="Make / Brand" required error={errors.make ?? errors.otherMake}>
                <View style={styles.colourGrid}>
                  {MAKES.map((m) => (
                    <TouchableOpacity
                      key={m}
                      style={[styles.chip, { backgroundColor: make === m ? "#C0392B" : colors.muted, borderColor: make === m ? "#C0392B" : colors.border }]}
                      onPress={() => {
                        setMake(m);
                        clearError("make");
                      }}
                    >
                      <Text style={[styles.chipText, { color: make === m ? "#fff" : colors.text }]}>{m}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                {make === "Other" && (
                  <TextInput
                    style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.muted, marginTop: 8 }]}
                    value={otherMake}
                    onChangeText={(value) => {
                      setOtherMake(value);
                      if (value.trim()) clearError("otherMake");
                    }}
                    maxLength={40}
                    placeholder="Enter make..."
                    placeholderTextColor={colors.mutedForeground}
                  />
                )}
              </Field>

              <Field label="Model">
                <TextInput
                  style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.muted }]}
                  value={model}
                  onChangeText={setModel}
                  maxLength={40}
                  placeholder="e.g. Camry, Accord, Corolla..."
                  placeholderTextColor={colors.mutedForeground}
                />
              </Field>

              <Field label="Colour" required error={errors.color}>
                <View style={styles.colourGrid}>
                  {COLORS_LIST.map((c) => (
                    <TouchableOpacity
                      key={c}
                      style={[styles.colourChip, { backgroundColor: color === c ? "#C0392B" : colors.muted, borderColor: color === c ? "#C0392B" : colors.border }]}
                      onPress={() => {
                        setColor(c);
                        clearError("color");
                      }}
                    >
                      <Text style={[styles.colourChipText, { color: color === c ? "#fff" : colors.text }]}>{c}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </Field>

              <Field label="Year (optional)">
                <TextInput
                  style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.muted }]}
                  value={year}
                  onChangeText={setYear}
                  placeholder="e.g. 2020"
                  placeholderTextColor={colors.mutedForeground}
                  keyboardType="number-pad"
                  maxLength={4}
                />
              </Field>
            </View>
          </>
        )}

        {step === 2 && (
          <>
            <View style={styles.stepHeader}>
              <Text style={[styles.stepTitle, { color: colors.text }]}>Theft Details</Text>
              <Text style={[styles.stepSub, { color: colors.mutedForeground }]}>Where and what happened?</Text>
            </View>

            <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Field label="Location of Theft" required error={errors.location}>
                <View style={[styles.locRow, { borderColor: colors.border, backgroundColor: colors.muted }]}>
                  <TextInput
                    style={[styles.locInput, { color: colors.text }]}
                    value={location}
                    onChangeText={(value) => {
                      setLocation(value);
                      if (value.trim()) clearError("location");
                    }}
                    maxLength={200}
                    placeholder="Street, area, or landmark..."
                    placeholderTextColor={colors.mutedForeground}
                    multiline
                  />
                  <TouchableOpacity accessibilityRole="button" accessibilityLabel="Use my current location"
                    style={[styles.gpsBtn, { backgroundColor: "#C0392B" }]}
                    onPress={detectLocation}
                    disabled={locating}
                  >
                    {locating
                      ? <ActivityIndicator color="#fff" size="small" />
                      : <Feather name="crosshair" size={16} color="#fff" />}
                  </TouchableOpacity>
                </View>
                {latitude != null && longitude != null && (
                  <View style={styles.coordRow}>
                    <Feather name="check-circle" size={12} color="#1B5E3B" />
                    <Text style={[styles.coordText, { color: "#1B5E3B" }]}>
                      GPS captured: {describePosition(latitude, longitude)}
                    </Text>
                  </View>
                )}
              </Field>

              <Field label="What happened?" required error={errors.description}>
                <TextInput
                  style={[styles.textarea, { color: colors.text, borderColor: colors.border, backgroundColor: colors.muted }]}
                  value={description}
                  onChangeText={(value) => {
                    setDescription(value);
                    if (value.trim()) clearError("description");
                  }}
                  maxLength={500}
                  placeholder="Describe how the vehicle was stolen, any suspects, direction of travel..."
                  placeholderTextColor={colors.mutedForeground}
                  multiline
                  numberOfLines={4}
                  textAlignVertical="top"
                />
              </Field>

              <Field label="Vehicle Photo (optional)">
                {photoUri ? (
                  <View style={styles.photoWrap}>
                    <Image source={{ uri: photoUri }} style={styles.photoPreview} resizeMode="cover" />
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel="Remove"
                      style={[styles.removePhotoBtn, { backgroundColor: "#C0392B" }]}
                      onPress={() => setPhotoUri(undefined)}
                    >
                      <Feather name="x" size={14} color="#fff" />
                    </TouchableOpacity>
                  </View>
                ) : (
                  <View style={styles.photoRow}>
                    <TouchableOpacity
                      style={[styles.photoBtn, { borderColor: colors.border, backgroundColor: colors.muted }]}
                      onPress={takePhoto}
                    >
                      <Feather name="camera" size={20} color="#C0392B" />
                      <Text style={[styles.photoBtnText, { color: colors.text }]}>Take Photo</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.photoBtn, { borderColor: colors.border, backgroundColor: colors.muted }]}
                      onPress={pickPhoto}
                    >
                      <Feather name="image" size={20} color="#C0392B" />
                      <Text style={[styles.photoBtnText, { color: colors.text }]}>From Gallery</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </Field>
            </View>
          </>
        )}

        {step === 3 && (
          <>
            <View style={styles.stepHeader}>
              <Text style={[styles.stepTitle, { color: colors.text }]}>Your Details</Text>
              <Text style={[styles.stepSub, { color: colors.mutedForeground }]}>Optional — helps FRSC officers follow up with you</Text>
            </View>

            <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Field label="Your Name (optional)">
                <TextInput
                  style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.muted }]}
                  value={reporterName}
                  onChangeText={setReporterName}
                  maxLength={80}
                  placeholder="Anonymous if left blank"
                  placeholderTextColor={colors.mutedForeground}
                  autoCapitalize="words"
                />
              </Field>

              <Field label="Contact Phone (optional)">
                <TextInput
                  style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.muted }]}
                  value={contactPhone}
                  onChangeText={setContactPhone}
                  maxLength={20}
                  placeholder="e.g. 08012345678"
                  placeholderTextColor={colors.mutedForeground}
                  keyboardType="phone-pad"
                />
              </Field>
            </View>

            {/* Summary card */}
            <View style={[styles.summaryCard, { backgroundColor: "#FEE8E8", borderColor: "#C0392B30" }]}>
              <Text style={styles.summaryTitle}>Report Summary</Text>
              <View style={[styles.plateBadge, { borderColor: "#C8960C" }]}>
                <Text style={styles.plateBadgeText}>{plate || "—"}</Text>
              </View>
              <Text style={[styles.summaryLine, { color: "#C0392B" }]}>
                {[color, make, model, year].filter(Boolean).join(" · ") || "Vehicle details not complete"}
              </Text>
              <Text style={[styles.summaryLoc, { color: "#333" }]}>
                <Feather name="map-pin" size={11} /> {location || "Location not set"}
              </Text>
            </View>

            <View style={[styles.broadcastInfo, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Feather name="radio" size={16} color="#1B5E3B" />
              <View style={{ flex: 1 }}>
                <Text style={[styles.broadcastTitle, { color: colors.text }]}>Broadcast Alert</Text>
                <Text style={[styles.broadcastSub, { color: colors.mutedForeground }]}>
                  Nearby app users will receive an immediate alert. The radius expands from 3 km to 30 km over 6 hours.
                </Text>
              </View>
            </View>
          </>
        )}

        {/* Navigation */}
        <View style={styles.navRow}>
          {step < 3 ? (
            <TouchableOpacity
              style={[styles.nextBtn, { backgroundColor: "#C0392B" }]}
              onPress={() => {
                if (step === 1 && !validateStep1()) return;
                if (step === 2 && !validateStep2()) return;
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                setStep((s) => (s + 1) as 1 | 2 | 3);
                setTimeout(() => scrollRef.current?.scrollTo({ y: 0, animated: true }), 100);
              }}
              activeOpacity={0.85}
            >
              <Text style={styles.nextBtnText}>Next</Text>
              <Feather name="arrow-right" size={18} color="#fff" />
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              style={[styles.nextBtn, { backgroundColor: "#C0392B" }, busy && { opacity: 0.7 }]}
              onPress={handleSubmit}
              disabled={busy}
              activeOpacity={0.85}
            >
              {busy
                ? <ActivityIndicator color="#fff" />
                : (<><Feather name="send" size={18} color="#fff" /><Text style={styles.nextBtnText}>Submit Report & Broadcast Alert</Text></>)}
            </TouchableOpacity>
          )}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Field({ label, required, error, children }: { label: string; required?: boolean; error?: string; children: React.ReactNode }) {
  const colors = useColors();
  const red = useReadableColor("#C0392B");
  return (
    <View style={styles.field}>
      <Text style={[styles.fieldLabel, { color: colors.text }]}>
        {label}{required ? <Text style={{ color: red }}> *</Text> : ""}
      </Text>
      {children}
      <ErrorText message={error} />
    </View>
  );
}

function ErrorText({ message }: { message?: string }) {
  if (!message) return null;
  return <Text style={styles.errorText}>{message}</Text>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  stepIndicator: { flexDirection: "row", gap: 5 },
  stepDot: { width: 8, height: 8, borderRadius: 4 },
  scroll: { padding: 16, gap: 12 },
  stepHeader: { alignItems: "center", paddingVertical: 8 },
  stepTitle: { fontSize: 20, fontFamily: "Inter_700Bold" },
  stepSub: { fontSize: 13, fontFamily: "Inter_400Regular", marginTop: 4 },
  plateWrap: { borderWidth: 2, borderRadius: 14, padding: 14, alignItems: "center" },
  plateLabel: { fontSize: 12, fontFamily: "Inter_700Bold", color: "#7A5A00", letterSpacing: 1.2, marginBottom: 6 },
  plateInput: { fontSize: 28, fontFamily: "Inter_700Bold", color: "#5C3D00", textAlign: "center", alignSelf: "stretch", minWidth: 0 },
  card: { borderRadius: 16, borderWidth: 1, padding: 16, gap: 0 },
  field: { marginBottom: 16 },
  fieldLabel: { fontSize: 12, fontFamily: "Inter_700Bold", marginBottom: 8, textTransform: "uppercase", letterSpacing: 0.4 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, height: 48, fontSize: 15, fontFamily: "Inter_500Medium" },
  textarea: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingTop: 12, fontSize: 14, fontFamily: "Inter_400Regular", minHeight: 100 },
  chip: { minHeight: 44, justifyContent: "center", borderWidth: 1, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 },
  chipText: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  colourGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  colourChip: { minHeight: 44, justifyContent: "center", borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  colourChipText: { fontSize: 12, fontFamily: "Inter_600SemiBold" },
  locRow: { flexDirection: "row", alignItems: "flex-start", borderWidth: 1, borderRadius: 12, paddingLeft: 14, paddingVertical: 4, gap: 8 },
  locInput: { flex: 1, fontSize: 14, fontFamily: "Inter_400Regular", paddingVertical: 10, minHeight: 48 },
  gpsBtn: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center", margin: 4 },
  coordRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 6 },
  coordText: { fontSize: 11, fontFamily: "Inter_500Medium" },
  photoRow: { flexDirection: "row", gap: 12 },
  photoBtn: { flex: 1, borderWidth: 1, borderRadius: 14, alignItems: "center", justifyContent: "center", paddingVertical: 18, gap: 8 },
  photoBtnText: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  photoWrap: { position: "relative" },
  photoPreview: { width: "100%", height: 180, borderRadius: 12 },
  removePhotoBtn: { position: "absolute", top: 8, right: 8, width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  summaryCard: { borderWidth: 1, borderRadius: 16, padding: 16, alignItems: "center", gap: 6 },
  summaryTitle: { fontSize: 12, fontFamily: "Inter_700Bold", color: "#C0392B", textTransform: "uppercase", letterSpacing: 1 },
  plateBadge: { borderWidth: 2, borderRadius: 8, paddingHorizontal: 16, paddingVertical: 6, backgroundColor: "#FFF8DC" },
  plateBadgeText: { fontSize: 22, fontFamily: "Inter_700Bold", color: "#5C3D00" },
  errorText: { color: "#C0392B", fontFamily: "Inter_600SemiBold", fontSize: 12, lineHeight: 17, marginTop: 6 },
  summaryLine: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  summaryLoc: { fontSize: 12, fontFamily: "Inter_400Regular" },
  broadcastInfo: { borderWidth: 1, borderRadius: 14, padding: 14, flexDirection: "row", alignItems: "flex-start", gap: 12 },
  broadcastTitle: { fontSize: 14, fontFamily: "Inter_700Bold" },
  broadcastSub: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 2 },
  navRow: { marginTop: 8 },
  nextBtn: { height: 54, borderRadius: 14, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  nextBtnText: { color: "#fff", fontSize: 16, fontFamily: "Inter_700Bold" },
  successIcon: { width: 96, height: 96, borderRadius: 48, alignItems: "center", justifyContent: "center", marginBottom: 20 },
  successTitle: { fontSize: 26, fontFamily: "Inter_700Bold", marginBottom: 8 },
  successPlate: { fontSize: 22, fontFamily: "Inter_700Bold", marginBottom: 12 },
  successSub: { fontSize: 14, fontFamily: "Inter_400Regular", textAlign: "center", marginBottom: 24, lineHeight: 22 },
  successCard: { width: "100%", borderRadius: 16, borderWidth: 1, padding: 16, gap: 12, marginBottom: 24 },
  successRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  successRowText: { fontSize: 13, fontFamily: "Inter_500Medium" },
  doneBtn: { height: 52, width: "100%", borderRadius: 14, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  doneBtnText: { color: "#fff", fontSize: 15, fontFamily: "Inter_700Bold" },
});
