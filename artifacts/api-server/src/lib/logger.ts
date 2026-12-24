import pino, { type DestinationStream } from "pino";
import { betterStackConfigured, createBetterStackStream } from "./betterStack";

const isProduction = process.env.NODE_ENV === "production";

/**
 * Logs never carry secrets or personal data (GDPR Art. 5(1)(c) minimisation,
 * NDPA s.24, HIPAA minimum-necessary): credentials, one-time codes, tokens,
 * phone numbers and e-mail addresses are censored wherever they appear in a
 * logged object, before any line leaves the process (stdout or Better Stack).
 */
const SENSITIVE_KEYS = [
  "pin", "newPin", "currentPin", "pinHash", "code", "devCode", "otp",
  "token", "challengeToken", "refreshToken", "deviceToken", "secret", "totpSecretEnc", "otpauthUri",
  "phone", "smsPhoneEnc", "email", "password", "authorization", "cookie",
];

const redactPaths = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.headers['x-report-client-id']",
  "req.headers['x-device-token']",
  "res.headers['set-cookie']",
  ...SENSITIVE_KEYS.flatMap((k) => [k, `*.${k}`, `*.*.${k}`]),
];

/**
 * A failed database query carries its SQL and every bound value (report text,
 * plate numbers, PIN hashes) in the error message, and Postgres adds the
 * offending row to `detail`. Keep what explains the failure (code, table,
 * constraint) and drop the values.
 */
export function withoutQueryValues<T>(error: T): T {
  const seen = new Set<unknown>();
  for (let cur: unknown = error; cur && typeof cur === "object" && !seen.has(cur); cur = (cur as { cause?: unknown }).cause) {
    seen.add(cur);
    const e = cur as Record<string, unknown>;
    if ("params" in e || (typeof e.message === "string" && e.message.startsWith("Failed query:"))) {
      e.message = "Database query failed";
      if (typeof e.stack === "string") e.stack = e.stack.replace(/^[\s\S]*?(?=\n\s+at )/, "Error: Database query failed");
      delete e.params;
      delete e.query;
    }
    delete e.detail;
    delete e.where;
  }
  return error;
}

function serializeError(error: unknown) {
  const out = pino.stdSerializers.err(withoutQueryValues(error) as Error);
  // The database's own code and constraint sit on the cause, which the
  // standard serializer flattens into text.
  for (let cur: unknown = error, depth = 0; cur && typeof cur === "object" && depth < 5; cur = (cur as { cause?: unknown }).cause, depth += 1) {
    const { code, constraint } = cur as { code?: unknown; constraint?: unknown };
    if (typeof code === "string") return { ...out, dbCode: code, ...(typeof constraint === "string" ? { constraint } : {}) }; // "code" itself is censored: it is also a one-time code
  }
  return out;
}

export const loggerOptions: pino.LoggerOptions = {
  level: process.env.LOG_LEVEL ?? "info",
  serializers: { err: serializeError },
  redact: { paths: redactPaths, censor: "[REDACTED]" },
  base: {
    service: "nsa-api",
    env: process.env.NODE_ENV ?? "development",
    ...(process.env.SENTRY_RELEASE ? { release: process.env.SENTRY_RELEASE } : {}),
  },
  timestamp: pino.stdTimeFunctions.isoTime,
};

function buildLogger(): pino.Logger {
  if (betterStackConfigured()) {
    // stdout (container logs) + Better Stack, both receiving redacted JSON.
    const streams: pino.StreamEntry[] = [
      { stream: process.stdout as DestinationStream },
      { stream: createBetterStackStream() as unknown as DestinationStream },
    ];
    return pino(loggerOptions, pino.multistream(streams));
  }
  if (!isProduction) {
    return pino({ ...loggerOptions, transport: { target: "pino-pretty", options: { colorize: true } } });
  }
  return pino(loggerOptions);
}

export const logger = buildLogger();
