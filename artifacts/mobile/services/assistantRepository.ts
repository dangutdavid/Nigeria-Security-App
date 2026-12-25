import { mobileApiFetch } from "@/services/apiClient";
import { shouldUseApi } from "@/services/apiConfig";

export type AssistantRole = "user" | "assistant";

export interface AssistantMessage {
  role: AssistantRole;
  content: string;
}

export type AssistantResult =
  /**
   * "api" when answered by the backend (Claude/Gemini), "local" in the build
   * without a server, "guide" when the server has no assistant set up and the
   * app's built-in guide answers instead (the screen labels it as such).
   */
  | { reply: string; source: "api" | "local" | "guide" }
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
 * comes back as a failure, never as a canned answer posing as the assistant's;
 * only a server with no assistant set up (503) hands over to the built-in
 * guide, and that answer is marked "guide" so the screen can say so.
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
  if (status === 503) return { reply: localAssistantReply(messages), source: "guide" };
  if (!status) {
    return { source: "failed", reason: "The assistant could not be reached. Check your connection and try again.", startOver: false };
  }
  return { source: "failed", reason: "The assistant is not available right now. Try again later.", startOver: false };
}

const AGENCY_GUIDE =
  "FRSC (Federal Road Safety Corps) handles road crashes, road hazards and traffic. " +
  "The Nigeria Police Force handles crime, theft, robbery and stolen vehicles. " +
  "When you send a report the app routes it to the right agency for you.";

/**
 * Rule-based answers: keyword matching only. Used in the build without a
 * server and when the server has no assistant set up, so citizens still get
 * pointed to the right screen.
 */
export function localAssistantReply(messages: AssistantMessage[]): string {
  const last = [...messages].reverse().find((m) => m.role === "user")?.content.toLowerCase() ?? "";

  if (/emergency|urgent|danger|dying|bleeding|accident now|help me now/.test(last)) {
    return "If someone's life is in danger, call 112 now. For a road crash you can also call FRSC on 122. Open Emergency Help on the home screen for all the numbers and to send your location.";
  }
  if (/stolen|steal|theft|thief|hijack|car.*(taken|missing)|(car|vehicle|motorcycle|keke|bike).*(gone|missing)/.test(last)) {
    return "To report a stolen vehicle, open Report Stolen Vehicle on the home screen. Enter the registration number, make, model and colour, then where and when it was taken. You can add a photo. The Police receive it and you get a reference number to track it. To check whether a vehicle near you is reported stolen, open Stolen Vehicle Alerts.";
  }
  if (/officer|bribe|extort|harass|misconduct|complain/.test(last)) {
    return "To report an officer's conduct, open Report an Officer on the home screen. Describe what happened, when and where, and add the officer's name or badge number if you know it. You can send it without giving your name. You get a reference number to track it.";
  }
  if (/track|status|reference|where is my report|follow up|update on/.test(last)) {
    return "To track a report, open Track Report and enter your reference number (it starts with CIR-, for example CIR-FRS-2026-…). You will see its status and every update from the agency.";
  }
  if (/pothole|hazard|road|crash|traffic|accident/.test(last)) {
    return "To report a road crash or hazard, open Report Incident, describe what happened, add the location (GPS or typed) and how urgent it is, then send. FRSC receives it. Road Alerts on the home screen shows hazards others have reported.";
  }
  if (/renew|licence|license|expire|reminder/.test(last)) {
    return "Open Renewal Reminders on the home screen to add your driver's licence or vehicle papers and get a reminder before they expire.";
  }
  if (/report|submit|file|how do i|how to/.test(last)) {
    return "To report an incident, open Report Incident, describe what happened, add a location (GPS or typed), choose how urgent it is and send. You get a reference number to track it. " + AGENCY_GUIDE;
  }
  if (/agency|who handles|frsc|police|npf|which/.test(last)) {
    return AGENCY_GUIDE;
  }
  if (/^(hello|hi|hey|good (morning|afternoon|evening))\b/.test(last.trim())) {
    return "Hello! I can help you report an incident or a stolen vehicle, track a report by its reference, or explain which agency handles what. What do you need?";
  }
  return "I can help you report an incident or a stolen vehicle, report an officer, track a report by its reference number, or explain which agency handles what. For a life-threatening emergency, call 112. What would you like to do?";
}
