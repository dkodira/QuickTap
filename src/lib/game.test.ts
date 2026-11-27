import { describe, expect, it } from "vitest";
import {
  canFinalizeRound,
  normalizeRoomCode,
  reactionFromTap,
  shouldApplyRoomSnapshot,
  shouldCatchUpAfterSubscribe,
  shouldRetryFinalization,
  signalPerformanceTime,
} from "./game";

describe("room codes", () => {
  it("keeps a six-digit code's leading zeroes", () => {
    expect(normalizeRoomCode(" 004219 ")).toBe("004219");
  });

  it("rejects codes that are not six digits", () => {
    expect(normalizeRoomCode("12345")).toBeNull();
    expect(normalizeRoomCode("12A456")).toBeNull();
  });
});

describe("reaction timing", () => {
  it("maps the shared signal timestamp onto the monotonic clock", () => {
    expect(signalPerformanceTime("1970-01-01T00:00:01.750Z", 1_000, 250)).toBe(1_000);
  });

  it("rejects a tap before the signal and rounds a valid delta to milliseconds", () => {
    expect(reactionFromTap(1_000, 999.5)).toBeNull();
    expect(reactionFromTap(1_000, 1_234.6)).toBe(235);
  });

  it("rejects reaction values outside the five-second round window", () => {
    expect(reactionFromTap(1_000, 6_001)).toBeNull();
  });
});

describe("round completion", () => {
  it("waits for the green signal before finishing all early attempts", () => {
    expect(canFinalizeRound(false, true, false)).toBe(false);
    expect(canFinalizeRound(true, true, false)).toBe(true);
  });

  it("finishes when the five-second result window expires", () => {
    expect(canFinalizeRound(true, false, true)).toBe(true);
  });
});

describe("realtime synchronization", () => {
  it("ignores older or no-longer-active room snapshots", () => {
    expect(shouldApplyRoomSnapshot(4, 5, "room-a", "room-a")).toBe(false);
    expect(shouldApplyRoomSnapshot(5, 5, "room-b", "room-a")).toBe(false);
    expect(shouldApplyRoomSnapshot(5, 5, "room-a", "room-a")).toBe(true);
  });

  it("catches up when the realtime channel subscribes or reconnects", () => {
    expect(shouldCatchUpAfterSubscribe("SUBSCRIBED")).toBe(true);
    expect(shouldCatchUpAfterSubscribe("CHANNEL_ERROR")).toBe(false);
  });

  it("keeps retrying finalization until the server reports results", () => {
    expect(shouldRetryFinalization("waiting")).toBe(true);
    expect(shouldRetryFinalization("results")).toBe(false);
  });
});
