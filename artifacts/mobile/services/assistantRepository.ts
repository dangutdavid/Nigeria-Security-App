import { mobileApiFetch } from "@/services/apiClient";
import { shouldUseApi } from "@/services/apiConfig";

export type AssistantRole = "user" | "assistant";

export interface AssistantMessage {
  role: AssistantRole;
  content: string;
}

export type AssistantResult =
  /** "api" when answered by the backend (Claude/Gemini), "local" in the build without a server. */
  | { reply: string; source: "api" | "local" }
  /** The server did not answer. reason is in words for the person; startOver when only a new conversation helps. */
  | { source: "failed"; reason: string; startOver: boolean };

interface AssistantChatResponse {
  reply?: string;
  provider?: string;
  model?: string;
}

// The server's limits for one request (see the assistant route).
const MAX_MESSAGES = 40;
const MAX_MESSAGE_CHARS = 4000;
const MAX_CONVERSATION_CHARS = 12000;

/**
 * The most recent turns that fit the server's limits, starting with a
 * question from the person, so a long conversation keeps working.
 */
export function recentTurns(messages: AssistantMessage[]): AssistantMessage[] {
  const kept: AssistantMessage[] = [];
  let total = 0;
  for (let i = messages.length - 1; i >= 0 && kept.length < MAX_MESSAGES; i -= 1) {
    const content = messages[i].content.slice(0, MAX_MESSAGE_CHARS);
    if (total + content.length > MAX_CONVERSATION_CHARS) break;
    total += content.length;
    kept.unshift({ role: messages[i].role, content });
  }
  while (kept.length > 0 && kept[0].role !== "user") kept.shift();
  return kept;
}

/**
 * Send the conversation to the backend assistant (Anthropic Claude or Google
 * Gemini, depending on the server's AI_PROVIDER). The build without a server
 * answers with a local rule-based responder. With a server, a failed request
 * comes back as a failure, never as a canned answer posing as the assistant's.
 */
export async function sendAssistantMessage(
  messages: AssistantMessage[],
): Promise<AssistantResult> {
  if (!shouldUseApi()) return { reply: localAssistantReply(messages), source: "local" };

  const api = await mobileApiFetch<AssistantChatResponse, { messages: AssistantMessage[] }>({
    method: "POST",
    path: "/assistant/chat",
    body: { messages: recentTurns(messages) },
  });

  if (api.ok && api.data.reply) {
    return { reply: api.data.reply, source: "api" };
  }
  if (api.ok) return { source: "failed", reason: "The assistant gave no answer. Try again.", startOver: false };

  console.warn(`[assistantRepository] chat failed: ${api.error}`);
  const status = api.status ?? 0;
  if (status === 400) {
    return { source: "failed", reason: "This conversation is too long for the assistant. Start a new one.", startOver: true };
  }
  if (status === 429) {
    return { source: "failed", reason: "Too many messages for now. Wait a few minutes and try again.", startOver: false };
  }
  if (!status) {
    return { source: "failed", reason: "The assistant could not be reached. Check your connection and try again.", startOver: false };
  }
  return { source: "failed", reason: "The assistant is not available right now. Try again later.", startOver: false };
}

const AGENCY_GUIDE =
  "FRSC handles road crashes and traffic; the Police handle crime, theft and robbery; " +
  "VIO handles vehicle roadworthiness and documents; NSCDC (Civil Defence) handles fire, " +
  "disasters and civil emergencies. When you submit a report the app routes it for you.";

/**
 * Offline rule-based fallback. Keyword matching only — keeps the demo useful
 * without a backend or network.
 */
function localAssistantReply(messages: AssistantMessage[]): string {
  const last = [...messages].reverse().find((m) => m.role === "user")?.content.toLowerCase() ?? "";

  if (/emergency|urgent|danger|dying|accident now|help me now/.test(last)) {
    return "If this is a life-threatening emergency, call 112 right now. You can also submit a report in the app and mark it high priority so the right agency is alerted.";
  }
  if (/track|status|reference|where is my report/.test(last)) {
    return "To track a report, open Track Report and enter your reference number (it looks like CIR-XXXX). You'll see the current status and timeline.";
  }
  if (/report|submit|file|how do i/.test(last)) {
    return "To report an incident, open Report an Incident, describe what happened, add a location (GPS or typed), choose the emergency level, and submit. You'll get a reference number to track it. " + AGENCY_GUIDE;
  }
  if (/agency|who handles|frsc|police|vio|nscdc|civil defence|which/.test(last)) {
    return AGENCY_GUIDE;
  }
  if (/hello|hi|hey|good morning|good afternoon/.test(last)) {
    return "Hello! I can help you report an incident, track a report by reference, or understand which agency handles what. What do you need?";
  }
  return "I can help you report an incident, track a report by its reference number, or explain which agency handles what. For a life-threatening emergency, call 112. What would you like to do?";
}
