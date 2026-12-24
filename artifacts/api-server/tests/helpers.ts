import request from "supertest";
import expressApp from "../src/app";
import { onLoopback } from "./loopback";

/** The app under test (see onLoopback for why it is not the bare Express app). */
export const app = onLoopback(expressApp);

export async function loginAs(badgeNumber: string, pin = "1234", agency?: string): Promise<string> {
  const res = await request(app)
    .post("/api/auth/login")
    .send({ badgeNumber, pin, ...(agency ? { agency } : {}) });
  if (res.status !== 200) {
    throw new Error(`Login failed for ${badgeNumber}: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.token as string;
}

export async function submitReport(overrides: Record<string, unknown> = {}) {
  const res = await request(app)
    .post("/api/citizen-reports")
    .send({
      incidentType: "road_crash",
      description: "Test crash report for automated tests",
      location: "Test Junction, Jos",
      emergencyLevel: "low",
      suggestedAgency: "frsc",
      ...overrides,
    });
  // 201 for a new report, 200 when the same clientId was already received.
  if (res.status !== 201 && res.status !== 200) {
    throw new Error(`Report submission failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body as { report: { id: string; reference: string }; reference: string };
}
