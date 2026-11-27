export function normalizeRoomCode(value: string): string | null {
  const code = value.trim();
  return /^\d{6}$/.test(code) ? code : null;
}

export function signalPerformanceTime(
  signalAt: string,
  wallNow: number,
  performanceNow: number,
): number {
  return performanceNow + Date.parse(signalAt) - wallNow;
}

export function reactionFromTap(
  signalPerformanceAt: number,
  tapPerformanceAt: number,
): number | null {
  const reaction = tapPerformanceAt - signalPerformanceAt;
  return reaction < 0 || reaction > 5000 ? null : Math.round(reaction);
}

export function canFinalizeRound(
  signalReached: boolean,
  allAttempted: boolean,
  timedOut: boolean,
): boolean {
  return timedOut || (signalReached && allAttempted);
}

export function shouldApplyRoomSnapshot(
  requestId: number,
  latestRequestId: number,
  activeRoomId: string | null,
  snapshotRoomId: string,
): boolean {
  return requestId === latestRequestId && activeRoomId === snapshotRoomId;
}

export function shouldCatchUpAfterSubscribe(status: string): boolean {
  return status === "SUBSCRIBED";
}

export function shouldRetryFinalization(phase: string): boolean {
  return phase === "waiting";
}
