import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// The storage is chosen when the module loads, so each case loads it afresh
// with its own folder and NODE_ENV.
async function loadWith(dir: string, nodeEnv: string) {
  vi.resetModules();
  vi.stubEnv("EVIDENCE_S3_BUCKET", "");
  vi.stubEnv("EVIDENCE_STORAGE_DIR", dir);
  vi.stubEnv("NODE_ENV", nodeEnv);
  // Production also requires a real signing secret when auth loads.
  vi.stubEnv("AUTH_SECRET", "test-secret-for-the-storage-check-0123456789");
  return import("../src/lib/evidenceStorage");
}

describe("startup check for where photos are saved", () => {
  const made: string[] = [];
  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const dir of made.splice(0)) {
      await chmod(dir, 0o755).catch(() => undefined);
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function lockedFolder() {
    const parent = await mkdtemp(path.join(tmpdir(), "nsa-evidence-"));
    made.push(parent);
    await chmod(parent, 0o500); // readable, not writable
    return path.join(parent, "evidence");
  }

  it("refuses to start in production when the folder cannot be written", async () => {
    const { assertEvidenceStorageWritable } = await loadWith(await lockedFolder(), "production");
    await expect(assertEvidenceStorageWritable()).rejects.toThrow(/not writable.*EVIDENCE_S3_BUCKET/);
  });

  it("only warns outside production", async () => {
    const { assertEvidenceStorageWritable } = await loadWith(await lockedFolder(), "development");
    await expect(assertEvidenceStorageWritable()).resolves.toBeUndefined();
  });

  it("passes when the folder can be written, and leaves nothing behind", async () => {
    const parent = await mkdtemp(path.join(tmpdir(), "nsa-evidence-"));
    made.push(parent);
    const dir = path.join(parent, "evidence");
    const { assertEvidenceStorageWritable } = await loadWith(dir, "production");
    await expect(assertEvidenceStorageWritable()).resolves.toBeUndefined();
    const { readdir } = await import("node:fs/promises");
    expect(await readdir(dir)).toEqual([]);
  });
});
