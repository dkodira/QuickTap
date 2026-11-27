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

export type SquareTargetPosition = { x: number; y: number };

const squareTargetPositions: readonly SquareTargetPosition[] = [
  { x: 22, y: 24 },
  { x: 50, y: 24 },
  { x: 78, y: 24 },
  { x: 22, y: 76 },
  { x: 50, y: 76 },
  { x: 78, y: 76 },
];

function positionHash(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  }
  return hash >>> 0;
}

export function squareTargetPosition(roomId: string, roundNumber: number): SquareTargetPosition {
  const lastRound = Math.max(1, Math.floor(roundNumber));
  const positionCount = squareTargetPositions.length;
  let positionIndex = positionHash(`${roomId}:1`) % positionCount;

  for (let round = 2; round <= lastRound; round += 1) {
    const nextIndex = positionHash(`${roomId}:${round}`) % positionCount;
    positionIndex = nextIndex === positionIndex
      ? (nextIndex + 1 + positionHash(`${roomId}:${round}:avoid`) % (positionCount - 1)) % positionCount
      : nextIndex;
  }

  return squareTargetPositions[positionIndex];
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
