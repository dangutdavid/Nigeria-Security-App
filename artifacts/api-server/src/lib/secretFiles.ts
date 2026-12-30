import { readFileSync } from "node:fs";

/**
 * Secrets the server may read from a file instead of the environment: set
 * NAME_FILE to the path of a file holding the value (Docker or Kubernetes
 * secrets, or a file a cloud secret manager mounts), so the value never sits
 * in the process environment, the compose file or the shell history.
 * Only these names are read, so an unrelated variable ending in _FILE is
 * never taken for a secret.
 */
export const SECRET_NAMES = [
  "AUTH_SECRET",
  "AUTH_SECRET_PREVIOUS",
  "DATA_ENCRYPTION_KEY",
  "DATA_ENCRYPTION_KEY_PREVIOUS",
  "DATABASE_URL",
  "REDIS_URL",
  "METRICS_TOKEN",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "TERMII_API_KEY",
  "TWILIO_AUTH_TOKEN",
  "EXPO_ACCESS_TOKEN",
  "SENTRY_DSN",
  "BETTER_STACK_SOURCE_TOKEN",
  "BETTER_STACK_HEARTBEAT_URL",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
] as const;

/**
 * Copy each NAME_FILE's contents into NAME. Throws, so the server does not
 * start half-configured, when both are set, or the file cannot be read or
 * is empty. One trailing newline (as editors and `echo` leave) is dropped.
 * Returns the names it loaded, never the values.
 */
export function loadSecretFiles(
  env: NodeJS.ProcessEnv = process.env,
  read: (path: string) => string = (path) => readFileSync(path, "utf8"),
): string[] {
  const loaded: string[] = [];
  for (const name of SECRET_NAMES) {
    const path = env[`${name}_FILE`];
    if (!path) continue;
    if (env[name]) throw new Error(`Set either ${name} or ${name}_FILE, not both.`);
    let value: string;
    try {
      value = read(path);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "unreadable";
      throw new Error(`${name}_FILE: cannot read ${path} (${code}).`, { cause: err });
    }
    value = value.replace(/\r?\n$/, "");
    if (!value.trim()) throw new Error(`${name}_FILE: ${path} is empty.`);
    env[name] = value;
    loaded.push(name);
  }
  return loaded;
}
