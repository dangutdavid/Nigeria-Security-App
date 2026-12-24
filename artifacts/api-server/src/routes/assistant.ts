import { Router, type IRouter } from "express";
import { AssistantChatRequestSchema } from "@workspace/api-zod";
import {
  AssistantUnavailableError,
  assistantConfigured,
  generateAssistantReply,
} from "../lib/assistant";
import { envInt, rateLimit } from "../lib/rateLimit";
import { dailyBudget } from "../lib/dailyBudget";
import { logger } from "../lib/logger";

const router: IRouter = Router();

// The assistant is a PUBLIC (unauthenticated) endpoint that proxies paid
// Anthropic/Gemini calls, so it needs abuse controls even without a login:
//  1. Per-IP rate limit — bounds a single caller (default 15 / 10 min).
//  2. Server-wide daily budget — bounds aggregate spend across all IPs so a
//     distributed abuser can't run the bill up (default 2000 calls / UTC day).
//  3. Per-address daily cap — well below the server-wide budget, so one
//     address that stays inside its short-term limit all day cannot use up
//     the whole country's budget (default 100 / 24 h).
// All are tunable via env for load without a code change.
const assistantRateLimit = rateLimit({
  name: "assistant",
  windowMs: envInt("ASSISTANT_RATE_WINDOW_MS", 10 * 60 * 1000),
  max: envInt("ASSISTANT_RATE_MAX", 15),
  message: "Too many assistant requests. Please slow down and try again shortly.",
});

const assistantDailyPerAddress = rateLimit({
  name: "assistant_daily",
  windowMs: 24 * 60 * 60 * 1000,
  max: envInt("ASSISTANT_DAILY_PER_ADDRESS", 100),
  message: "You have reached today's limit for the assistant. Please try again tomorrow.",
});

const assistantDailyBudget = dailyBudget({
  max: envInt("ASSISTANT_DAILY_BUDGET", 2000),
  name: "assistant",
});

// Citizen chat assistant — backed by Anthropic Claude or Google Gemini
// depending on AI_PROVIDER. Returns 503 when no provider key is configured so
// the mobile app falls back to its local assistant.
// Enough for a real conversation; a caller cannot use the service as a free
// general-purpose model by sending book-length prompts.
const MAX_CONVERSATION_CHARS = 12_000;

router.post("/assistant/chat", assistantRateLimit, assistantDailyPerAddress, async (req, res) => {
  const result = AssistantChatRequestSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: "Validation failed", issues: result.error.flatten() });
    return;
  }
  // A conversation starts with the citizen and ends with their question; one
  // that does not would be refused by the provider after spending the budget.
  const { messages } = result.data;
  if (messages[0]?.role !== "user" || messages[messages.length - 1]?.role !== "user") {
    res.status(400).json({ error: "A conversation must start and end with your message." });
    return;
  }

  if (result.data.messages.reduce((total, message) => total + message.content.length, 0) > MAX_CONVERSATION_CHARS) {
    res.status(400).json({ error: "This conversation is too long. Start a new one." });
    return;
  }

  if (!assistantConfigured()) {
    res.status(503).json({ error: "Assistant is not configured on the server." });
    return;
  }

  // Only a request that will reach the provider spends the day's budget, so
  // malformed traffic cannot switch the assistant off for everyone.
  const withinBudget = await new Promise<boolean>((resolve) => {
    res.once("finish", () => resolve(false));
    assistantDailyBudget(req, res, () => resolve(true));
  });
  if (!withinBudget) return;

  try {
    const { reply, provider, model } = await generateAssistantReply(result.data.messages);
    res.json({ reply, provider, model });
  } catch (error) {
    if (error instanceof AssistantUnavailableError) {
      res.status(503).json({ error: error.message });
      return;
    }
    logger.error({ err: error }, "Assistant chat failed");
    res.status(502).json({ error: "The assistant is temporarily unavailable. Please try again." });
  }
});

export default router;
