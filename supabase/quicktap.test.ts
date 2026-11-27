import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const schema = readFileSync(new URL("./quicktap.sql", import.meta.url), "utf8");
const submitAttempt = schema.match(/create or replace function public\.submit_attempt\([\s\S]*?\n\$\$;/)?.[0] ?? "";
const startRound = schema.match(/create or replace function public\.start_round\([\s\S]*?\n\$\$;/)?.[0] ?? "";

describe("round start timing", () => {
  it("chooses a shared delay between two and ten seconds", () => {
    expect(startRound).toMatch(/floor\(random\(\)\s*\*\s*9\)::integer/);
    expect(startRound).toMatch(/make_interval\(secs\s*=>\s*2\s*\+/);
  });
});

describe("attempt RPC round guard", () => {
  it("requires the expected round and rejects stale round submissions", () => {
    expect(submitAttempt).toMatch(/p_round_number integer/i);
    expect(submitAttempt).toMatch(/v_room\.round_number\s*<>\s*p_round_number/i);
  });
});
