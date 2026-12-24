import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/apiClient", () => ({
  mobileApiFetch: vi.fn(),
  getMobileApiToken: vi.fn(async () => "staff-token"),
  sessionHeaders: (token: string | null) => (token ? { Authorization: `Bearer ${token}` } : {}),
}));

import { mobileApiFetch } from "@/services/apiClient";
import {
  fetchStolenVehicles,
  mergeRegistry,
  reportStolenVehicle,
  type RegistryVehicle,
} from "@/services/stolenVehicleRepository";

const vehicle = (id: string, extra: Partial<RegistryVehicle> = {}): RegistryVehicle => ({
  id,
  plate: "ABC-123-XY",
  make: "Toyota",
  model: "Corolla",
  color: "Silver",
  year: "2015",
  description: "",
  location: "Wuse",
  status: "active",
  verified: true,
  reportedAt: "2026-12-22T10:00:00.000Z",
  ...extra,
});

describe("mergeRegistry", () => {
  it("takes the server's list and drops reports it no longer lists", () => {
    const local = [vehicle("a", { verified: false }), vehicle("closed-elsewhere")];
    expect(mergeRegistry(local, [vehicle("a"), vehicle("b")])).toEqual([vehicle("a"), vehicle("b")]);
  });

  it("keeps a report filed on this device that the server does not list yet", () => {
    const mine = { ...vehicle("mine", { verified: false }), mine: true, pendingUpload: true };
    expect(mergeRegistry([mine], [vehicle("b")])).toEqual([mine, vehicle("b")]);
  });

  it("keeps the details only the reporting device holds when the server copy arrives", () => {
    const mine = { ...vehicle("mine"), mine: true, reporterName: "Ngozi", contactPhone: "0803", photoUri: "file:///car.jpg" };
    const [merged] = mergeRegistry([mine], [vehicle("mine", { status: "recovered" })]);
    expect(merged).toMatchObject({ status: "recovered", mine: true, reporterName: "Ngozi", contactPhone: "0803", photoUri: "file:///car.jpg" });
  });

  it("keeps demo data only when asked to", () => {
    const seed = vehicle("theft-seed-1");
    expect(mergeRegistry([seed], [])).toEqual([]);
    expect(mergeRegistry([seed], [], (item) => item.id.startsWith("theft-seed-"))).toEqual([seed]);
  });
});

describe("registry calls", () => {
  const api = vi.mocked(mobileApiFetch);
  beforeEach(() => api.mockReset());

  it("asks for the device's own reports by id, and reports an unreachable server as null", async () => {
    api.mockResolvedValueOnce({ ok: true, status: 200, data: { vehicles: [vehicle("a")] } } as never);
    expect(await fetchStolenVehicles(["theft-1", "theft-2"])).toEqual([vehicle("a")]);
    expect(api.mock.calls[0]![0]).toMatchObject({
      method: "GET",
      path: "/stolen-vehicles?ids=theft-1,theft-2",
      headers: { Authorization: "Bearer staff-token" },
    });

    api.mockResolvedValueOnce({ ok: false, error: "offline", shouldFallback: true });
    expect(await fetchStolenVehicles([])).toBeNull();
  });

  it("never hands staff the public list that a dead session gets", async () => {
    api.mockResolvedValueOnce({ ok: true, status: 200, data: { vehicles: [vehicle("a")] } } as never);
    api.mockResolvedValueOnce({ ok: false, status: 401, error: "Session expired", shouldFallback: true });
    expect(await fetchStolenVehicles([], { staff: true })).toBeNull();
    expect(api.mock.calls[1]![0]).toMatchObject({ path: "/auth/me", requireAuth: true });

    api.mockResolvedValueOnce({ ok: true, status: 200, data: { vehicles: [vehicle("a")] } } as never);
    api.mockResolvedValueOnce({ ok: true, status: 200, data: {} } as never);
    expect(await fetchStolenVehicles([], { staff: true })).toEqual([vehicle("a")]);
  });

  it("tells a refusal apart from a failure worth retrying", async () => {
    const { status: _s, verified: _v, reportedAt: _r, ...body } = vehicle("theft-1");
    api.mockResolvedValueOnce({ ok: false, status: 400, error: "Validation failed", shouldFallback: true });
    expect(await reportStolenVehicle(body)).toBe("refused");
    api.mockResolvedValueOnce({ ok: false, status: 429, error: "Too many", shouldFallback: true });
    expect(await reportStolenVehicle(body)).toBeNull();
    api.mockResolvedValueOnce({ ok: false, error: "offline", shouldFallback: true });
    expect(await reportStolenVehicle(body)).toBeNull();
  });
});
