export type RoomPhase = "lobby" | "waiting" | "results";

export type QuickTapRoom = {
  id: string;
  code: string;
  host_id: string;
  phase: RoomPhase;
  round_number: number;
  signal_at: string | null;
  round_ends_at: string | null;
  created_at: string;
};

export type QuickTapPlayer = {
  room_id: string;
  user_id: string;
  nickname: string;
  attempted: boolean;
  reaction_ms: number | null;
  false_start: boolean;
  joined_at: string;
};
