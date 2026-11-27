# QuickTap Design

## Intent

Build QuickTap, a casual real-time reaction game for friends. A host creates a six-digit room; players join with nicknames, wait through a randomized red screen, tap when the shared green signal appears, and compare reaction times.

## Goals

- Use Next.js, TypeScript, Tailwind CSS, Supabase Realtime, and deploy cleanly to Vercel.
- Support room creation, joining, a live lobby, host-controlled round starts, one attempt per player, a five-second result window, leaderboard, winner highlight, and repeat rounds.
- Keep credentials to the public Supabase URL and anon/publishable key in the browser; protect data with anonymous auth, RPC validation, and RLS.
- Include SQL setup, `.env.example`, local run instructions, Vercel instructions, and timing/anti-cheat limitations.

## Non-goals

- Production-grade anti-cheat, durable historical stats, account management, chat, teams, spectators, or elaborate recovery flows.
- Publishing or deploying the app during implementation; the requested target is Vercel.

## Constraints

- Six-digit numeric room codes.
- Random delay of 2–6 seconds, generated server-side and represented by a shared scheduled timestamp.
- Browser reaction measurement uses `performance.now()` and only one result may be stored for a player per round.
- A round becomes results when all players have attempted after the signal, or after five seconds from the signal.
- Only the host can start or restart a round.

## Approaches

1. **Supabase table state with transactional RPCs (chosen):** room/player rows provide durable state and Supabase Postgres Changes delivers updates. Small `SECURITY DEFINER` RPCs perform create, join, start, reaction submission, and conditional finalization atomically; RLS controls reads and direct writes. This fits the requested RLS and avoids splitting authoritative state across services.
2. **Realtime Broadcast-only state:** simple transient messages, but late joiners/reloads lose state and server-side duplicate protection is awkward. Does not fit the live lobby and one-attempt guarantees as well.
3. **Next.js server API plus service role:** can centralize rules, but adds a privileged backend credential and deployment surface. It is more complexity than this demonstration needs and increases credential risk.

## Architecture

The client signs in anonymously and uses its Supabase authenticated session. A room row stores its code, host id, phase, round number, and scheduled timestamps; player rows store nickname and the player's single reaction or false start. RPCs validate phase, host identity, deadlines, and duplicate submissions. Clients subscribe to room and player changes, render the current phase from database state, and use the shared scheduled signal timestamp as the timer reference. Realtime publication includes both tables, with RLS limiting visible rows to room members.

## Timing and limitations

The server schedules `signal_at` using its clock, while each browser derives a monotonic signal instant from the timestamp and its local wall clock. The measured delta uses `performance.now()`. Clock skew, network delay, browser scheduling, display refresh, background tabs, and user input devices affect fairness. The client reports the measured delta, so a determined player can alter browser code or fabricate a result; this is intentionally a casual demo, not a secure competition.

## Visual direction

Dark charcoal game shell, electric yellow accents, compact lobby and leaderboard panels, and a full-screen red/green play surface with oversized WAIT... / TAP NOW! text. Mobile-first controls remain large and readable. The landing state offers host and join actions; room state prioritizes room code, player list, and host control.

## Builder decisions

- Keep the initial implementation focused in the App Router, with small Supabase and game-timing helpers.
- Use SQL RPCs rather than direct client mutations for state transitions and result submission.
- Treat false starts as a completed attempt. They count toward early completion only after the green timestamp, so the countdown still reaches the scheduled signal.
- Permit a solo host to start; the request specifies no minimum room size.
- Keep only the latest round result in the room player rows; starting a new round clears the previous results.
