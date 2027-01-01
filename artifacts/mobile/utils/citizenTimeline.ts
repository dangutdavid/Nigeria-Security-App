import type { CitizenIncidentTimelineEntry } from "@/services/citizenIncidentApi";

// The server's status labels, in the words Track Report uses.
const STATUS_WORDS: Record<string, string> = {
  Submitted: "Received",
  Triaged: "Being reviewed",
  Assigned: "Team assigned",
  "In Progress": "In progress",
  Resolved: "Resolved",
  Closed: "Closed",
  Rejected: "Could not be actioned",
};

export interface CitizenHistoryItem {
  id: string;
  label: string;
  timestamp: string;
}

/**
 * What happened to a report, oldest first, in plain words. Only entries of a
 * known kind are shown, so a staff note or an officer's name never appears,
 * even on a phone holding its own copy of the report.
 */
export function citizenHistory(entries: CitizenIncidentTimelineEntry[] | undefined): CitizenHistoryItem[] {
  const items: CitizenHistoryItem[] = [];
  for (const entry of entries ?? []) {
    if (entry.internal) continue;
    const label = entryLabel(entry.action);
    if (label) items.push({ id: entry.id, label, timestamp: entry.timestamp });
  }
  return items.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
}

function entryLabel(action: string): string | null {
  if (action === "Citizen report submitted") return "Report received";
  const status = action.match(/ marked report (Submitted|Triaged|Assigned|In Progress|Resolved|Closed|Rejected)(?::|$)/);
  if (status) return STATUS_WORDS[status[1]];
  const moved = action.match(/ reassigned report from .+ to ([A-Za-z0-9_ -]{1,40})$/);
  if (moved) return `Passed to ${moved[1]}`;
  if (action.startsWith("Personal data removed")) return "Personal details removed";
  return null;
}
