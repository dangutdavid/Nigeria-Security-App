import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import * as ImagePicker from "expo-image-picker";
import * as Location from "expo-location";
import { useRouter } from "expo-router";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Image,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "@/context/AuthContext";
import {
  getProbableCauseLibrary,
  groupProbableCauses,
  IncidentStatus,
  IncidentType,
  ProbableCause,
  SeverityLevel,
  Vehicle,
  Victim,
  useIncidents,
} from "@/context/IncidentContext";
import { useColors } from "@/hooks/useColors";
import { NIGERIA_STATE_LGAS } from "@/data/nigeriaLGAs";
import { notify } from "@/utils/confirm";

type Step = 1 | 2 | 3 | 4;
const TOTAL_STEPS = 4;
const STEP_LABELS = ["Type", "Location", "People", "Evidence"];

// fg: white or near-black, whichever reads on the colour when the card is picked.
const INCIDENT_TYPES: Array<{ value: IncidentType; label: string; icon: string; color: string; fg: string }> = [
  { value: "crash", label: "Road Crash", icon: "alert-triangle", color: "#C0392B", fg: "#fff" },
  { value: "breakdown", label: "Vehicle Breakdown", icon: "tool", color: "#E67E22", fg: "#1A1A2E" },
  { value: "hazard", label: "Road Hazard", icon: "alert-circle", color: "#C8960C", fg: "#1A1A2E" },
  { value: "flooding", label: "Road Flooding", icon: "droplet", color: "#1D5FBF", fg: "#fff" },
];

const SEVERITY_LEVELS: Array<{ value: SeverityLevel; label: string; desc: string; color: string; fg: string }> = [
  { value: "fatal", label: "Fatal", desc: "One or more fatalities", color: "#8B0000", fg: "#fff" },
  { value: "serious", label: "Serious Injury", desc: "Hospitalisation required", color: "#E67E22", fg: "#1A1A2E" },
  { value: "minor", label: "Minor Injury", desc: "Minor injuries only", color: "#27AE60", fg: "#1A1A2E" },
  { value: "property_only", label: "Property Damage", desc: "No injuries", color: "#5B6878", fg: "#fff" },
];

const TYPE_SEVERITY_MAP: Record<IncidentType, SeverityLevel[]> = {
  crash: ["fatal", "serious", "minor", "property_only"],
  breakdown: ["minor", "property_only"],
  hazard: ["serious", "minor", "property_only"],
  flooding: ["fatal", "serious", "minor", "property_only"],
};

const TYPE_SEVERITY_HINT: Record<IncidentType, string> = {
  crash: "Select the highest level of injury sustained.",
  breakdown: "Breakdowns usually involve minor injury or property damage.",
  hazard: "Pick the risk level this hazard created.",
  flooding: "Pick the impact level caused by the flooding.",
};

const VEHICLE_TYPES = ["car", "bus", "truck", "pickup", "van", "motorcycle", "tricycle", "suv", "jeep", "other"];
const VEHICLE_COLOURS = ["White", "Black", "Grey", "Silver", "Blue", "Red", "Green", "Yellow", "Brown", "Other"];
const GENDER_OPTIONS = ["male", "female", "unknown"];
const CONDITION_OPTIONS = ["injured", "uninjured", "critical", "fatal", "unknown"];

const NIGERIA_STATES = [
  "Abia", "Adamawa", "Akwa Ibom", "Anambra", "Bauchi", "Bayelsa", "Benue", "Borno",
  "Cross River", "Delta", "Ebonyi", "Edo", "Ekiti", "Enugu", "FCT", "Gombe", "Imo",
  "Jigawa", "Kaduna", "Kano", "Katsina", "Kebbi", "Kogi", "Kwara", "Lagos", "Nasarawa",
  "Niger", "Ogun", "Ondo", "Osun", "Oyo", "Plateau", "Rivers", "Sokoto", "Taraba",
  "Yobe", "Zamfara",
];

interface FormState {
  type: IncidentType | null;
  severity: SeverityLevel | null;
  state: string;
  lga: string;
  location: string;
  description: string;
  latitude: number | null;
  longitude: number | null;
  gpsAccuracy: number | null;
  probableCauses: ProbableCause[];
  vehicles: Vehicle[];
  victims: Victim[];
  evidence: string[];
  notes: string;
}

function FieldInput({ colors, label, value, onChangeText, placeholder, multiline, rows }: any) {
  return (
    <View style={{ gap: 8 }}>
      <Text style={[s.fieldLabel, { color: colors.mutedForeground }]}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.mutedForeground}
        multiline={multiline}
        numberOfLines={rows}
        style={[
          s.input,
          {
            color: colors.text,
            backgroundColor: colors.card,
            borderColor: colors.border,
            minHeight: multiline ? 96 : 48,
            textAlignVertical: multiline ? "top" : "center",
          },
        ]}
      />
    </View>
  );
}

function StepPill({ label, active, done, colors }: { label: string; active: boolean; done?: boolean; colors: any }) {
  return (
    <View style={[
      s.stepPill,
      {
        backgroundColor: active ? colors.primary : done ? colors.success + "18" : colors.muted,
        borderColor: active ? colors.primary : done ? colors.success : colors.border,
      },
    ]}>
      {done && !active && <Feather name="check" size={11} color={colors.successText} />}
      <Text style={[s.stepPillText, { color: active ? "#fff" : done ? colors.successText : colors.mutedForeground }]}>{label}</Text>
    </View>
  );
}

function ChoiceChips({
  colors,
  value,
  options,
  onChange,
  label,
}: {
  colors: any;
  value: string;
  options: string[];
  onChange: (value: string) => void;
  label?: string;
}) {
  return (
    <View style={{ gap: 8 }}>
      {label ? <Text style={[s.fieldLabel, { color: colors.mutedForeground }]}>{label}</Text> : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
        {options.map((option) => {
          const active = value.toLowerCase() === option.toLowerCase();
          return (
            <TouchableOpacity key={option} style={[s.choiceChip, { backgroundColor: active ? colors.primary : colors.muted, borderColor: active ? colors.primary : colors.border }]} onPress={() => onChange(option)}>
              <Text style={[s.choiceChipText, { color: active ? "#fff" : colors.text }]}>{option}</Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </View>
  );
}

export default function ReportScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user } = useAuth();
  const { addIncident } = useIncidents();

  const [step, setStep] = useState<Step>(1);
  const [lgaSearch, setLgaSearch] = useState("");
  const progressAnim = useRef(new Animated.Value(1 / TOTAL_STEPS)).current;
  const [form, setForm] = useState<FormState>({
    type: null,
    severity: null,
    state: "FCT",
    lga: "",
    location: "",
    description: "",
    latitude: null,
    longitude: null,
    gpsAccuracy: null,
    probableCauses: [],
    vehicles: [],
    victims: [],
    evidence: [],
    notes: "",
  });

  const selectedLgas = useMemo(() => NIGERIA_STATE_LGAS.find((s) => s.name === form.state)?.lgas ?? [], [form.state]);
  const filteredLgas = useMemo(() => selectedLgas.filter((l) => !lgaSearch || l.toLowerCase().includes(lgaSearch.toLowerCase())), [selectedLgas, lgaSearch]);
  const allowedSeverities = form.type ? TYPE_SEVERITY_MAP[form.type] : [];
  const probableCauseGroups = groupProbableCauses(form.type);
  const stepDone: Record<number, boolean> = {
    1: !!(form.type && form.severity),
    2: !!(form.state && form.location),
    3: step > 3,
    4: false,
  };

  useEffect(() => {
    Animated.timing(progressAnim, {
      toValue: step / TOTAL_STEPS,
      duration: 280,
      useNativeDriver: false,
    }).start();
  }, [step]);

  function update(fields: Partial<FormState>) {
    setForm((f) => ({ ...f, ...fields }));
  }

  function pickType(type: IncidentType) {
    update({ type, severity: null, probableCauses: [] });
  }

  function pickSeverity(severity: SeverityLevel) {
    if (form.type && !TYPE_SEVERITY_MAP[form.type].includes(severity)) return;
    update({ severity });
  }

  function toggleProbableCause(item: ProbableCause) {
    const exists = form.probableCauses.some((cause) => cause.code === item.code);
    update({ probableCauses: exists ? form.probableCauses.filter((cause) => cause.code !== item.code) : [...form.probableCauses, item] });
  }

  async function useGps() {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") {
        notify("Location denied", "Enable location permission to detect the incident area.");
        return;
      }
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      // The position counts on its own; the state and LGA from it are a bonus
      // (the address lookup gives nothing in a browser or without signal).
      const position = { latitude: pos.coords.latitude, longitude: pos.coords.longitude, gpsAccuracy: pos.coords.accuracy ?? null };
      const [geo] = await Location.reverseGeocodeAsync({ latitude: position.latitude, longitude: position.longitude }).catch(() => []);
      if (geo?.region) {
        const detectedState = NIGERIA_STATES.find((s) => s.toLowerCase() === geo.region?.toLowerCase()) ?? form.state;
        const matchLga = selectedLgas.find((l) => geo.subregion?.toLowerCase().includes(l.toLowerCase()) || l.toLowerCase().includes((geo.subregion ?? "").toLowerCase()));
        update({ state: detectedState, lga: matchLga ?? form.lga, ...position });
        if (detectedState !== form.state) setLgaSearch("");
      } else {
        update(position);
      }
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch {
      notify("GPS error", "Could not detect your location.");
    }
  }

  async function pickPhoto(useCamera: boolean) {
    if (Platform.OS === "web") {
      notify("Not available", useCamera ? "Camera is not supported on web." : "Photo library is not supported on web.");
      return;
    }
    const permission = useCamera
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (permission.status !== "granted") {
      notify("Permission denied", "Please allow access to attach evidence photos.");
      return;
    }
    if (useCamera) {
      const result = await ImagePicker.launchCameraAsync({ quality: 0.75 });
      if (!result.canceled && result.assets[0]) {
        update({ evidence: [...new Set([...form.evidence, result.assets[0].uri])] });
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
    } else {
      const result = await ImagePicker.launchImageLibraryAsync({
        quality: 0.75,
        allowsMultipleSelection: true,
        // Photos only: the server stores evidence photos, not videos.
        mediaTypes: ["images"],
      });
      if (!result.canceled && result.assets.length > 0) {
        const newUris = result.assets.map((a) => a.uri);
        update({ evidence: [...new Set([...form.evidence, ...newUris])] });
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
    }
  }

  function removeEvidence(uri: string) {
    update({ evidence: form.evidence.filter((e) => e !== uri) });
  }

  function addVehicle() {
    update({ vehicles: [...form.vehicles, { id: Date.now().toString(), plate: "", make: "", model: "", colour: "", type: "car" }] });
  }

  function updateVehicle(id: string, fields: Partial<Vehicle>) {
    update({ vehicles: form.vehicles.map((v) => (v.id === id ? { ...v, ...fields } : v)) });
  }

  function removeVehicle(id: string) {
    update({ vehicles: form.vehicles.filter((v) => v.id !== id) });
  }

  function addVictim() {
    update({ victims: [...form.victims, { id: Date.now().toString(), name: "", age: "", gender: "unknown", condition: "injured" }] });
  }

  function updateVictim(id: string, fields: Partial<Victim>) {
    update({ victims: form.victims.map((v) => (v.id === id ? { ...v, ...fields } : v)) });
  }

  function removeVictim(id: string) {
    update({ victims: form.victims.filter((v) => v.id !== id) });
  }

  function prevStep() {
    if (step > 1) setStep((s) => (s - 1) as Step);
    else router.back();
  }

  function nextStep() {
    if (!canContinue()) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      if (step === 1) notify("Required", "Please select an incident type and severity before continuing.");
      else if (step === 2) notify("Required", "Please enter a location, LGA, and state before continuing.");
      return;
    }
    if (step < TOTAL_STEPS) setStep((s) => (s + 1) as Step);
  }

  function canContinue() {
    if (step === 1) return !!form.type && !!form.severity;
    if (step === 2) return !!form.state && !!form.lga && !!form.location;
    return true;
  }

  function saveDraft() {
    if (!user || !form.type) return;
    const incident = {
      id: `DRAFT-${Date.now()}`,
      title: `[DRAFT] ${form.type.toUpperCase()} - ${form.location || form.lga || form.state || "Untitled"}`,
      type: form.type,
      severity: form.severity ?? "minor",
      status: "draft" as IncidentStatus,
      reportedBy: user.id,
      reportedByName: user.name,
      location: form.location || form.lga || form.state,
      state: form.state,
      lga: form.lga,
      description: form.description,
      probableCauses: form.probableCauses,
      latitude: form.latitude ?? 0,
      longitude: form.longitude ?? 0,
      gpsAccuracy: form.gpsAccuracy,
      vehicles: form.vehicles,
      victims: form.victims,
      evidence: form.evidence.map((uri, idx) => ({ id: `ev-${Date.now()}-${idx}`, uri })),
      notes: form.notes,
      dateTime: new Date().toISOString(),
      timeline: [{ id: `TL-${Date.now()}`, action: "Draft saved", by: user.name, timestamp: new Date().toISOString() }],
      pendingSync: false,
    } as any;
    void addIncident(incident);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    router.replace("/(tabs)/cases");
  }

  function submit() {
    if (!user || !form.type || !form.severity) return;
    const incident = {
      id: `INC-${Date.now()}`,
      title: `${form.type.toUpperCase()} - ${form.location || form.lga || form.state}`,
      type: form.type,
      severity: form.severity,
      status: "submitted" as IncidentStatus,
      reportedBy: user.id,
      reportedByName: user.name,
      location: form.location || form.lga || form.state,
      state: form.state,
      lga: form.lga,
      description: form.description,
      probableCauses: form.probableCauses,
      latitude: form.latitude ?? 0,
      longitude: form.longitude ?? 0,
      gpsAccuracy: form.gpsAccuracy,
      vehicles: form.vehicles,
      victims: form.victims,
      evidence: form.evidence.map((uri, idx) => ({
        id: `ev-${Date.now()}-${idx}`,
        uri,
      })),
      notes: form.notes,
      dateTime: new Date().toISOString(),
      timeline: [{ id: `TL-${Date.now()}`, action: "Incident reported", by: user.name, timestamp: new Date().toISOString() }],
      pendingSync: false,
    } as any;
    void addIncident(incident);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    router.replace("/(tabs)/cases");
  }

  const topPad = insets.top + (Platform.OS === "web" ? 20 : 0);
  const bottomPad = insets.bottom + 24;

  return (
    <View style={[s.root, { backgroundColor: colors.background }]}> 
      <View style={[s.header, { paddingTop: topPad, borderBottomColor: colors.border, backgroundColor: colors.card }]}> 
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close" onPress={() => router.back()}>
          <Feather name="x" size={22} color={colors.text} />
        </TouchableOpacity>
        <View style={{ flex: 1, alignItems: "center" }}>
          <Text style={[s.title, { color: colors.text }]}>Report Incident</Text>
          <Text style={[s.subtitle, { color: colors.mutedForeground }]}>Step {step} of {TOTAL_STEPS}</Text>
        </View>
        {form.type ? (
          <TouchableOpacity onPress={saveDraft} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Text style={[s.draftLink, { color: colors.warningText }]}>Save Draft</Text>
          </TouchableOpacity>
        ) : (
          <View style={{ width: 22 }} />
        )}
      </View>

      {/* Animated progress bar */}
      <View style={[s.progressTrack, { backgroundColor: colors.muted }]}>
        <Animated.View
          style={[
            s.progressFill,
            {
              backgroundColor: colors.primary,
              width: progressAnim.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }),
            },
          ]}
        />
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: bottomPad }} showsVerticalScrollIndicator={false}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginBottom: 16 }}>
          {STEP_LABELS.map((label, idx) => (
            <StepPill
              key={label}
              label={label}
              active={step === idx + 1}
              done={step > idx + 1 || (step !== idx + 1 && !!stepDone[idx + 1])}
              colors={colors}
            />
          ))}
        </ScrollView>

        {step === 1 && (
          <View style={{ gap: 16 }}>
            <Text style={[s.sectionTitle, { color: colors.mutedForeground }]}>INCIDENT TYPE</Text>
            <View style={s.cardGrid}>
              {INCIDENT_TYPES.map((item) => {
                const active = form.type === item.value;
                return (
                  <TouchableOpacity key={item.value} style={[s.typeCard, { backgroundColor: active ? item.color : colors.card, borderColor: active ? item.color : colors.border }]} onPress={() => pickType(item.value)}>
                    <Feather name={item.icon as any} size={20} color={active ? item.fg : item.color} />
                    <Text style={[s.typeLabel, { color: active ? item.fg : colors.text }]}>{item.label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {form.type ? (
              <View style={{ gap: 10 }}>
                <Text style={[s.sectionTitle, { color: colors.mutedForeground }]}>SEVERITY</Text>
                <Text style={[s.helper, { color: colors.mutedForeground }]}>{TYPE_SEVERITY_HINT[form.type]}</Text>
                {SEVERITY_LEVELS.filter((sev) => allowedSeverities.includes(sev.value)).map((sev) => {
                  const active = form.severity === sev.value;
                  return (
                    <TouchableOpacity key={sev.value} style={[s.severityRow, { backgroundColor: active ? sev.color : colors.card, borderColor: active ? sev.color : colors.border }]} onPress={() => pickSeverity(sev.value)}>
                      <View style={[s.dot, { backgroundColor: active ? sev.fg : sev.color }]} />
                      <View style={{ flex: 1 }}>
                        <Text style={[s.rowTitle, { color: active ? sev.fg : colors.text }]}>{sev.label}</Text>
                        <Text style={[s.rowSub, { color: active ? sev.fg : colors.mutedForeground }]}>{sev.desc}</Text>
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            ) : null}
          </View>
        )}

        {step === 2 && (
          <View style={{ gap: 16 }}>
            <Text style={[s.sectionTitle, { color: colors.mutedForeground }]}>LOCATION DETAILS</Text>
            <TouchableOpacity style={[s.gpsBtn, { backgroundColor: colors.primary }]} onPress={useGps}>
              <Feather name="navigation" size={14} color="#fff" />
              <Text style={s.gpsBtnText}>Use My Location</Text>
            </TouchableOpacity>
            {form.latitude !== undefined && form.latitude !== null && (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: colors.successLight, borderWidth: 1, borderColor: colors.success + "40" }}>
                <Feather name="check-circle" size={12} color={colors.successText} />
                <Text style={{ fontSize: 12, fontFamily: "Inter_500Medium", color: colors.successText }}>
                  GPS obtained{form.gpsAccuracy !== null && form.gpsAccuracy !== undefined ? ` · ±${Math.round(form.gpsAccuracy)}m accuracy` : ""}
                </Text>
              </View>
            )}

            <View>
              <Text style={[s.fieldLabel, { color: colors.mutedForeground }]}>State</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingVertical: 4 }}>
                {NIGERIA_STATES.map((st) => (
                  <TouchableOpacity key={st} style={[s.chip, { backgroundColor: form.state === st ? colors.primary : colors.muted, borderColor: form.state === st ? colors.primary : colors.border }]} onPress={() => update({ state: st, lga: "" })}>
                    <Text style={[s.chipText, { color: form.state === st ? "#fff" : colors.mutedForeground }]}>{st}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </View>

            <View>
              <Text style={[s.fieldLabel, { color: colors.mutedForeground }]}>LGA</Text>
              <View style={[s.searchBox, { borderColor: colors.border, backgroundColor: colors.muted }]}> 
                <Feather name="search" size={13} color={colors.mutedForeground} />
                <TextInput value={lgaSearch} onChangeText={setLgaSearch} placeholder={`Search ${selectedLgas.length} LGAs…`} placeholderTextColor={colors.mutedForeground} style={[s.searchInput, { color: colors.text }]} />
                {lgaSearch ? <TouchableOpacity accessibilityRole="button" accessibilityLabel="Clear" onPress={() => setLgaSearch("")}><Feather name="x" size={13} color={colors.mutedForeground} /></TouchableOpacity> : null}
              </View>
              {form.lga ? (
                <TouchableOpacity style={[s.selected, { borderColor: colors.primary, backgroundColor: colors.primary + "15" }]} onPress={() => update({ lga: "" })}>
                  <Feather name="map-pin" size={13} color={colors.tint} />
                  <Text style={[s.selectedText, { color: colors.tint }]}>{form.lga}</Text>
                  <Feather name="x" size={13} color={colors.tint} />
                </TouchableOpacity>
              ) : null}
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingVertical: 6 }}>
                {filteredLgas.map((lga) => {
                  const active = form.lga === lga;
                  return (
                    <TouchableOpacity key={lga} style={[s.chip, { backgroundColor: active ? colors.primary : colors.muted, borderColor: active ? colors.primary : colors.border }]} onPress={() => update({ lga })}>
                      <Text style={[s.chipText, { color: active ? "#fff" : colors.mutedForeground }]}>{lga}</Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
              <FieldInput colors={colors} label="Location" value={form.location} onChangeText={(location: string) => update({ location })} placeholder="Road, landmark, junction…" />
            </View>
          </View>
        )}

        {step === 3 && (
          <View style={{ gap: 16 }}>
            <Text style={[s.sectionTitle, { color: colors.mutedForeground }]}>PEOPLE & VEHICLES</Text>

            <View style={[s.block, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={s.sectionHeaderRow}>
                <Text style={[s.blockTitle, { color: colors.text }]}>Vehicles ({form.vehicles.length})</Text>
                <TouchableOpacity onPress={addVehicle}>
                  <Text style={[s.linkText, { color: colors.tint }]}>Add vehicle</Text>
                </TouchableOpacity>
              </View>
              {form.vehicles.length === 0 ? (
                <TouchableOpacity style={[s.emptyAction, { borderColor: colors.border, backgroundColor: colors.muted }]} onPress={addVehicle}>
                  <Feather name="plus" size={14} color={colors.tint} />
                  <Text style={[s.emptyActionText, { color: colors.text }]}>Add the first vehicle</Text>
                </TouchableOpacity>
              ) : (
                form.vehicles.map((vehicle) => (
                  <View key={vehicle.id} style={[s.entryCard, { borderColor: colors.border, backgroundColor: colors.background }]}>
                    <View style={s.sectionHeaderRow}>
                      <Text style={[s.entryTitle, { color: colors.text }]}>Vehicle</Text>
                      <TouchableOpacity accessibilityRole="button" accessibilityLabel="Delete" onPress={() => removeVehicle(vehicle.id)}>
                        <Feather name="trash-2" size={14} color={colors.fatal} />
                      </TouchableOpacity>
                    </View>
                    <FieldInput colors={colors} label="Plate" value={vehicle.plate} onChangeText={(plate: string) => updateVehicle(vehicle.id, { plate })} placeholder="ABC 123 XY" />
                    <View style={s.twoCol}>
                      <FieldInput colors={colors} label="Make" value={vehicle.make} onChangeText={(make: string) => updateVehicle(vehicle.id, { make })} placeholder="Toyota" />
                      <FieldInput colors={colors} label="Model" value={vehicle.model} onChangeText={(model: string) => updateVehicle(vehicle.id, { model })} placeholder="Corolla" />
                    </View>
                    <ChoiceChips colors={colors} label="Colour" value={vehicle.colour} options={VEHICLE_COLOURS} onChange={(colour) => updateVehicle(vehicle.id, { colour })} />
                    <ChoiceChips colors={colors} label="Type" value={vehicle.type} options={VEHICLE_TYPES} onChange={(type) => updateVehicle(vehicle.id, { type: type as Vehicle["type"] })} />
                  </View>
                ))
              )}
            </View>

            <View style={[s.block, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={s.sectionHeaderRow}>
                <Text style={[s.blockTitle, { color: colors.text }]}>Victims / persons{form.victims.length > 0 ? ` (${form.victims.length})` : ""}</Text>
                <TouchableOpacity onPress={addVictim}>
                  <Text style={[s.linkText, { color: colors.tint }]}>Add person</Text>
                </TouchableOpacity>
              </View>
              {form.victims.length === 0 ? (
                <TouchableOpacity style={[s.emptyAction, { borderColor: colors.border, backgroundColor: colors.muted }]} onPress={addVictim}>
                  <Feather name="plus" size={14} color={colors.tint} />
                  <Text style={[s.emptyActionText, { color: colors.text }]}>Add the first person</Text>
                </TouchableOpacity>
              ) : (
                form.victims.map((victim) => (
                  <View key={victim.id} style={[s.entryCard, { borderColor: colors.border, backgroundColor: colors.background }]}>
                    <View style={s.sectionHeaderRow}>
                      <Text style={[s.entryTitle, { color: colors.text }]}>Person</Text>
                      <TouchableOpacity accessibilityRole="button" accessibilityLabel="Delete" onPress={() => removeVictim(victim.id)}>
                        <Feather name="trash-2" size={14} color={colors.fatal} />
                      </TouchableOpacity>
                    </View>
                    <FieldInput colors={colors} label="Name" value={victim.name} onChangeText={(name: string) => updateVictim(victim.id, { name })} placeholder="Full name" />
                    <View style={s.twoCol}>
                      <FieldInput colors={colors} label="Age" value={victim.age} onChangeText={(age: string) => updateVictim(victim.id, { age })} placeholder="34" keyboardType="number-pad" />
                      <ChoiceChips colors={colors} label="Gender" value={victim.gender} options={GENDER_OPTIONS} onChange={(gender) => updateVictim(victim.id, { gender: gender as any })} />
                    </View>
                    <ChoiceChips colors={colors} label="Condition" value={victim.condition} options={CONDITION_OPTIONS} onChange={(condition) => updateVictim(victim.id, { condition: condition as any })} />
                  </View>
                ))
              )}
            </View>

            <Text style={[s.sectionTitle, { color: colors.mutedForeground }]}>POTENTIAL CAUSES</Text>
            {probableCauseGroups.map(([category, items]) => (
              <View key={category} style={[s.block, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Text style={[s.blockTitle, { color: colors.text }]}>{category === "driver" ? "Driver factors" : category === "vehicle" ? "Vehicle factors" : category === "environment" ? "Environmental factors" : category === "temporal" ? "Temporal factors" : category === "road" ? "Road factors" : "Other"}</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
                  {items.map((item) => {
                    const selected = form.probableCauses.some((cause) => cause.code === item.code);
                    return (
                      <TouchableOpacity key={item.code} onPress={() => toggleProbableCause(item)} style={[s.causeChip, { backgroundColor: selected ? colors.primary : colors.muted, borderColor: selected ? colors.primary : colors.border }]}>
                        <Text style={[s.causeCode, { color: selected ? "#fff" : colors.primary }]}>{item.code}</Text>
                        <Text style={[s.causeLabel, { color: selected ? "#fff" : colors.mutedForeground }]}>{item.label}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            ))}
          </View>
        )}

        {step === 4 && (
          <View style={{ gap: 16 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={[s.sectionTitle, { color: colors.mutedForeground }]}>EVIDENCE</Text>
              {form.evidence.length > 0 && (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: colors.primary + "14", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 }}>
                  <Feather name="image" size={11} color={colors.tint} />
                  <Text style={{ fontSize: 11, fontFamily: "Inter_700Bold", color: colors.tint }}>{form.evidence.length} photo{form.evidence.length !== 1 ? "s" : ""}</Text>
                </View>
              )}
            </View>
            <View style={s.evidenceRow}>
              <TouchableOpacity style={[s.addBtn, { backgroundColor: colors.primary }]} onPress={() => pickPhoto(true)}>
                <Feather name="camera" size={14} color="#fff" />
                <Text style={s.addBtnText}>Camera</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[s.addBtn, { backgroundColor: colors.secondary }]} onPress={() => pickPhoto(false)}>
                <Feather name="image" size={14} color={colors.secondaryForeground} />
                <Text style={[s.addBtnText, { color: colors.secondaryForeground }]}>Gallery</Text>
              </TouchableOpacity>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
              {form.evidence.map((uri) => (
                <View key={uri} style={[s.evidenceThumb, { borderColor: colors.border }]}> 
                  <Image source={{ uri }} style={s.evidenceImage} />
                  <TouchableOpacity accessibilityRole="button" accessibilityLabel="Remove" style={[s.evidenceRemove, { backgroundColor: colors.fatal }]} onPress={() => removeEvidence(uri)}>
                    <Feather name="x" size={12} color="#fff" />
                  </TouchableOpacity>
                </View>
              ))}
            </ScrollView>
            <FieldInput colors={colors} label="Notes" value={form.notes} onChangeText={(notes: string) => update({ notes })} placeholder="Additional remarks…" multiline rows={4} />

            {/* Pre-submission summary */}
            <View style={[s.summaryCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Text style={[s.sectionTitle, { color: colors.mutedForeground, marginBottom: 10 }]}>REPORT SUMMARY</Text>
              <View style={s.summaryRow}>
                <Feather name="alert-triangle" size={14} color={colors.mutedForeground} />
                <Text style={[s.summaryLabel, { color: colors.mutedForeground }]}>Type</Text>
                <Text style={[s.summaryValue, { color: colors.text }]}>{form.type ? INCIDENT_TYPES.find((t) => t.value === form.type)?.label : "—"}</Text>
              </View>
              <View style={s.summaryRow}>
                <Feather name="zap" size={14} color={colors.mutedForeground} />
                <Text style={[s.summaryLabel, { color: colors.mutedForeground }]}>Severity</Text>
                <Text style={[s.summaryValue, { color: form.severity ? colors.text : colors.mutedForeground }]}>
                  {form.severity ? SEVERITY_LEVELS.find((sv) => sv.value === form.severity)?.label : "—"}
                </Text>
              </View>
              <View style={s.summaryRow}>
                <Feather name="map-pin" size={14} color={colors.mutedForeground} />
                <Text style={[s.summaryLabel, { color: colors.mutedForeground }]}>Location</Text>
                <Text style={[s.summaryValue, { color: colors.text }]} numberOfLines={1}>
                  {[form.location, form.lga, form.state].filter(Boolean).join(", ") || "—"}
                </Text>
              </View>
              <View style={s.summaryRow}>
                <Feather name="truck" size={14} color={colors.mutedForeground} />
                <Text style={[s.summaryLabel, { color: colors.mutedForeground }]}>Vehicles</Text>
                <Text style={[s.summaryValue, { color: colors.text }]}>{form.vehicles.length}</Text>
              </View>
              <View style={s.summaryRow}>
                <Feather name="users" size={14} color={colors.mutedForeground} />
                <Text style={[s.summaryLabel, { color: colors.mutedForeground }]}>Persons</Text>
                <Text style={[s.summaryValue, { color: colors.text }]}>{form.victims.length}</Text>
              </View>
              <View style={[s.summaryRow, { borderBottomWidth: 0 }]}>
                <Feather name="camera" size={14} color={colors.mutedForeground} />
                <Text style={[s.summaryLabel, { color: colors.mutedForeground }]}>Evidence</Text>
                <Text style={[s.summaryValue, { color: colors.text }]}>{form.evidence.length} photo{form.evidence.length !== 1 ? "s" : ""}</Text>
              </View>
            </View>
          </View>
        )}
      </ScrollView>

      <View style={[s.footer, { borderTopColor: colors.border, backgroundColor: colors.card, paddingBottom: insets.bottom + 12 }]}>
        <TouchableOpacity style={[s.navBtn, { borderColor: colors.border }]} onPress={prevStep}>
          <Text style={[s.navBtnText, { color: colors.text }]}>Back</Text>
        </TouchableOpacity>
        {step < TOTAL_STEPS ? (
          <TouchableOpacity
            style={[s.navBtn, s.navBtnPrimary, { backgroundColor: canContinue() ? colors.primary : colors.muted, borderColor: canContinue() ? colors.primary : colors.border }]}
            onPress={nextStep}
          >
            <Text style={[s.navBtnText, { color: canContinue() ? "#fff" : colors.mutedForeground }]}>Continue</Text>
            <Feather name="arrow-right" size={14} color={canContinue() ? "#fff" : colors.mutedForeground} />
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            style={[s.navBtn, s.navBtnPrimary, { backgroundColor: colors.primary, borderColor: colors.primary }]}
            onPress={submit}
          >
            <Feather name="send" size={14} color="#fff" />
            <Text style={[s.navBtnText, { color: "#fff" }]}>Submit Report</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingBottom: 12, borderBottomWidth: 1 },
  title: { fontSize: 18, fontFamily: "Inter_700Bold" },
  subtitle: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 2 },
  sectionTitle: { fontSize: 12, fontFamily: "Inter_700Bold", letterSpacing: 0.6 },
  sectionHeaderRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  helper: { fontSize: 12, fontFamily: "Inter_400Regular" },
  cardGrid: { gap: 10 },
  typeCard: { borderWidth: 1, borderRadius: 14, padding: 14, flexDirection: "row", alignItems: "center", gap: 10 },
  typeLabel: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  severityRow: { borderWidth: 1, borderRadius: 14, padding: 14, flexDirection: "row", alignItems: "center", gap: 10 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  rowTitle: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  rowSub: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 2 },
  fieldLabel: { fontSize: 12, fontFamily: "Inter_600SemiBold" },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 12, fontSize: 14, fontFamily: "Inter_400Regular" },
  stepPill: { flexDirection: "row", alignItems: "center", gap: 4, borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 7 },
  stepPillText: { fontSize: 12, fontFamily: "Inter_600SemiBold" },
  choiceChip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8 },
  choiceChipText: { fontSize: 12, fontFamily: "Inter_500Medium", textTransform: "capitalize" },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8 },
  chipText: { fontSize: 12, fontFamily: "Inter_500Medium" },
  searchBox: { flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8, marginBottom: 10 },
  searchInput: { flex: 1, fontSize: 13, fontFamily: "Inter_400Regular" },
  selected: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 7, marginBottom: 8, alignSelf: "flex-start" },
  selectedText: { fontSize: 12, fontFamily: "Inter_600SemiBold" },
  linkText: { fontSize: 12, fontFamily: "Inter_700Bold" },
  emptyHint: { fontSize: 13, fontFamily: "Inter_400Regular" },
  emptyAction: { flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 12 },
  emptyActionText: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  entryCard: { borderWidth: 1, borderRadius: 14, padding: 12, gap: 10 },
  entryTitle: { fontSize: 13, fontFamily: "Inter_700Bold" },
  twoCol: { flexDirection: "row", gap: 10 },
  gpsBtn: { flexDirection: "row", alignItems: "center", gap: 8, alignSelf: "flex-start", paddingHorizontal: 14, paddingVertical: 10, borderRadius: 999 },
  gpsBtnText: { color: "#fff", fontSize: 13, fontFamily: "Inter_700Bold" },
  addBtn: { flexDirection: "row", alignItems: "center", gap: 8, alignSelf: "flex-start", paddingHorizontal: 14, paddingVertical: 10, borderRadius: 999 },
  addBtnText: { color: "#fff", fontSize: 13, fontFamily: "Inter_700Bold" },
  block: { borderWidth: 1, borderRadius: 14, padding: 14, gap: 10 },
  blockTitle: { fontSize: 14, fontFamily: "Inter_700Bold" },
  causeChip: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8, minWidth: 120, flexGrow: 1 },
  causeCode: { fontSize: 12, fontFamily: "Inter_700Bold" },
  causeLabel: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 2 },
  evidenceRow: { flexDirection: "row", gap: 10 },
  evidenceThumb: { width: 88, height: 88, borderRadius: 12, borderWidth: 1, overflow: "hidden" },
  evidenceImage: { width: "100%", height: "100%" },
  evidenceRemove: { position: "absolute", top: 6, right: 6, width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  reviewCard: { borderWidth: 1, borderRadius: 14, padding: 14, gap: 8 },
  reviewTitle: { fontSize: 16, fontFamily: "Inter_700Bold" },
  reviewLine: { fontSize: 13, fontFamily: "Inter_400Regular" },
  summaryCard: { borderWidth: 1, borderRadius: 14, padding: 14 },
  summaryRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: "rgba(0,0,0,0.06)" },
  summaryLabel: { fontSize: 12, fontFamily: "Inter_500Medium", width: 60 },
  summaryValue: { flex: 1, fontSize: 13, fontFamily: "Inter_600SemiBold", textAlign: "right" },
  footer: { flexDirection: "row", gap: 10, paddingHorizontal: 16, paddingTop: 12, borderTopWidth: 1 },
  navBtn: { flex: 1, height: 48, borderWidth: 1, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  navBtnPrimary: { flexDirection: "row", gap: 6 },
  navBtnText: { fontSize: 14, fontFamily: "Inter_700Bold" },
  progressTrack: { height: 3, width: "100%" },
  progressFill: { height: 3, borderRadius: 1.5 },
  draftLink: { fontSize: 12, fontFamily: "Inter_700Bold" },
});
