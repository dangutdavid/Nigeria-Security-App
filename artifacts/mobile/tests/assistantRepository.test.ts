import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), useApi: vi.fn(() => true) }));

vi.mock("@/services/apiClient", () => ({ mobileApiFetch: mocks.apiFetch }));
vi.mock("@/services/apiConfig", () => ({ shouldUseApi: mocks.useApi }));

import { localAssistantReply, recentTurns, sendAssistantMessage, type AssistantMessage } from "@/services/assistantRepository";

const ask: AssistantMessage[] = [{ role: "user", content: "What documents do I need to renew my licence?" }];

describe("sendAssistantMessage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useApi.mockReturnValue(true);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("returns the server's reply", async () => {
    mocks.apiFetch.mockResolvedValueOnce({ ok: true, status: 200, data: { reply: "Bring your old licence." } });
    expect(await sendAssistantMessage(ask)).toEqual({ reply: "Bring your old licence.", source: "api" });
  });

  it.each([
    ["too long", { ok: false, status: 400, error: "This conversation is too long. Start a new one." }, true],
    ["rate limited", { ok: false, status: 429, error: "Too many" }, false],
    ["offline", { ok: false, error: "Network request failed" }, false],
  ])("says it failed instead of giving a canned answer (%s)", async (_name, answer, startOver) => {
    mocks.apiFetch.mockResolvedValueOnce(answer);
    const result = await sendAssistantMessage(ask);
    expect(result).toMatchObject({ source: "failed", startOver });
    expect(result).not.toHaveProperty("reply");
  });

  it("hands over to the built-in guide, marked as such, when the server has no assistant", async () => {
    mocks.apiFetch.mockResolvedValueOnce({ ok: false, status: 503, error: "Assistant is not configured on the server." });
    const result = await sendAssistantMessage([{ role: "user", content: "how to report car theft" }]);
    expect(result).toMatchObject({ source: "guide" });
    expect(result).toHaveProperty("reply", expect.stringContaining("Report Stolen Vehicle"));
  });

  it("still reports a server error (502) as a failure", async () => {
    mocks.apiFetch.mockResolvedValueOnce({ ok: false, status: 502, error: "upstream" });
    expect(await sendAssistantMessage(ask)).toMatchObject({ source: "failed", startOver: false });
  });

  it("answers locally in the build without a server", async () => {
    mocks.useApi.mockReturnValue(false);
    expect(await sendAssistantMessage(ask)).toMatchObject({ source: "local" });
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });
});

describe("localAssistantReply", () => {
  const reply = (q: string) => localAssistantReply([{ role: "user", content: q }]);
  it.each([
    ["how to report car theft", "Report Stolen Vehicle"],
    ["my keke was stolen", "Report Stolen Vehicle"],
    ["a policeman asked me for a bribe", "Report an Officer"],
    ["where is my report CIR-FRS-2026-ABC", "Track Report"],
    ["there is a big pothole on the road", "Report Incident"],
    ["someone is bleeding, urgent", "112"],
    ["when does my licence expire", "Renewal Reminders"],
  ])("points %j to the right screen", (q, expected) => {
    expect(reply(q)).toContain(expected);
  });
  it("names only the agencies in service", () => {
    expect(reply("which agency handles what")).not.toMatch(/VIO|NSCDC|Civil Defence/);
  });
  it("does not greet a question that merely contains 'hi'", () => {
    expect(reply("which agency")).not.toMatch(/^Hello/);
  });
});

describe("recentTurns", () => {
  const turn = (i: number, size = 10): AssistantMessage => ({
    role: i % 2 === 0 ? "user" : "assistant",
    content: String(i).padEnd(size, "x"),
  });

  it("keeps a short conversation whole", () => {
    const conversation = [turn(0), turn(1), turn(2)];
    expect(recentTurns(conversation)).toEqual(conversation);
  });

  it("sends at most 40 messages, starting with the person's question", () => {
    const conversation = Array.from({ length: 51 }, (_, i) => turn(i));
    const sent = recentTurns(conversation);
    expect(sent.length).toBeLessThanOrEqual(40);
    expect(sent[0].role).toBe("user");
    expect(sent[sent.length - 1]).toEqual(conversation[50]);
  });

  it("stays within 12,000 characters", () => {
    const conversation = Array.from({ length: 9 }, (_, i) => turn(i, 3000));
    const sent = recentTurns(conversation);
    expect(sent.reduce((total, m) => total + m.content.length, 0)).toBeLessThanOrEqual(12000);
    expect(sent[0].role).toBe("user");
    expect(sent[sent.length - 1]).toEqual(conversation[8]);
  });
});
