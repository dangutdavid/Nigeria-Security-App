import { beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { app } from "./helpers";

/**
 * Public road alerts publish only how many crashes and hazards were reported
 * in an area: positions rounded to about a kilometre, never the report itself.
 */
const report = (incidentType: string, latitude: number, longitude: number, description: string) =>
  request(app).post("/api/citizen-reports").send({
    incidentType,
    description,
    location: "House 14, Private Close",
    latitude,
    longitude,
    lga: "Jos South",
    state: "Plateau",
    emergencyLevel: "high",
    suggestedAgency: "frsc",
  });

describe("public road alerts", () => {
  beforeAll(() => {
    process.env.ROAD_ALERTS_CACHE_MS = "1"; // read fresh in every test
  });

  it("groups nearby road reports into one area and leaves other reports out", async () => {
    // An area no other test reports in.
    const refs = [
      (await report("road_crash", 4.33121, 6.12349, "SECRET-TEXT-ONE")).body.reference,
      (await report("road_crash", 4.33402, 6.12011, "SECRET-TEXT-TWO")).body.reference,
      (await report("road_hazard", 4.3299, 6.1218, "pothole")).body.reference,
      (await report("robbery", 4.33121, 6.12349, "not a road report")).body.reference,
    ];
    expect(refs.every(Boolean)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 5));

    const res = await request(app).get("/api/road-alerts");
    expect(res.status).toBe(200);
    expect(res.body.windowDays).toBe(30);
    const here = res.body.alerts.filter((a: { id: string }) => a.id === "4.33,6.12");
    expect(here).toHaveLength(1);
    expect(here[0]).toMatchObject({ latitude: 4.33, longitude: 6.12, area: "Jos South, Plateau", crashes: 2, hazards: 1 });

    // Nothing that identifies a report or a reporter is published.
    const text = JSON.stringify(res.body);
    expect(text).not.toContain("SECRET-TEXT");
    expect(text).not.toContain("Private Close");
    for (const ref of refs) expect(text).not.toContain(ref);
    expect(Object.keys(here[0]).sort()).toEqual(
      ["area", "crashes", "hazards", "id", "lastReportedAt", "latitude", "longitude"].sort(),
    );
  });
});
