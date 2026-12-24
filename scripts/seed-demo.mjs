#!/usr/bin/env node
// Demo data for an end-to-end walkthrough, put in through the API the way the
// app does it: citizen reports (both agencies, every status, GPS and typed
// addresses, photos), staff progress with notes and assignments, a report
// passed from FRSC to the police, an officer-conduct complaint for the admin
// desk, and stolen vehicles for the plate check.
//
//   node scripts/seed-demo.mjs [api base, default http://localhost:8082/api]
//
// Safe to run again: reports are sent with fixed client ids, so a second run
// gets the same reports back and only finishes steps that are missing. It
// needs the demo accounts, so it does nothing on a production server.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const API = (process.argv[2] || process.env.API_BASE_URL || "http://localhost:8082/api").replace(/\/$/, "");
const ASSETS = join(dirname(fileURLToPath(import.meta.url)), "demo-assets");
// References already made on each server, so a re-run does not resend them:
// a resend is answered as a replay but still counts against the hourly
// per-address submit limit.
const STATE_FILE = process.env.DEMO_SEED_STATE || join(dirname(fileURLToPath(import.meta.url)), "..", ".dev-stack", "demo-seed.json");
const ORDER = ["submitted", "triaged", "assigned", "in_progress", "resolved", "closed"];

// Staff who move the reports along (supervisors: no second factor needed).
const STAFF = {
  frsc: { badgeNumber: "SV-042", pin: "1234", agency: "frsc" },
  police: { badgeNumber: "NPF-042", pin: "1234", agency: "police" },
  // Only administrators pass a report from one agency to another.
  admin: { badgeNumber: "ADMIN-001", pin: "1234", agency: "admin" },
};

// Each report: what a citizen sends, then where staff have taken it.
const REPORTS = [
  // ── FRSC ──────────────────────────────────────────────────────────────
  {
    key: "frsc-crash-kubwa", agency: "frsc", photos: ["road-crash-1.jpg", "road-crash-2.jpg"],
    body: { incidentType: "road_crash", emergencyLevel: "critical", description: "Two cars collided on the Kubwa Expressway near the Dutse junction. One driver is trapped and traffic is building up towards Zuba.", location: "Kubwa Expressway, Dutse junction", latitude: 9.1415, longitude: 7.3652, state: "FCT", lga: "Bwari", locationSource: "gps", contactName: "Ngozi Adebayo", contactPhone: "+2348030000101" },
    to: "in_progress", assignTo: "Okafor Emmanuel (FO-001)",
    notes: ["Ambulance requested from Kubwa General Hospital.", "Patrol team on scene; outer lane closed."],
  },
  {
    key: "frsc-pothole-airport", agency: "frsc", photos: ["road-hazard.jpg"],
    body: { incidentType: "road_hazard", emergencyLevel: "high", description: "Deep pothole in the fast lane of Airport Road after the Lugbe bridge. Cars are swerving at speed to avoid it.", location: "Airport Road, after Lugbe bridge", latitude: 8.9806, longitude: 7.3622, state: "FCT", lga: "AMAC", locationSource: "gps" },
    to: "triaged", notes: ["Reported to FCTA road maintenance; warning cones requested."],
  },
  {
    key: "frsc-obstruction-berger", agency: "frsc",
    body: { incidentType: "traffic_obstruction", emergencyLevel: "medium", description: "A broken-down trailer is blocking two lanes at Berger roundabout heading to Wuse.", location: "Berger roundabout, towards Wuse", state: "FCT", lga: "AMAC", locationSource: "manual" },
    to: "submitted",
  },
  {
    key: "frsc-speeding-lagos-ibadan", agency: "frsc",
    body: { incidentType: "dangerous_driving", emergencyLevel: "high", description: "A white commercial bus is overtaking on the shoulder at very high speed near the Mowe end of the Lagos–Ibadan Expressway.", location: "Lagos–Ibadan Expressway, Mowe", latitude: 6.8087, longitude: 3.4361, state: "Ogun", lga: "Obafemi Owode", locationSource: "gps", vehicleRegistration: "KJA-582-XB" },
    to: "assigned", assignTo: "Chukwudi Eze (FO-022)",
  },
  {
    key: "frsc-breakdown-kano", agency: "frsc",
    body: { incidentType: "vehicle_breakdown", emergencyLevel: "low", description: "A car with a flat tyre is parked without warning triangles on Zaria Road near Kano Club.", location: "Zaria Road, near Kano Club", state: "Kano", lga: "Nassarawa", locationSource: "manual" },
    to: "resolved", notes: ["Driver helped to change the tyre; road clear."],
  },
  {
    key: "frsc-unsafe-bus", agency: "frsc",
    body: { incidentType: "commercial_vehicle_safety_issue", emergencyLevel: "medium", description: "An interstate bus at Jabi motor park has worn tyres and no working brake lights, and is loading passengers for Lokoja.", location: "Jabi motor park", latitude: 9.0662, longitude: 7.4243, state: "FCT", lga: "AMAC", locationSource: "gps" },
    to: "closed", notes: ["Bus inspected and stopped from travelling until repaired."],
  },
  {
    key: "frsc-duplicate-complaint", agency: "frsc",
    body: { incidentType: "roadworthiness_complaint", emergencyLevel: "low", description: "The same bus at Jabi motor park with worn tyres, reported again by another passenger.", location: "Jabi motor park", state: "FCT", lga: "AMAC", locationSource: "manual" },
    to: "rejected", notes: ["Already handled under the earlier report about this bus."],
  },
  {
    key: "frsc-crash-third-mainland", agency: "frsc",
    body: { incidentType: "road_crash", emergencyLevel: "high", description: "A motorcycle and a car crashed on Third Mainland Bridge, inward Lagos Island. The rider is conscious but injured.", location: "Third Mainland Bridge, inward Lagos Island", latitude: 6.5003, longitude: 3.4005, state: "Lagos", lga: "Lagos Mainland", locationSource: "gps", contactName: "Tunde Bakare", contactPhone: "+2348030000108" },
    to: "submitted",
  },
  // A stolen car first reported to FRSC, then passed to the police.
  {
    key: "frsc-to-police-theft", agency: "frsc", passTo: "police", photos: ["vehicle-theft.jpg"],
    body: { incidentType: "vehicle_theft", emergencyLevel: "high", description: "My grey Honda Accord was taken from outside a shop on Aminu Kano Crescent while I was inside, about 20 minutes ago.", location: "Aminu Kano Crescent, Wuse 2", latitude: 9.0789, longitude: 7.4702, state: "FCT", lga: "AMAC", locationSource: "gps", vehicleRegistration: "ABJ-341-KT", contactName: "Ibrahim Sani", contactPhone: "+2348030000109" },
    to: "triaged",
  },
  // ── Police ────────────────────────────────────────────────────────────
  {
    key: "police-robbery-festac", agency: "police",
    body: { incidentType: "robbery", emergencyLevel: "critical", description: "Three armed men are robbing passers-by at the 2nd Avenue bus stop in Festac Town.", location: "2nd Avenue bus stop, Festac Town", latitude: 6.4667, longitude: 3.2833, state: "Lagos", lga: "Amuwo Odofin", locationSource: "gps" },
    to: "in_progress", assignTo: "Insp. Chukwuemeka Okonkwo (NPF-001)",
    notes: ["Rapid response team dispatched from Area 'E' Command."],
  },
  {
    key: "police-car-stolen-ikeja", agency: "police",
    body: { incidentType: "vehicle_theft", emergencyLevel: "high", description: "A black Toyota Camry was stolen from the car park of Ikeja City Mall this afternoon.", location: "Ikeja City Mall car park", latitude: 6.6141, longitude: 3.3581, state: "Lagos", lga: "Ikeja", locationSource: "gps", vehicleRegistration: "LND-904-AA", contactName: "Funmilayo Ojo", contactPhone: "+2348030000111" },
    to: "triaged", notes: ["Plate added to the stolen-vehicle register."],
  },
  {
    key: "police-suspicious-maitama", agency: "police",
    body: { incidentType: "suspicious_activity", emergencyLevel: "medium", description: "A car without plates has been parked outside the school gate on Gana Street for two days and men keep checking it at night.", location: "Gana Street, Maitama", state: "FCT", lga: "AMAC", locationSource: "manual" },
    to: "submitted",
  },
  {
    key: "police-assault-surulere", agency: "police",
    body: { incidentType: "assault", emergencyLevel: "high", description: "A shop owner was beaten by two men over a debt at Adeniran Ogunsanya Shopping Mall.", location: "Adeniran Ogunsanya Mall, Surulere", state: "Lagos", lga: "Surulere", locationSource: "manual" },
    to: "assigned", assignTo: "Sgt. Bola Ogunleye (NPF-017)",
  },
  {
    key: "police-phone-theft-wuse", agency: "police",
    body: { incidentType: "theft", emergencyLevel: "low", description: "My phone was snatched at Wuse Market near the fabric section.", location: "Wuse Market, fabric section", state: "FCT", lga: "AMAC", locationSource: "manual" },
    to: "resolved", notes: ["Phone recovered and returned to the owner."],
    // The citizen then asks for their details to be removed (admin › Erase Citizen Data).
    erasureRequest: "My phone is back. Please remove my details from this report.",
  },
  {
    key: "police-sos-gwarinpa", agency: "police",
    body: { incidentType: "emergency_alert", emergencyLevel: "critical", description: "Emergency alert sent from the app. Callback number: +2348030000115", location: "Phone location 9.10850° N, 7.40920° E", latitude: 9.1085, longitude: 7.4092, state: "FCT", lga: "AMAC", locationSource: "gps" },
    to: "submitted",
  },
  {
    key: "police-prank-threat", agency: "police",
    body: { incidentType: "public_threat", emergencyLevel: "medium", description: "Someone posted online that there will be trouble at the stadium tonight.", location: "Moshood Abiola Stadium, Abuja", state: "FCT", lga: "AMAC", locationSource: "manual" },
    to: "rejected", notes: ["Checked with the stadium; no event tonight and no threat found."],
  },
  // ── Admin oversight desk ──────────────────────────────────────────────
  {
    key: "admin-officer-conduct", agency: "police",
    body: { incidentType: "officer_conduct", emergencyLevel: "low", description: "An officer at the Nyanya checkpoint asked bus drivers for money before letting them pass, at about 7 am.", location: "Nyanya checkpoint", state: "FCT", lga: "AMAC", locationSource: "manual" },
    to: "submitted",
  },
];

// Stolen-vehicle register entries (recorded by the police, so confirmed).
const VEHICLES = [
  { id: "theft-demo-seed-0001", plate: "LND-904-AA", make: "Toyota", model: "Camry", color: "Black", year: "2018", location: "Ikeja City Mall car park", description: "Taken from the mall car park in the afternoon." },
  { id: "theft-demo-seed-0002", plate: "ABJ-341-KT", make: "Honda", model: "Accord", color: "Grey", year: "2015", location: "Aminu Kano Crescent, Wuse 2", description: "Taken outside a shop while the owner was inside." },
  { id: "theft-demo-seed-0003", plate: "KAN-218-DD", make: "Toyota", model: "Hilux", color: "White", year: "2020", location: "Kano, Zoo Road", description: "Pickup taken overnight from a compound." },
  { id: "theft-demo-seed-0004", plate: "ENU-775-HJ", make: "Lexus", model: "RX 350", color: "Blue", year: "2016", location: "Enugu, Ogui Road", description: "Recovered at a Nsukka checkpoint.", status: "recovered" },
];

async function call(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: {
      ...(body !== undefined && !(body instanceof Uint8Array) ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  return { status: res.status, data };
}

async function signIn(who) {
  const { status, data } = await call("POST", "/auth/login", { body: who });
  if (status === 200 && (data.mfaRequired || (Array.isArray(data.capabilities) && data.capabilities.length === 0))) {
    throw new Error(`${who.badgeNumber} needs its second factor here; sign in once in the app, or reset it, and run again.`);
  }
  if (status !== 200 || !data.token) {
    throw new Error(`Could not sign in as ${who.badgeNumber} (${status}): ${String(data.error ?? "no session").replace(/\.$/, "")}. Demo accounts must be on.`);
  }
  return data.token;
}

async function currentState(token, reference) {
  const { status, data } = await call("GET", `/reports/${encodeURIComponent(reference)}`, { token });
  if (status !== 200) return null;
  const report = data.report ?? data;
  return { id: report.id, status: report.status, agency: report.assignedAgency ?? report.suggestedAgency };
}

async function addPhotos(report, clientId, files, tokens) {
  const ref = encodeURIComponent(report.reference);
  // Ask with each desk that may hold the report (it may have been passed on);
  // never upload when the photos already there cannot be counted.
  let items = null;
  for (const token of tokens) {
    const existing = await call("GET", `/reports/${ref}/evidence`, { token });
    if (existing.status === 200) {
      items = Array.isArray(existing.data) ? existing.data : existing.data.evidence ?? [];
      break;
    }
  }
  if (items === null) throw new Error(`${report.reference}: its photos could not be listed.`);
  if (items.length >= files.length) return 0;
  let added = 0;
  for (const file of files.slice(items.length)) {
    const bytes = new Uint8Array(await readFile(join(ASSETS, file)));
    const meta = await call("POST", `/reports/${ref}/evidence`, {
      body: { kind: "photo", uri: `demo-assets/${file}`, fileName: file, mimeType: "image/jpeg", sizeBytes: bytes.length, clientId },
    });
    if (meta.status !== 201) throw new Error(`Photo ${file} for ${report.reference}: ${meta.status} ${meta.data.error ?? ""}`);
    const put = await call("PUT", `/reports/${ref}/evidence/${encodeURIComponent(meta.data.id)}/content`, {
      body: bytes,
      headers: { "content-type": "image/jpeg", "x-report-client-id": clientId },
    });
    if (put.status !== 200 && put.status !== 201) throw new Error(`Upload ${file}: ${put.status} ${put.data.error ?? ""}`);
    added += 1;
  }
  return added;
}

async function moveAlong(token, reference, from, item) {
  if (from === item.to || from === "rejected" || from === "closed") return false;
  const steps = item.to === "rejected"
    ? ["rejected"]
    : ORDER.slice(ORDER.indexOf(from) + 1, ORDER.indexOf(item.to) + 1);
  if (steps.length === 0) return false;
  // A note sent with a status change is shown to the citizen, so status
  // changes carry none; who has the report and what staff did are staff notes
  // (POST /timeline), which citizens do not see.
  for (const step of steps) {
    const res = await call("PATCH", `/reports/${encodeURIComponent(reference)}/status`, { token, body: { status: step } });
    if (res.status !== 200) throw new Error(`${reference} → ${step}: ${res.status} ${res.data.error ?? ""}`);
  }
  const notes = [...(item.assignTo && steps.includes("assigned") ? [`Assigned to ${item.assignTo}`] : []), ...(item.notes ?? [])];
  for (const note of notes) {
    const res = await call("POST", `/reports/${encodeURIComponent(reference)}/timeline`, { token, body: { action: note } });
    if (res.status !== 200 && res.status !== 201) throw new Error(`${reference} note: ${res.status} ${res.data.error ?? ""}`);
  }
  return true;
}

async function main() {
  const health = await call("GET", "/healthz");
  if (health.status !== 200) throw new Error(`The API at ${API} is not answering (${health.status}).`);
  const tokens = { frsc: await signIn(STAFF.frsc), police: await signIn(STAFF.police) };

  const rows = [];
  let state = {};
  try { state = JSON.parse(await readFile(STATE_FILE, "utf8")); } catch { /* first run */ }
  const known = (state[API] ??= {});
  const deskTokens = async (item) => item.body.incidentType === "officer_conduct"
    ? [(tokens.admin ??= await signIn(STAFF.admin))]
    : [tokens[item.agency], item.passTo && tokens[item.passTo]].filter(Boolean);

  for (const item of REPORTS) {
    const clientId = `demo-seed-${item.key}`;
    let reference = known[item.key];
    let isNew = false;
    let seen = false;
    if (reference) {
      for (const token of await deskTokens(item)) {
        if (await currentState(token, reference)) { seen = true; break; }
      }
    }
    if (!seen) {
      const sent = await call("POST", "/citizen-reports", { body: { ...item.body, suggestedAgency: item.agency, clientId } });
      if (sent.status !== 201 && sent.status !== 200) throw new Error(`${item.key}: ${sent.status} ${sent.data.error ?? JSON.stringify(sent.data.issues ?? "")}`);
      reference = sent.data.reference;
      isNew = sent.status === 201;
      known[item.key] = reference;
      await mkdir(dirname(STATE_FILE), { recursive: true });
      await writeFile(STATE_FILE, JSON.stringify(state, null, 2));
    }
    const report = { reference };
    if (isNew && item.erasureRequest) {
      const res = await call("POST", "/privacy/citizen-reports/erasure-request", { body: { reference, clientId, reason: item.erasureRequest } });
      if (res.status !== 202) throw new Error(`${reference} erasure request: ${res.status} ${res.data.error ?? ""}`);
    }
    let photos = 0;
    if (item.photos) photos = await addPhotos(report, clientId, item.photos, [tokens[item.agency], item.passTo && tokens[item.passTo]].filter(Boolean));

    // Passed between agencies: FRSC hands it to the police once.
    let desk = item.agency;
    if (item.passTo) {
      const before = await currentState(tokens[item.agency], reference);
      if (before && before.agency === item.agency) {
        tokens.admin ??= await signIn(STAFF.admin);
        const res = await call("POST", `/reports/${encodeURIComponent(reference)}/reassign`, {
          token: tokens.admin,
          body: { targetAgency: item.passTo, reason: "Stolen vehicle: the police keep the register and handle recovery." },
        });
        if (res.status !== 200) throw new Error(`${reference} pass to ${item.passTo}: ${res.status} ${res.data.error ?? ""}`);
      }
      desk = item.passTo;
    }

    // The oversight desk holds conduct complaints; agency staff cannot move them.
    let moved = false;
    if (item.body.incidentType !== "officer_conduct") {
      const state = await currentState(tokens[desk], reference);
      if (!state) throw new Error(`${reference}: staff of ${desk} cannot see it.`);
      moved = await moveAlong(tokens[desk], reference, state.status, item);
    }
    rows.push({ reference, desk: item.body.incidentType === "officer_conduct" ? "admin" : desk, status: item.to, new: isNew, photos, moved });
  }

  // The register as the police see it, so only missing entries are sent.
  const listed = await call("GET", "/stolen-vehicles", { token: tokens.police });
  if (listed.status !== 200) throw new Error(`Stolen-vehicle register could not be read (${listed.status}).`);
  const held = new Map((listed.data.vehicles ?? listed.data).map((v) => [v.id, v]));
  let vehiclesAdded = 0;
  for (const { status, ...vehicle } of VEHICLES) {
    if (!held.has(vehicle.id)) {
      const res = await call("POST", "/stolen-vehicles", { token: tokens.police, body: { ...vehicle, reporterName: "Demo reporter" } });
      if (res.status !== 201) throw new Error(`Stolen vehicle ${vehicle.plate}: ${res.status} ${res.data.error ?? ""}`);
      vehiclesAdded += 1;
    }
    if (status && held.get(vehicle.id)?.status !== status) {
      const patch = await call("PATCH", `/stolen-vehicles/${vehicle.id}`, { token: tokens.police, body: { status } });
      if (patch.status !== 200) throw new Error(`Stolen vehicle ${vehicle.plate} → ${status}: ${patch.status}`);
    }
  }

  console.log(`Demo data on ${API}`);
  for (const r of rows) {
    console.log(`  ${r.reference.padEnd(22)} ${r.desk.padEnd(7)} ${r.status.padEnd(12)}${r.new ? " new" : ""}${r.photos ? ` +${r.photos} photo(s)` : ""}${r.moved ? " moved" : ""}`);
  }
  console.log(`  Stolen vehicles: ${VEHICLES.map((v) => v.plate).join(", ")} (${vehiclesAdded} added)`);
}

main().catch((error) => {
  console.error(`Demo seed failed: ${error.message}`);
  process.exit(1);
});
