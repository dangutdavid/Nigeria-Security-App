import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), useApi: vi.fn(() => true) }));

vi.mock("@/services/apiClient", () => ({ mobileApiFetch: mocks.apiFetch }));
vi.mock("@/services/apiConfig", () => ({ shouldUseApi: mocks.useApi }));

import { recentTurns, sendAssistantMessage, type AssistantMessage } from "@/services/assistantRepository";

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
    ["not configured", { ok: false, status: 503, error: "Assistant is not configured on the server." }, false],
  ])("says it failed instead of giving a canned answer (%s)", async (_name, answer, startOver) => {
    mocks.apiFetch.mockResolvedValueOnce(answer);
    const result = await sendAssistantMessage(ask);
    expect(result).toMatchObject({ source: "failed", startOver });
    expect(result).not.toHaveProperty("reply");
  });

  it("answers locally in the build without a server", async () => {
    mocks.useApi.mockReturnValue(false);
    expect(await sendAssistantMessage(ask)).toMatchObject({ source: "local" });
    expect(mocks.apiFetch).not.toHaveBeenCalled();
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
