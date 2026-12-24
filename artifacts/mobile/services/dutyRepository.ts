import { getMobileApiToken, mobileApiFetch, sessionFetchOptions, sessionHeaders } from "@/services/apiClient";
import { getMobileApiConfig, shouldUseApi } from "@/services/apiConfig";

/**
 * Best-effort sync of patrol duty sessions to the backend duty-session API.
 * The local PatrolContext remains the source of truth for the UI (offline
 * first); these calls mirror duty state server-side when API mode is on.
 */

/**
 * Open a duty session on the server. When the server already holds an open
 * one for this officer (a start whose end never arrived, or a second tap),
 * that one is used. Null when the server could not be reached; "refused"
 * when it will not take it.
 */
export async function startDutyOnApi(route: string): Promise<string | "refused" | null> {
  const { baseUrl } = getMobileApiConfig();
  if (!shouldUseApi() || !baseUrl) return null;
  const token = await getMobileApiToken();
  if (!token) return null;
  try {
    const response = await fetch(`${baseUrl}/duty-sessions/start`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", ...sessionHeaders(token) },
      ...sessionFetchOptions(),
      body: JSON.stringify({ location: { route } }),
    });
    const data = (await response.json().catch(() => null)) as { dutySession?: { id?: string }; dutySessionId?: string } | null;
    if (response.ok && data?.dutySession?.id) return data.dutySession.id;
    if (response.status === 409 && data?.dutySessionId) return data.dutySessionId;
    console.warn(`[dutyRepository] startDuty was not accepted (${response.status})`);
    return isFinalRefusal(response.status) ? "refused" : null;
  } catch (error) {
    console.warn("[dutyRepository] startDuty could not reach the server:", error);
    return null;
  }
}

/** An answer the server will give again, whatever the connection. */
function isFinalRefusal(status: number): boolean {
  return status >= 400 && status < 500 && ![401, 408, 429].includes(status);
}

/** "sent" once the server has the end of duty and the log; null to try again later. */
export async function endDutyOnApi(
  serverSessionId: string,
  patrolLog: Array<Record<string, unknown>>,
): Promise<"sent" | "refused" | null> {
  const api = await mobileApiFetch({
    method: "PATCH",
    path: `/duty-sessions/${encodeURIComponent(serverSessionId)}/end`,
    requireAuth: true,
    body: { patrolLog },
  });
  if (api.ok) return "sent";
  if (shouldUseApi()) console.warn(`[dutyRepository] endDuty sync failed: ${api.error}`);
  return isFinalRefusal(api.status ?? 0) ? "refused" : null;
}
