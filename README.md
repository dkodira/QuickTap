# QuickSquareTap — Fastest Finger First

A casual real-time reaction game built with Next.js, TypeScript, Tailwind CSS, and Supabase Realtime.

## Run locally

1. Create a Supabase project and enable **Anonymous Sign-Ins** under Authentication settings.
2. Run [`supabase/quicktap.sql`](supabase/quicktap.sql) in the Supabase SQL Editor. It creates the tables, row-level security policies, game RPCs, and Realtime publication entries. If the project is already set up, rerun the script to update its functions; it does not delete room data.
3. Copy `.env.example` to `.env.local` and set:

   ```env
   NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
   NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-or-publishable-key
   ```

   These are public client values. Never put a Supabase service-role or secret key in a `NEXT_PUBLIC_` variable or browser code.

4. Install and start the app:

   ```bash
   npm install
   npm run dev
   ```

5. Open [http://localhost:3000](http://localhost:3000). To try multiplayer locally, create a room in one tab, open its invite link in another tab or browser, join, then start from the host tab.

## Deploy to Vercel

Import this repository in Vercel. Add `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` in the project's Environment Variables settings for Preview and Production, then deploy. The same Supabase project can serve local and Vercel builds.

## How timing works

The host's `start_round` RPC chooses a 2–10 second delay using the database clock and writes one `signal_at` timestamp shared by the room. Each browser maps that timestamp onto `performance.now()`, displays the green screen at that instant, and measures a tap from the monotonic clock. The green target position is derived from the room ID and round number, so it moves between rounds while staying in the same place for everyone in a given round. The database stores only the first attempt from each player. A valid tap is accepted during the five seconds after the scheduled signal; the round moves to results when everyone has attempted or a client calls `finalize_round` after the shared deadline.

Reaction values come from the browser, so they are not proof against cheating. Network delivery, local clock skew, browser scheduling, display refresh, background tabs, and input hardware can affect results. Players can also modify their browser code or fabricate values. The database enforces room membership, host-only round starts, one submission per player per round, and the result window, but this is a casual demonstration rather than a secure competition.
