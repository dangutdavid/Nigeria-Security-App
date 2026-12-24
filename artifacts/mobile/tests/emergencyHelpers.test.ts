import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  openURL: vi.fn(async (_url: string) => true),
  canOpenURL: vi.fn(async () => false),
  requestPermission: vi.fn(),
  currentPosition: vi.fn(),
  lastKnown: vi.fn(),
}));

vi.mock("react-native", () => ({
  Linking: { openURL: mocks.openURL, canOpenURL: mocks.canOpenURL },
}));
vi.mock("expo-location", () => ({
  Accuracy: { High: 4 },
  requestForegroundPermissionsAsync: mocks.requestPermission,
  getCurrentPositionAsync: mocks.currentPosition,
  getLastKnownPositionAsync: mocks.lastKnown,
}));

import { readAlertPosition } from "@/utils/alertPosition";
import { dial } from "@/utils/dial";

const never = () => new Promise(() => {});
const fix = (latitude: number, longitude: number) => ({ coords: { latitude, longitude, accuracy: 12 } });

describe("dial", () => {
  beforeEach(() => vi.clearAllMocks());

  it("opens the dialler without asking canOpenURL (Android 11 answers false for tel:)", async () => {
    await expect(dial("112")).resolves.toBe(true);
    expect(mocks.openURL).toHaveBeenCalledWith("tel:112");
    expect(mocks.canOpenURL).not.toHaveBeenCalled();
  });

  it("strips spaces and dashes from the number", async () => {
    await dial("0800-2255 372");
    expect(mocks.openURL).toHaveBeenCalledWith("tel:08002255372");
  });

  it("returns false when the phone cannot open the dialler", async () => {
    mocks.openURL.mockRejectedValueOnce(new Error("No activity found"));
    await expect(dial("112")).resolves.toBe(false);
  });
});

describe("readAlertPosition", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.requestPermission.mockResolvedValue({ status: "granted" });
    mocks.lastKnown.mockResolvedValue(null);
  });
  afterEach(() => vi.useRealTimers());

  it("returns the current position", async () => {
    mocks.currentPosition.mockResolvedValue(fix(9.1, 7.4));
    await expect(readAlertPosition()).resolves.toEqual({ latitude: 9.1, longitude: 7.4, accuracy: 12 });
  });

  it("gives up on a fix that never comes and uses the last known position", async () => {
    mocks.currentPosition.mockImplementation(never);
    mocks.lastKnown.mockResolvedValue(fix(6.5, 3.4));
    const result = readAlertPosition(8000);
    await vi.advanceTimersByTimeAsync(8000);
    await expect(result).resolves.toEqual({ latitude: 6.5, longitude: 3.4, accuracy: 12 });
  });

  it("returns null in bounded time when there is no position at all", async () => {
    mocks.currentPosition.mockImplementation(never);
    mocks.lastKnown.mockImplementation(never);
    const result = readAlertPosition(8000);
    await vi.advanceTimersByTimeAsync(9000);
    await expect(result).resolves.toBeNull();
  });

  it("returns null in bounded time when the permission prompt is never answered", async () => {
    mocks.requestPermission.mockImplementation(never);
    const result = readAlertPosition(8000);
    await vi.advanceTimersByTimeAsync(8000);
    await expect(result).resolves.toBeNull();
    expect(mocks.currentPosition).not.toHaveBeenCalled();
  });

  it("returns null when access is refused", async () => {
    mocks.requestPermission.mockResolvedValue({ status: "denied" });
    await expect(readAlertPosition()).resolves.toBeNull();
  });
});
