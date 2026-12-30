import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadSecretFiles } from "../src/lib/secretFiles";

const dir = mkdtempSync(join(tmpdir(), "secret-files-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function file(name: string, content: string): string {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

describe("loadSecretFiles", () => {
  it("reads a secret from its _FILE path and drops the trailing newline", () => {
    const env: NodeJS.ProcessEnv = { AUTH_SECRET_FILE: file("auth", "s3cret-value-from-file\n") };
    expect(loadSecretFiles(env)).toEqual(["AUTH_SECRET"]);
    expect(env.AUTH_SECRET).toBe("s3cret-value-from-file");
  });

  it("drops a Windows line ending too", () => {
    const env: NodeJS.ProcessEnv = { DATABASE_URL_FILE: file("db", "postgres://u:p@h/db\r\n") };
    loadSecretFiles(env);
    expect(env.DATABASE_URL).toBe("postgres://u:p@h/db");
  });

  it("leaves the environment alone when no _FILE is set", () => {
    const env: NodeJS.ProcessEnv = { AUTH_SECRET: "from-env" };
    expect(loadSecretFiles(env)).toEqual([]);
    expect(env.AUTH_SECRET).toBe("from-env");
  });

  it("ignores _FILE variables that are not secrets it knows", () => {
    const env: NodeJS.ProcessEnv = { LOG_FILE: "/no/such/file" };
    expect(loadSecretFiles(env)).toEqual([]);
    expect(env.LOG).toBeUndefined();
  });

  it("refuses both a value and a file for the same secret", () => {
    const env: NodeJS.ProcessEnv = { AUTH_SECRET: "a", AUTH_SECRET_FILE: file("both", "b") };
    expect(() => loadSecretFiles(env)).toThrow("Set either AUTH_SECRET or AUTH_SECRET_FILE, not both.");
  });

  it("refuses a missing or empty file without showing any value", () => {
    expect(() => loadSecretFiles({ REDIS_URL_FILE: join(dir, "missing") })).toThrow(/REDIS_URL_FILE: cannot read .*missing \(ENOENT\)/);
    expect(() => loadSecretFiles({ METRICS_TOKEN_FILE: file("empty", "\n") })).toThrow(/METRICS_TOKEN_FILE: .* is empty/);
  });
});
