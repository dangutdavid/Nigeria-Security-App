import { describe, expect, it } from "vitest";

import {
  afterUpload,
  CONFLICT_PROBLEM,
  findStale,
  nextEntry,
  parseQueue,
  REFUSED_RETRY_MS,
  serializeQueue,
  shouldTry,
  type QueueEntry,
} from "@/services/agencyRecordQueue";

type Rec = { id: string; title: string };
const remote = (id: string, updatedAt: string) => ({ id, payload: { id, title: "server" }, deleted: false, updatedAt });

describe("upload queue storage", () => {
  it("reads the old format (operation only) and the new one", () => {
    const queue = parseQueue<Rec>(JSON.stringify({ a: "save", b: "delete", c: { op: "save", base: "v1", by: "frsc" } }));
    expect([...queue]).toEqual([
      ["a", { op: "save" }],
      ["b", { op: "delete" }],
      ["c", { op: "save", base: "v1", by: "frsc" }],
    ]);
  });

  it("keeps a refused change and its reason across a restart, without the record itself", () => {
    const queue = new Map<string, QueueEntry<Rec>>([
      ["a", { op: "save", item: { id: "a", title: "t" }, problem: "The server did not accept it: too large", refusedAt: 5 }],
    ]);
    const restored = parseQueue<Rec>(JSON.stringify(serializeQueue(queue)));
    expect(restored.get("a")).toEqual({ op: "save", problem: "The server did not accept it: too large", refusedAt: 5 });
  });

  it("survives damaged storage", () => {
    expect(parseQueue("{not json").size).toBe(0);
    expect(parseQueue(JSON.stringify({ a: 3 })).size).toBe(0);
  });
});

describe("a refused upload", () => {
  it("stays in the queue, marked as not sent, and is tried again only after a while", () => {
    const entry: QueueEntry<Rec> = { op: "save" };
    const refused = afterUpload(entry, { status: "refused", reason: "Set up two-factor authentication to continue." }, 1000);
    expect(refused).toEqual({
      op: "save",
      problem: "The server did not accept it: Set up two-factor authentication to continue.",
      refusedAt: 1000,
    });
    expect(shouldTry(refused!, 1000 + REFUSED_RETRY_MS - 1)).toBe(false);
    expect(shouldTry(refused!, 1000 + REFUSED_RETRY_MS)).toBe(true);
  });

  it("is tried again at once after the officer changes the record", () => {
    const refused: QueueEntry<Rec> = { op: "save", base: "v1", problem: "x", refusedAt: 1000 };
    const next = nextEntry(refused, { op: "save", item: { id: "a", title: "fixed" } }, "v9", "frsc");
    expect(next).toEqual({ op: "save", item: { id: "a", title: "fixed" }, base: "v1", by: "frsc" });
    expect(shouldTry(next, 1001)).toBe(true);
  });

  it("leaves the queue only once the server has it", () => {
    expect(afterUpload({ op: "save" }, { status: "done", updatedAt: "v2" }, 0)).toBeUndefined();
    expect(afterUpload({ op: "save" }, { status: "retry" }, 0)).toEqual({ op: "save" });
  });
});

describe("a change made on an old copy", () => {
  it("is held back when the server's copy changed since, so a colleague's work is not overwritten", () => {
    const queue = new Map<string, QueueEntry<Rec>>([
      ["a", { op: "save", base: "v1" }],
      ["b", { op: "save", base: "v5" }],
      ["new", { op: "save" }],
    ]);
    const stale = findStale(queue, [remote("a", "v2"), remote("b", "v5")]);
    expect([...stale.keys()]).toEqual(["a"]);
    expect(stale.get("a")).toEqual({ op: "save", base: "v1", conflict: true, problem: CONFLICT_PROBLEM });
    expect(shouldTry(stale.get("a")!, Date.now())).toBe(false);
  });

  it("is held back when the server answers that its copy is newer", () => {
    expect(afterUpload({ op: "save", base: "v1" }, { status: "conflict" }, 0)).toEqual({
      op: "save",
      base: "v1",
      conflict: true,
      problem: CONFLICT_PROBLEM,
    });
  });

  it("keeps the version the officer started from through later edits, and the conflict until settled", () => {
    const first = nextEntry<Rec>(undefined, { op: "save" }, "v1", "frsc");
    expect(first.base).toBe("v1");
    const second = nextEntry(first, { op: "save" }, "v2", "frsc");
    expect(second.base).toBe("v1");
    const conflicted = nextEntry({ ...second, conflict: true, problem: CONFLICT_PROBLEM }, { op: "save" }, "v3", "frsc");
    expect(conflicted).toMatchObject({ base: "v1", conflict: true });
  });
});
