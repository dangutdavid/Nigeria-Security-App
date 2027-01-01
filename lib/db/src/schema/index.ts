import {
  primaryKey,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const agencyType = pgEnum("agency_type", [
  "frsc",
  "police",
  "vio",
  "civil_defence",
  "admin",
  "citizen",
  "dss",
  "fire_service",
  "custom",
]);

export const userRole = pgEnum("user_role", [
  "citizen",
  "officer",
  "supervisor",
  "commander",
  "admin",
  "super_admin",
]);

export const caseStatus = pgEnum("case_status", [
  "submitted",
  "triaged",
  "assigned",
  "in_progress",
  "resolved",
  "closed",
  "rejected",
]);

export const referralStatus = pgEnum("referral_status", [
  "pending",
  "acknowledged",
  "actioned",
  "closed",
]);

export const evidenceKind = pgEnum("evidence_kind", [
  "photo",
  "video",
  "audio",
  "document",
  "statement",
  "other",
]);

export const tenants = pgTable(
  "tenants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyType: agencyType("agency_type").notNull(),
    name: text("name").notNull(),
    shortName: text("short_name").notNull(),
    primaryColor: text("primary_color").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    settings: jsonb("settings")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    agencyTypeIdx: index("tenants_agency_type_idx").on(table.agencyType),
    shortNameIdx: uniqueIndex("tenants_short_name_idx").on(table.shortName),
  }),
);

export const agencyUnits = pgTable(
  "agency_units",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    parentUnitId: uuid("parent_unit_id"),
    name: text("name").notNull(),
    level: text("level").notNull(),
    state: text("state"),
    lga: text("lga"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    tenantIdx: index("agency_units_tenant_idx").on(table.tenantId),
  }),
);

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    unitId: uuid("unit_id").references(() => agencyUnits.id),
    name: text("name").notNull(),
    badgeNumber: text("badge_number").notNull(),
    email: text("email").notNull(),
    phone: text("phone"),
    role: userRole("role").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    pinHash: text("pin_hash"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    tenantIdx: index("users_tenant_idx").on(table.tenantId),
    badgeTenantIdx: uniqueIndex("users_badge_tenant_idx").on(
      table.tenantId,
      table.badgeNumber,
    ),
  }),
);

/**
 * Backend auth users — a flat, self-contained mirror of the mobile/backend auth
 * model (agency stored as a plain id so DSS / Fire Service / custom agencies
 * work without a tenant row, exactly like `citizen_reports`). Kept separate from
 * the tenant-scoped `users` table (UUID FKs, NOT NULL email/tenant), which is
 * referenced by cases/evidence/referrals and is left unchanged. PINs are never
 * stored in plaintext — only a salted scrypt hash in `pin_hash`.
 */
export const authUsers = pgTable(
  "auth_users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    badgeNumber: text("badge_number").notNull(),
    displayName: text("display_name").notNull(),
    /** Plain agency id (frsc | police | vio | civil_defence | admin | dss | fire_service | custom…). */
    agency: text("agency").notNull(),
    role: userRole("role").notNull(),
    pinHash: text("pin_hash").notNull(),
    /** Optional contact email used to sanity-check self-service PIN reset requests. */
    email: text("email"),
    /** Work contact and posting, entered by the administrator who creates the account. */
    phone: text("phone"),
    sector: text("sector"),
    station: text("station"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    // Sessions issued before this moment are refused (PIN or two-step reset).
    sessionsValidAfter: timestamp("sessions_valid_after", { withTimezone: true }),
  },
  (table) => ({
    badgeNumberIdx: uniqueIndex("auth_users_badge_number_idx").on(table.badgeNumber),
    agencyIdx: index("auth_users_agency_idx").on(table.agency),
  }),
);

export const citizenProfiles = pgTable("citizen_profiles", {
  id: uuid("id").primaryKey().defaultRandom(),
  fullName: text("full_name").notNull(),
  phone: text("phone").notNull(),
  email: text("email"),
  metadata: jsonb("metadata")
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const caseTypes = pgTable(
  "case_types",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    code: text("code").notNull(),
    name: text("name").notNull(),
    primaryAgencyType: agencyType("primary_agency_type").notNull(),
    workflow: jsonb("workflow")
      .$type<string[]>()
      .notNull()
      .default(["submitted", "triaged", "assigned", "in_progress", "resolved", "closed"]),
    requiredFields: jsonb("required_fields")
      .$type<string[]>()
      .notNull()
      .default([]),
    slaMinutes: integer("sla_minutes").notNull().default(1440),
    documentTemplate: text("document_template"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    tenantCodeIdx: uniqueIndex("case_types_tenant_code_idx").on(
      table.tenantId,
      table.code,
    ),
  }),
);

export const cases = pgTable(
  "cases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reference: text("reference").notNull(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    caseTypeId: uuid("case_type_id").references(() => caseTypes.id),
    reporterId: uuid("reporter_id").references(() => citizenProfiles.id),
    assignedToId: uuid("assigned_to_id").references(() => users.id),
    status: caseStatus("status").notNull().default("submitted"),
    priority: text("priority").notNull().default("medium"),
    title: text("title").notNull(),
    description: text("description").notNull(),
    location: jsonb("location").$type<Record<string, unknown>>().notNull(),
    payload: jsonb("payload")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    offlineClientId: text("offline_client_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (table) => ({
    referenceIdx: uniqueIndex("cases_reference_idx").on(table.reference),
    tenantStatusIdx: index("cases_tenant_status_idx").on(
      table.tenantId,
      table.status,
    ),
    assigneeIdx: index("cases_assignee_idx").on(table.assignedToId),
  }),
);

export const evidence = pgTable(
  "evidence",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => cases.id),
    uploadedById: uuid("uploaded_by_id").references(() => users.id),
    kind: evidenceKind("kind").notNull(),
    uri: text("uri").notNull(),
    checksum: text("checksum").notNull(),
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    caseIdx: index("evidence_case_idx").on(table.caseId),
  }),
);

export const referrals = pgTable(
  "referrals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => cases.id),
    fromTenantId: uuid("from_tenant_id")
      .notNull()
      .references(() => tenants.id),
    toTenantId: uuid("to_tenant_id")
      .notNull()
      .references(() => tenants.id),
    status: referralStatus("status").notNull().default("pending"),
    reason: text("reason").notNull(),
    notes: jsonb("notes")
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default([]),
    dueAt: timestamp("due_at", { withTimezone: true }),
    createdById: uuid("created_by_id").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    toTenantStatusIdx: index("referrals_to_tenant_status_idx").on(
      table.toTenantId,
      table.status,
    ),
    caseIdx: index("referrals_case_idx").on(table.caseId),
  }),
);

export const dutySessions = pgTable(
  "duty_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    officerId: uuid("officer_id")
      .notNull()
      .references(() => users.id),
    status: text("status").notNull().default("on_duty"),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    startLocation: jsonb("start_location").$type<Record<string, unknown>>(),
    endLocation: jsonb("end_location").$type<Record<string, unknown>>(),
    patrolLog: jsonb("patrol_log")
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default([]),
  },
  (table) => ({
    officerIdx: index("duty_sessions_officer_idx").on(table.officerId),
  }),
);

type CitizenReportTimelineEntry = {
  id: string;
  action: string;
  by: string;
  timestamp: string;
};

/**
 * Citizen incident reports. A flat, self-contained mirror of the mobile
 * `CitizenIncidentReceipt` model (agency as a plain id so dynamic agencies like
 * DSS/Fire Service/custom work without a tenant row). Kept separate from the
 * tenant-scoped `cases` table, which uses UUID foreign keys and a different shape.
 */
export const citizenReports = pgTable(
  "citizen_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reference: text("reference").notNull(),
    /** Client-generated idempotency key (offline sync retries dedupe on this). */
    clientId: text("client_id"),
    incidentType: text("incident_type").notNull(),
    description: text("description").notNull(),
    emergencyLevel: text("emergency_level").notNull(),
    /** Agency the report was originally routed to at submission time. */
    suggestedAgency: text("suggested_agency").notNull(),
    /** Current owning agency after admin reassignment (may be a custom agency). */
    assignedAgency: text("assigned_agency"),
    status: caseStatus("status").notNull().default("submitted"),
    location: text("location").notNull(),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    address: text("address"),
    state: text("state"),
    lga: text("lga"),
    locationSource: text("location_source"),
    accuracy: doublePrecision("accuracy"),
    vehicleRegistration: text("vehicle_registration"),
    photoUri: text("photo_uri"),
    timeline: jsonb("timeline")
      .$type<CitizenReportTimelineEntry[]>()
      .notNull()
      .default([]),
    submittedAt: timestamp("submitted_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    referenceIdx: uniqueIndex("citizen_reports_reference_idx").on(table.reference),
    clientIdIdx: uniqueIndex("citizen_reports_client_id_idx").on(table.clientId),
    suggestedAgencyIdx: index("citizen_reports_suggested_agency_idx").on(table.suggestedAgency),
    assignedAgencyIdx: index("citizen_reports_assigned_agency_idx").on(table.assignedAgency),
  }),
);

/**
 * Evidence attached to citizen reports. A flat mirror of the OpenAPI
 * `EvidenceMetadata` shape, keyed by citizen_reports.id. Kept separate from
 * the tenant-scoped `evidence` table (which references `cases`).
 */
export const citizenReportEvidence = pgTable(
  "citizen_report_evidence",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reportId: uuid("report_id")
      .notNull()
      .references(() => citizenReports.id),
    kind: evidenceKind("kind").notNull(),
    /** Client-supplied source uri or the server storage key once uploaded. */
    uri: text("uri").notNull(),
    /** Storage key when the binary lives in server-side evidence storage. */
    storageKey: text("storage_key"),
    fileName: text("file_name"),
    mimeType: text("mime_type"),
    sizeBytes: integer("size_bytes"),
    checksum: text("checksum"),
    uploadedBy: text("uploaded_by"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    capturedAt: timestamp("captured_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    reportIdx: index("citizen_report_evidence_report_idx").on(table.reportId),
  }),
);

/**
 * Agency registry mirroring the mobile `AgencyConfig` model — plain text id
 * (frsc | police | dss | custom-…) so dynamic agencies work without a tenant
 * row, consistent with `auth_users` and `citizen_reports`.
 */
export const agencies = pgTable(
  "agencies",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    shortName: text("short_name").notNull(),
    fullName: text("full_name").notNull(),
    primaryColor: text("primary_color").notNull(),
    secondaryColor: text("secondary_color").notNull(),
    badgePrefix: text("badge_prefix").notNull(),
    description: text("description").notNull(),
    icon: text("icon"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
);

/**
 * Revoked auth-token ids (jti). Rows are only meaningful until `expiresAt`
 * (the token would be rejected as expired anyway after that) and can be
 * cleaned up opportunistically.
 */
export const revokedTokens = pgTable(
  "revoked_tokens",
  {
    jti: text("jti").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
);

/**
 * Flat audit trail matching the OpenAPI `AuditLog` shape (type/title/detail/
 * severity, plain agency ids). Kept separate from the tenant-scoped
 * `audit_logs` table, which is left unchanged.
 */
export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: text("type").notNull(),
    title: text("title").notNull(),
    detail: text("detail").notNull(),
    severity: text("severity").notNull().default("info"),
    actorUserId: text("actor_user_id"),
    actorAgency: text("actor_agency"),
    targetId: text("target_id"),
    reportReference: text("report_reference"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    typeCreatedIdx: index("audit_events_type_created_idx").on(
      table.type,
      table.createdAt,
    ),
    agencyIdx: index("audit_events_agency_idx").on(table.actorAgency),
  }),
);

/** In-app notifications mirroring the mobile `AppNotification` model. */
export const citizenNotifications = pgTable(
  "citizen_notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: text("type").notNull(),
    audience: text("audience").notNull(),
    title: text("title").notNull(),
    message: text("message").notNull(),
    agency: text("agency"),
    userId: text("user_id"),
    role: text("role"),
    reportReference: text("report_reference"),
    incidentId: text("incident_id"),
    route: text("route"),
    priority: text("priority").notNull().default("normal"),
    sourceAgency: text("source_agency"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    audienceAgencyIdx: index("citizen_notifications_audience_agency_idx").on(
      table.audience,
      table.agency,
    ),
    referenceIdx: index("citizen_notifications_reference_idx").on(table.reportReference),
  }),
);

/** Registered Expo push tokens (no real delivery yet). */
export const pushTokens = pgTable(
  "push_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    token: text("token").notNull(),
    platform: text("platform"),
    userId: text("user_id"),
    agency: text("agency"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    tokenIdx: uniqueIndex("push_tokens_token_idx").on(table.token),
  }),
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").references(() => tenants.id),
    actorId: uuid("actor_id").references(() => users.id),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    tenantCreatedIdx: index("audit_logs_tenant_created_idx").on(
      table.tenantId,
      table.createdAt,
    ),
    entityIdx: index("audit_logs_entity_idx").on(
      table.entityType,
      table.entityId,
    ),
  }),
);

/**
 * Second-factor enrolment per user (TOTP authenticator app and/or SMS).
 * Secrets and phone numbers are AES-256-GCM encrypted by the API before they
 * reach this table (artifacts/api-server/src/lib/fieldCrypto.ts); recovery
 * codes are stored only as SHA-256 hashes. user_id is text so it covers every
 * auth repository (DB users have uuid ids, synthesized demo users do not).
 */
export const authMfa = pgTable("auth_mfa", {
  userId: text("user_id").primaryKey(),
  totpSecretEnc: text("totp_secret_enc"),
  totpPendingSecretEnc: text("totp_pending_secret_enc"),
  totpEnabled: boolean("totp_enabled").notNull().default(false),
  totpLastStep: integer("totp_last_step"),
  smsPhoneEnc: text("sms_phone_enc"),
  smsPendingPhoneEnc: text("sms_pending_phone_enc"),
  smsEnabled: boolean("sms_enabled").notNull().default(false),
  recoveryCodeHashes: jsonb("recovery_code_hashes").$type<string[]>().notNull().default([]),
  enrolledAt: timestamp("enrolled_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Records officers file in the app (FRSC incidents, police crime reports, VIO
 * inspections), shared across an agency's devices. The app owns the record
 * shape, so it is stored as a JSON document keyed by the app's own id.
 * A deleted record keeps a row with `deletedAt` set and an empty payload so
 * other devices learn about the deletion.
 */
export const agencyRecords = pgTable(
  "agency_records",
  {
    agency: text("agency").notNull(),
    kind: text("kind").notNull(),
    id: text("id").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    /** A second agency that can read and update the record (the receiver of a referral). */
    sharedWith: text("shared_with"),
    createdBy: text("created_by").notNull(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.agency, table.kind, table.id] }),
  }),
);

/**
 * Stolen-vehicle registry shared by every agency and, once police confirm a
 * report, the public. A citizen's report is unverified until police confirm
 * it, so nobody can publicly flag someone else's plate on their own say-so.
 * The reporter's name and phone are for police and admins only.
 */
export const stolenVehicles = pgTable(
  "stolen_vehicles",
  {
    /** Chosen by the reporting device; unguessable, so it doubles as the reporter's receipt. */
    id: text("id").primaryKey(),
    plate: text("plate").notNull(),
    make: text("make").notNull().default(""),
    model: text("model").notNull().default(""),
    color: text("color").notNull().default(""),
    year: text("year").notNull().default(""),
    description: text("description").notNull().default(""),
    location: text("location").notNull().default(""),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    status: text("status").notNull().default("active"),
    verified: boolean("verified").notNull().default(false),
    reporterName: text("reporter_name"),
    contactPhone: text("contact_phone"),
    citizenReportReference: text("citizen_report_reference"),
    reportedAt: timestamp("reported_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: text("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    plateIdx: index("stolen_vehicles_plate_idx").on(table.plate),
  }),
);

/**
 * E-certificates issued when someone passes a training course. The id is
 * random and unguessable: it is the code printed on the certificate, and the
 * public verification page looks a certificate up by it. A staff certificate
 * names the signed-in user; a citizen's carries the name they typed.
 */
export const trainingCertificates = pgTable(
  "training_certificates",
  {
    id: text("id").primaryKey(),
    courseId: text("course_id").notNull(),
    courseTitle: text("course_title").notNull(),
    holderName: text("holder_name").notNull(),
    userId: text("user_id"),
    role: text("role").notNull(),
    agency: text("agency"),
    score: integer("score").notNull(),
    total: integer("total").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userIdx: index("training_certificates_user_idx").on(table.userId),
    agencyIdx: index("training_certificates_agency_idx").on(table.agency),
  }),
);

/** Administrators switch each course on or off. A course with no row is on. */
export const trainingCourseSettings = pgTable("training_course_settings", {
  courseId: text("course_id").primaryKey(),
  enabled: boolean("enabled").notNull(),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
