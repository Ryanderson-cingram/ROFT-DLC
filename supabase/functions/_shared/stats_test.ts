import assert from "node:assert/strict";
import { countsForStats } from "./stats.ts";

// 跑：deno test supabase/functions/_shared/stats_test.ts
// 「有 AI 的局整局不结算」（2026-08-22-llm-bot-player.md §11.1）。tallyFinishedGame 开头就是这一问，
// room-action 与 bot-turn 的终局都从那里过。

const human = (id: string) => ({ id, is_bot: false });
const bot = (id: string) => ({ id, is_bot: true });

Deno.test("全真人：结算", () => {
  assert.equal(countsForStats(["a", "b", "c"], [human("c"), human("a"), human("b")]), true);
});

Deno.test("三个真人带一个 AI：整局不结算（真人那几行也不写，防刷榜）", () => {
  assert.equal(countsForStats(["a", "b", "c", "x"], [human("a"), human("b"), human("c"), bot("x")]), false);
});

Deno.test("profiles 查询缺一行：确认不了是真人，不结算", () => {
  assert.equal(countsForStats(["a", "b", "c"], [human("a"), human("b")]), false);
});
