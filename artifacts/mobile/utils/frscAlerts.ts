import type { Incident } from "@/context/IncidentContext";

/** One key for a group of cases, the same whatever their order. */
function groupKey(incidents: readonly Pick<Incident, "id">[]): string {
  return incidents.map((i) => i.id).sort().join(",");
}

export interface Alert {
  id: string;
  type: "assignment" | "escalation" | "update" | "sync" | "critical";
  title: string;
  message: string;
  time: string;
  read: boolean;
  incidentId?: string;
}

/**
 * The alerts for the FRSC Alerts tab. An alert about a group of cases is
 * named after the cases in it, so dismissing it hides only that group: when
 * another case joins, it is a new alert.
 */
export function buildAlerts(
  incidents: readonly Incident[],
  role: string,
  userId?: string,
): Alert[] {
  const alerts: Alert[] = [];

  if (role === "supervisor" || role === "commander") {
    const unassigned = incidents.filter((i) => i.status === "submitted");
    if (unassigned.length > 0) {
      alerts.push({
        id: `a-unassigned:${groupKey(unassigned)}`,
        type: "escalation",
        title: `${unassigned.length} unassigned ${unassigned.length === 1 ? "case" : "cases"}`,
        message: "Review and assign pending incident reports to field officers.",
        time: "Now",
        read: false,
        incidentId: "unassigned",
      });
    }
  }

  if (role === "officer" && userId) {
    const assignedToMe = incidents.filter(
      (i) => i.assignedTo === userId && i.status !== "closed",
    );
    if (assignedToMe.length > 0) {
      alerts.push({
        id: `a-assigned-me:${groupKey(assignedToMe)}`,
        type: "assignment",
        title: `${assignedToMe.length} case${assignedToMe.length > 1 ? "s" : ""} assigned to you`,
        message: assignedToMe
          .slice(0, 2)
          .map((i) => i.title)
          .join(" · "),
        time: "Active",
        read: false,
        incidentId: assignedToMe[0].id,
      });
    }
    const myDrafts = incidents.filter((i) => i.reportedBy === userId && i.status === "draft");
    if (myDrafts.length > 0) {
      alerts.push({
        id: `a-drafts:${groupKey(myDrafts)}`,
        type: "update",
        title: `${myDrafts.length} unsent draft${myDrafts.length > 1 ? "s" : ""}`,
        message: "You have saved drafts that haven't been submitted yet.",
        time: "Pending",
        read: true,
        incidentId: myDrafts[0].id,
      });
    }
  }

  const fatal = incidents.filter((i) => i.severity === "fatal" && i.status !== "closed");
  if (fatal.length > 0) {
    fatal.slice(0, 2).forEach((inc) => {
      alerts.push({
        id: `a-fatal-${inc.id}`,
        type: "critical",
        title: "Fatal incident open",
        message: inc.title,
        time: formatTimeAgo(inc.dateTime),
        read: false,
        incidentId: inc.id,
      });
    });
  }

  const recent = incidents.filter(
    (i) =>
      Date.now() - new Date(i.dateTime).getTime() < 3600000 * 6 &&
      i.status === "submitted",
  );
  recent.slice(0, 3).forEach((inc) => {
    alerts.push({
      id: `a-new-${inc.id}`,
      type: "update",
      title: "New incident submitted",
      message: inc.title,
      time: formatTimeAgo(inc.dateTime),
      read: true,
      incidentId: inc.id,
    });
  });

  return alerts;
}

function formatTimeAgo(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

/** How many alerts the tab badge counts: unread and not dismissed. */
export function unreadAlertCount(alerts: readonly Alert[], dismissed: readonly string[], read: readonly string[]): number {
  return alerts.filter((a) => !dismissed.includes(a.id) && !a.read && !read.includes(a.id)).length;
}
