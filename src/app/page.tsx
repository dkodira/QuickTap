"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  canFinalizeRound,
  normalizeRoomCode,
  reactionFromTap,
  shouldApplyRoomSnapshot,
  shouldCatchUpAfterSubscribe,
  shouldRetryFinalization,
  signalPerformanceTime,
  squareTargetPosition,
} from "@/lib/game";
import { getSupabaseClient } from "@/lib/supabase/client";
import type { QuickTapPlayer, QuickTapRoom } from "@/lib/types";

type Connection = { supabase: SupabaseClient; userId: string };
type ConnectionState = "connecting" | "ready" | "missing" | "error";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

function Logo() {
  return (
    <a href="/" className="brand-mark flex items-center gap-2.5" aria-label="QuickSquareTap home">
      <span className="brand-icon" aria-hidden="true">Q</span>
      <span>QuickSquareTap<span className="brand-period">.</span></span>
    </a>
  );
}

function ConnectionBadge({ state }: { state: ConnectionState }) {
  const labels: Record<ConnectionState, string> = {
    connecting: "Connecting",
    ready: "Realtime ready",
    missing: "Setup needed",
    error: "Connection issue",
  };
  return (
    <span className={`connection-badge connection-${state}`}>
      <span className="connection-dot" aria-hidden="true" />
      {labels[state]}
    </span>
  );
}

function ErrorNotice({ message }: { message: string }) {
  return (
    <div role="alert" className="error-notice">
      <span aria-hidden="true">!</span>
      <p>{message}</p>
    </div>
  );
}

function PlayerAvatar({ nickname, index }: { nickname: string; index: number }) {
  const colors = ["avatar-lime", "avatar-violet", "avatar-blue", "avatar-orange"];
  return (
    <span className={`player-avatar ${colors[index % colors.length]}`} aria-hidden="true">
      {nickname.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}

function timeLabel(player: QuickTapPlayer): string {
  if (player.false_start) return "FALSE START";
  if (player.reaction_ms !== null) return `${player.reaction_ms} ms`;
  if (player.attempted) return "LOCKED IN";
  return "—";
}

export default function Home() {
  const [connectionState, setConnectionState] = useState<ConnectionState>("connecting");
  const [connection, setConnection] = useState<Connection | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [nickname, setNickname] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [roomId, setRoomId] = useState<string | null>(null);
  const [room, setRoom] = useState<QuickTapRoom | null>(null);
  const [players, setPlayers] = useState<QuickTapPlayer[]>([]);
  const [busy, setBusy] = useState<"create" | "join" | "start" | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [signalReached, setSignalReached] = useState(false);
  const [deadlineReached, setDeadlineReached] = useState(false);
  const [attemptPending, setAttemptPending] = useState(false);
  const [localReaction, setLocalReaction] = useState<number | null>(null);
  const [localFalseStart, setLocalFalseStart] = useState(false);

  const connectionPromise = useRef<Promise<Connection | null> | null>(null);
  const signalPerformanceAt = useRef<number | null>(null);
  const endPerformanceAt = useRef<number | null>(null);
  const refreshSequence = useRef(0);
  const activeRoomId = useRef<string | null>(null);
  const attemptSent = useRef(false);
  const activeRoundKey = useRef("");

  const ensureConnection = useCallback((): Promise<Connection | null> => {
    if (!connectionPromise.current) {
      setConnectionState("connecting");
      connectionPromise.current = (async () => {
        const supabase = getSupabaseClient();
        if (!supabase) {
          setConnectionState("missing");
          return null;
        }

        const current = await supabase.auth.getSession();
        if (current.error) throw current.error;

        let session = current.data.session;
        if (!session) {
          const anonymous = await supabase.auth.signInAnonymously();
          if (anonymous.error) {
            throw new Error(`Anonymous sign-in failed. Enable Anonymous Sign-Ins in Supabase Auth. ${anonymous.error.message}`);
          }
          session = anonymous.data.session;
        }
        if (!session) throw new Error("Supabase did not return an anonymous session.");

        const ready = { supabase, userId: session.user.id };
        setConnectionState("ready");
        setConnection(ready);
        setUserId(ready.userId);
        return ready;
      })().catch((caught: unknown) => {
        connectionPromise.current = null;
        setConnectionState("error");
        setError(errorMessage(caught));
        return null;
      });
    }
    return connectionPromise.current;
  }, []);

  useEffect(() => {
    let active = true;
    void ensureConnection().then((ready) => {
      if (active && ready) {
        setConnection(ready);
        setUserId(ready.userId);
      }
    });
    return () => {
      active = false;
    };
  }, [ensureConnection]);

  useEffect(() => {
    const codeFromLink = new URLSearchParams(window.location.search).get("room");
    if (codeFromLink) setJoinCode(codeFromLink);
  }, []);

  useEffect(() => {
    activeRoomId.current = roomId;
    refreshSequence.current += 1;
  }, [roomId]);

  const refreshRoom = useCallback(async (ready: Connection, id: string): Promise<QuickTapRoom | null> => {
    const requestId = ++refreshSequence.current;
    let snapshot: { room: QuickTapRoom; players: QuickTapPlayer[] } | null = null;

    // Room and player reads are separate requests. Recheck the round fields so a
    // replay that lands between the two reads cannot combine old and new state.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const [roomResult, playerResult] = await Promise.all([
        ready.supabase.from("quicktap_rooms").select("*").eq("id", id).single(),
        ready.supabase.from("quicktap_players").select("*").eq("room_id", id).order("joined_at"),
      ]);
      if (roomResult.error) throw roomResult.error;
      if (playerResult.error) throw playerResult.error;

      const verifyResult = await ready.supabase.from("quicktap_rooms").select("*").eq("id", id).single();
      if (verifyResult.error) throw verifyResult.error;
      const roomBefore = roomResult.data as QuickTapRoom;
      const roomAfter = verifyResult.data as QuickTapRoom;
      const sameRound = roomBefore.round_number === roomAfter.round_number
        && roomBefore.phase === roomAfter.phase
        && roomBefore.signal_at === roomAfter.signal_at
        && roomBefore.round_ends_at === roomAfter.round_ends_at;

      if (sameRound) {
        snapshot = { room: roomAfter, players: (playerResult.data ?? []) as QuickTapPlayer[] };
        break;
      }
    }

    if (!snapshot || !shouldApplyRoomSnapshot(requestId, refreshSequence.current, activeRoomId.current, id)) {
      return null;
    }

    setRoom(snapshot.room);
    setPlayers(snapshot.players);
    return snapshot.room;
  }, []);

  useEffect(() => {
    if (!connection || !roomId) return;
    let active = true;
    void refreshRoom(connection, roomId).catch((caught: unknown) => {
      if (active) setError(errorMessage(caught));
    });

    const refresh = () => {
      void refreshRoom(connection, roomId).catch((caught: unknown) => {
        if (active) setError(errorMessage(caught));
      });
    };
    const channel = connection.supabase
      .channel(`quicktap:${roomId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "quicktap_rooms", filter: `id=eq.${roomId}` }, refresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "quicktap_players", filter: `room_id=eq.${roomId}` }, refresh)
      .subscribe((status) => {
        if (shouldCatchUpAfterSubscribe(status)) refresh();
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          setError("Realtime disconnected. Check your connection or refresh the room.");
        }
      });

    return () => {
      active = false;
      refreshSequence.current += 1;
      void connection.supabase.removeChannel(channel);
    };
  }, [connection, refreshRoom, roomId]);

  useEffect(() => {
    if (!room) return;
    const roundKey = `${room.id}:${room.round_number}`;
    if (activeRoundKey.current !== roundKey) {
      activeRoundKey.current = roundKey;
      attemptSent.current = false;
      setAttemptPending(false);
      setLocalReaction(null);
      setLocalFalseStart(false);
      setSignalReached(false);
      setDeadlineReached(false);
    }
  }, [room]);

  useEffect(() => {
    setSignalReached(false);
    setDeadlineReached(false);
    signalPerformanceAt.current = null;
    endPerformanceAt.current = null;

    if (!connection || !room || room.phase !== "waiting" || !room.signal_at || !room.round_ends_at) return;

    const wallNow = Date.now();
    const performanceNow = performance.now();
    const signalAt = signalPerformanceTime(room.signal_at, wallNow, performanceNow);
    const endsAt = signalPerformanceTime(room.round_ends_at, wallNow, performanceNow);
    signalPerformanceAt.current = signalAt;
    endPerformanceAt.current = endsAt;

    const signalTimer = window.setTimeout(() => {
      setSignalReached(true);
    }, Math.max(0, signalAt - performance.now()));

    const deadlineTimer = window.setTimeout(() => {
      setDeadlineReached(true);
    }, Math.max(0, endsAt - performance.now()));

    return () => {
      window.clearTimeout(signalTimer);
      window.clearTimeout(deadlineTimer);
    };
  }, [connection, room?.id, room?.phase, room?.signal_at, room?.round_ends_at]);

  const activePlayer = useMemo(
    () => players.find((player) => player.user_id === userId) ?? null,
    [players, userId],
  );
  const isHost = Boolean(room && userId && room.host_id === userId);
  const attemptedCount = players.filter((player) => player.attempted).length;
  const allPlayersAttempted = players.length > 0 && attemptedCount === players.length;
  const shouldFinalize = canFinalizeRound(signalReached, allPlayersAttempted, deadlineReached);
  const rankedPlayers = useMemo(() => {
    return [...players].sort((a, b) => {
      if (a.reaction_ms !== null && b.reaction_ms !== null) return a.reaction_ms - b.reaction_ms;
      if (a.reaction_ms !== null) return -1;
      if (b.reaction_ms !== null) return 1;
      if (a.false_start !== b.false_start) return a.false_start ? 1 : -1;
      return a.nickname.localeCompare(b.nickname);
    });
  }, [players]);
  const winner = rankedPlayers.find((player) => player.reaction_ms !== null) ?? null;

  useEffect(() => {
    if (!connection || !room || room.phase !== "waiting" || !shouldFinalize) return;
    let active = true;
    let retryTimer: number | undefined;

    const finalizeAndCheck = async () => {
      const { error: rpcError } = await connection.supabase.rpc("finalize_round", { p_room_id: room.id });
      if (!active) return;
      if (rpcError) setError(rpcError.message);

      let snapshot: QuickTapRoom | null = null;
      try {
        snapshot = await refreshRoom(connection, room.id);
      } catch (caught) {
        if (active) setError(errorMessage(caught));
      }
      if (active && (!snapshot || shouldRetryFinalization(snapshot.phase))) {
        retryTimer = window.setTimeout(() => void finalizeAndCheck(), 750);
      }
    };

    void finalizeAndCheck();
    return () => {
      active = false;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    };
  }, [connection, refreshRoom, room?.id, room?.phase, room?.round_number, shouldFinalize]);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = nickname.trim();
    if (!name || name.length > 20) {
      setError("Choose a nickname between 1 and 20 characters.");
      return;
    }
    setBusy("create");
    setError("");
    try {
      const ready = await ensureConnection();
      if (!ready) return;
      const { data, error: rpcError } = await ready.supabase.rpc("create_room", { p_nickname: name });
      if (rpcError) throw rpcError;
      if (typeof data !== "string") throw new Error("The room could not be created.");
      setConnection(ready);
      setUserId(ready.userId);
      setRoomId(data);
      setNickname(name);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  async function handleJoin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = nickname.trim();
    const code = normalizeRoomCode(joinCode);
    if (!name || name.length > 20) {
      setError("Choose a nickname between 1 and 20 characters.");
      return;
    }
    if (!code) {
      setError("Enter a valid six-digit room code.");
      return;
    }
    setBusy("join");
    setError("");
    try {
      const ready = await ensureConnection();
      if (!ready) return;
      const { data, error: rpcError } = await ready.supabase.rpc("join_room", {
        p_code: code,
        p_nickname: name,
      });
      if (rpcError) throw rpcError;
      if (typeof data !== "string") throw new Error("That room could not be joined.");
      setConnection(ready);
      setUserId(ready.userId);
      setRoomId(data);
      setNickname(name);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  async function handleStartRound() {
    if (!connection || !room || !isHost) return;
    setBusy("start");
    setError("");
    try {
      const { error: rpcError } = await connection.supabase.rpc("start_round", { p_room_id: room.id });
      if (rpcError) throw rpcError;
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  function handleTap(forceFalseStart = false) {
    if (!connection || !room || room.phase !== "waiting" || !userId || attemptSent.current) return;
    if (activePlayer?.attempted) return;

    const tappedAt = performance.now();
    const signalAt = signalPerformanceAt.current ?? (room.signal_at
      ? signalPerformanceTime(room.signal_at, Date.now(), tappedAt)
      : null);
    const endsAt = endPerformanceAt.current ?? (room.round_ends_at
      ? signalPerformanceTime(room.round_ends_at, Date.now(), tappedAt)
      : null);
    if (endsAt !== null && tappedAt >= endsAt) {
      void connection.supabase.rpc("finalize_round", { p_room_id: room.id });
      return;
    }

    const falseStart = forceFalseStart || signalAt === null || tappedAt < signalAt;
    const reaction = falseStart ? null : reactionFromTap(signalAt, tappedAt);
    if (!falseStart && reaction === null) return;

    attemptSent.current = true;
    setAttemptPending(true);
    setLocalFalseStart(falseStart);
    setLocalReaction(reaction);
    void (async () => {
      try {
        const { error: rpcError } = await connection.supabase.rpc("submit_attempt", {
          p_room_id: room.id,
          p_round_number: room.round_number,
          p_reaction_ms: reaction,
          p_false_start: falseStart,
        });
        if (rpcError) throw rpcError;
      } catch (caught) {
        setError(errorMessage(caught));
        void refreshRoom(connection, room.id).catch(() => undefined);
      } finally {
        setAttemptPending(false);
      }
    })();
  }

  function handleGameKey(event: KeyboardEvent<HTMLElement>) {
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      handleTap(!signalReached);
    }
  }

  function handleGamePointer(event: PointerEvent<HTMLElement>) {
    if (event.button === 0) handleTap(!signalReached);
  }

  async function copyInvite() {
    if (!room) return;
    const invite = new URL(window.location.href);
    invite.searchParams.set("room", room.code);
    try {
      await navigator.clipboard.writeText(invite.toString());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError(`Copy the room code to invite players: ${room.code}`);
    }
  }

  if (room && room.phase === "waiting" && !deadlineReached) {
    const hasAttempted = Boolean(activePlayer?.attempted || attemptSent.current);
    const falseStart = activePlayer?.false_start || localFalseStart;
    const reaction = activePlayer?.reaction_ms ?? localReaction;
    const green = signalReached;
    const targetPosition = squareTargetPosition(room.id, room.round_number);
    let headline = green ? "TAP NOW!" : "WAIT...";
    let helper = green ? "Tap the green square. Fastest finger wins." : "Hands off. The signal can come any second.";
    if (hasAttempted && falseStart) {
      headline = green ? "FALSE START" : "TOO SOON";
      helper = green ? "Your tap was early. Stay for the results." : "Your attempt is locked for this round.";
    } else if (hasAttempted && reaction !== null) {
      headline = `${reaction} ms`;
      helper = "Locked in. Hold tight for the leaderboard.";
    } else if (attemptPending) {
      helper = "Saving your tap…";
    }

    return (
      <main className={`round-screen ${green ? "round-green" : "round-red"}`}>
        <div
          className="round-stage-content"
          role={!green && !hasAttempted ? "button" : undefined}
          tabIndex={!green && !hasAttempted ? 0 : -1}
          aria-label={!green && !hasAttempted ? "Wait for the green signal" : undefined}
          onPointerDown={!green && !hasAttempted ? handleGamePointer : undefined}
          onKeyDown={!green && !hasAttempted ? handleGameKey : undefined}
        >
          <span className="round-topline">
            <span className="round-logo">QUICKSQUARETAP<span>.</span></span>
            <span>ROUND {String(room.round_number).padStart(2, "0")}</span>
          </span>
          <span className="round-center">
            <span className="round-kicker">{hasAttempted ? "ATTEMPT RECORDED" : "FASTEST FINGER FIRST"}</span>
            <span className="round-headline" aria-live="assertive">{headline}</span>
            <span className="round-instruction">{helper}</span>
            {green && (
              <button
                type="button"
                className="round-square-target"
                aria-label={hasAttempted ? "Attempt already recorded" : "Tap the green square"}
                disabled={hasAttempted}
                style={{ left: `${targetPosition.x}%`, top: `${targetPosition.y}%` }}
                onPointerDown={handleGamePointer}
                onKeyDown={handleGameKey}
              >
                TAP
              </button>
            )}
          </span>
          <span className="round-bottomline">
            <span>{attemptedCount} / {players.length} locked in</span>
            <span>{green ? "TAP THE SQUARE" : "NO EARLY TAPS"}</span>
          </span>
        </div>
      </main>
    );
  }

  if (room && (room.phase === "results" || deadlineReached)) {
    return (
      <main className="app-shell page-wrap">
        <header className="topbar">
          <Logo />
          <ConnectionBadge state={connectionState} />
        </header>
        <section className="results-layout">
          <div className="results-heading">
            <div className="eyebrow">ROUND {String(room.round_number).padStart(2, "0")} COMPLETE</div>
            <h1>Reflexes<br /><span>revealed.</span></h1>
            <p className="body-copy">The clock has stopped. Here’s how the room stacked up.</p>
          </div>
          <div className="leaderboard panel">
            <div className="panel-heading">
              <div>
                <span className="eyebrow">THE RESULTS</span>
                <h2>Leaderboard</h2>
              </div>
              <span className="player-count">{players.length} PLAYERS</span>
            </div>
            {winner && (
              <div className="winner-card">
                <span className="winner-spark" aria-hidden="true">✳</span>
                <div>
                  <span className="winner-label">FASTEST FINGER</span>
                  <strong>{winner.nickname}</strong>
                </div>
                <span className="winner-time">{winner.reaction_ms} ms</span>
              </div>
            )}
            <ol className="leaderboard-list">
              {rankedPlayers.map((player, index) => (
                <li key={player.user_id} className={`leaderboard-row ${player.user_id === winner?.user_id ? "row-winner" : ""}`}>
                  <span className="rank-number">{String(index + 1).padStart(2, "0")}</span>
                  <PlayerAvatar nickname={player.nickname} index={index} />
                  <span className="leader-name">
                    <strong>{player.nickname}</strong>
                    {player.user_id === room.host_id && <span className="host-label">HOST</span>}
                  </span>
                  <span className={`leader-time ${player.false_start ? "time-false" : ""}`}>
                    {timeLabel(player)}
                  </span>
                </li>
              ))}
            </ol>
            {players.length === 0 && <p className="empty-note">Waiting for player results…</p>}
            {isHost ? (
              <button className="button button-primary button-wide" onClick={handleStartRound} disabled={busy !== null || room.phase !== "results"}>
                {room.phase !== "results" ? "Wrapping up…" : busy === "start" ? "Starting…" : "Play another round"}
                <span aria-hidden="true">↗</span>
              </button>
            ) : (
              <p className="host-wait-note">{room.phase !== "results" ? "Waiting for the final results to sync…" : "The host can start another round whenever you’re ready."}</p>
            )}
          </div>
        </section>
        {error && <ErrorNotice message={error} />}
        <footer className="page-footer"><span>ROOM CODE <strong>{room.code}</strong></span><span>REACTION TIME · MILLISECONDS</span></footer>
      </main>
    );
  }

  if (room) {
    return (
      <main className="app-shell page-wrap">
        <header className="topbar">
          <Logo />
          <ConnectionBadge state={connectionState} />
        </header>
        <section className="lobby-heading">
          <div>
            <div className="eyebrow">ROOM {room.code}</div>
            <h1>Room’s <span>ready.</span></h1>
            <p className="body-copy">Get everyone in. The fastest tap takes it.</p>
          </div>
          <button className="button button-quiet" onClick={copyInvite}>
            <span className="copy-icon" aria-hidden="true">▢</span>
            {copied ? "Invite copied" : "Copy invite"}
          </button>
        </section>

        <div className="lobby-grid">
          <section className="room-card panel">
            <div className="room-card-top">
              <span className="eyebrow">YOUR ROOM CODE</span>
              <span className="live-label"><span /> LOBBY OPEN</span>
            </div>
            <div className="room-code" aria-label={`Room code ${room.code}`}>
              {room.code.split("").map((digit, index) => <span key={`${digit}-${index}`}>{digit}</span>)}
            </div>
            <p className="room-card-copy">Send this code to your friends so they can jump in.</p>
            <div className="room-rule"><span>01</span><p>Everyone sees the same signal.</p></div>
            <div className="room-rule"><span>02</span><p>Early taps are out for the round.</p></div>
            <div className="room-rule"><span>03</span><p>One tap. One shot. No take-backs.</p></div>
          </section>

          <section className="roster-card panel">
            <div className="panel-heading">
              <div>
                <span className="eyebrow">THE LINEUP</span>
                <h2>Players <span className="muted-count">({players.length})</span></h2>
              </div>
              <span className="roster-pulse" aria-label="Live player list" />
            </div>
            <ul className="roster-list">
              {players.map((player, index) => (
                <li className="roster-row" key={player.user_id}>
                  <PlayerAvatar nickname={player.nickname} index={index} />
                  <span className="roster-name">{player.nickname}{player.user_id === userId && <span className="you-label">YOU</span>}</span>
                  {player.user_id === room.host_id && <span className="host-label">HOST</span>}
                </li>
              ))}
              {players.length === 0 && <li className="empty-note">Loading players…</li>}
            </ul>
            {isHost ? (
              <button className="button button-primary button-wide" onClick={handleStartRound} disabled={busy !== null || !connection}>
                {busy === "start" ? "Setting the signal…" : "Start the round"}
                <span aria-hidden="true">↗</span>
              </button>
            ) : (
              <div className="host-wait-note">The host will start the round.</div>
            )}
            <p className="roster-footnote">{players.length === 1 ? "You can start solo, or invite a friend." : "All players are synced in real time."}</p>
          </section>
        </div>
        {error && <ErrorNotice message={error} />}
        <footer className="page-footer"><span>SHARE THE CODE. SETTLE THE SCORE.</span><span>ROOM {room.code}</span></footer>
      </main>
    );
  }

  return (
    <main className="app-shell page-wrap home-page">
      <header className="topbar">
        <Logo />
        <ConnectionBadge state={connectionState} />
      </header>

      <section className="hero-section">
        <div className="hero-copy">
          <div className="eyebrow hero-eyebrow"><span className="eyebrow-mark" /> REAL-TIME · MULTIPLAYER · PURE REFLEX</div>
          <h1>Fastest<br /><span>finger first.</span></h1>
          <p className="body-copy">A little patience. A lot of reflex. Get your friends in and see who taps first.</p>
          <div className="hero-facts">
            <div><strong>2–10<span>s</span></strong><span>random wait</span></div>
            <i aria-hidden="true" />
            <div><strong>1</strong><span>shot each</span></div>
            <i aria-hidden="true" />
            <div><strong>5<span>s</span></strong><span>to tap</span></div>
          </div>
        </div>

        <section className="setup-panel panel" aria-label="Create or join a game">
          <div className="setup-panel-title">
            <span className="eyebrow">MAKE YOUR MOVE</span>
            <h2>Get in the game.</h2>
          </div>
          <label className="field-label" htmlFor="nickname">YOUR NICKNAME</label>
          <input
            id="nickname"
            className="text-field"
            value={nickname}
            maxLength={20}
            onChange={(event) => setNickname(event.target.value)}
            placeholder="e.g. quickhands"
            autoComplete="nickname"
          />
          <form onSubmit={handleCreate}>
            <button type="submit" className="button button-primary button-wide create-button" disabled={busy !== null}>
              {busy === "create" ? "Creating room…" : "Create a room"}
              <span aria-hidden="true">↗</span>
            </button>
          </form>
          <div className="or-divider"><span /> OR JOIN A ROOM <span /></div>
          <form className="join-form" onSubmit={handleJoin}>
            <label className="field-label" htmlFor="room-code">SIX-DIGIT ROOM CODE</label>
            <div className="join-row">
              <input
                id="room-code"
                className="text-field room-code-input"
                value={joinCode}
                maxLength={6}
                inputMode="numeric"
                pattern="[0-9]{6}"
                onChange={(event) => setJoinCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="000000"
                autoComplete="one-time-code"
              />
              <button className="button button-secondary" disabled={busy !== null} aria-label="Join room">
                {busy === "join" ? "Joining…" : "Join"}
              </button>
            </div>
          </form>
          {connectionState === "missing" && (
            <div className="setup-hint">
              Add your Supabase URL and public anon key to <code>.env.local</code>, then restart the app.
            </div>
          )}
          {connectionState === "error" && (
            <div className="setup-hint">{error || "Check the Supabase project settings and anonymous sign-in."}</div>
          )}
        </section>
      </section>

      {error && <ErrorNotice message={error} />}
      <footer className="page-footer home-footer"><span>QUICKSQUARETAP — FASTEST FINGER FIRST</span><span>MADE FOR THE MOMENT</span></footer>
    </main>
  );
}
