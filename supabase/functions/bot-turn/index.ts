import type { GameState } from "../../../packages/engine/src/index.ts";
import { askDeepSeek, botKey, runBotTurn } from "../../../packages/bot/src/index.ts";
import { applyAndCommit } from "../_shared/apply.ts";
import { json, serveAuthed, waitUntil } from "../_shared/http.ts";

/**
 * AI 玩家的唤醒入口。编排全在 `packages/bot` 的 `runBotTurn`（认领、反射、问模型、兜底、被拒换一条），
 * 这里只把库、模型、时钟接进去。
 *
 * 触发方有两类：`room-action` 的尾巴（及时的那一枪）与每个真人客户端的看门狗
 * （`game-channel.ts::BOT_WATCHDOG_MS`）。撞上同一步是常态，收口靠两件事：
 * `claim_bot_step`（同一版只放一条调用去问模型）与 `botKey`（同一步只落一次账，撞上就收手）。
 *
 * **立刻回 202**，链在 `waitUntil` 里跑：唤醒方——尤其是 room-action 自己的 isolate——不陪着等 AI 想完。
 */

/** 本局模型调用上限（`claim_bot_step` 按局计数，`restart_room` 归零）。超过之后只走兜底：牌照打，只是打得笨。 */
// `|| 300`：配成非数字是 NaN（`calls > NaN` 恒假，闸等于没有）、配成空串是 0（全部走兜底），两种都当没配
const MAX_CALLS = Number(Deno.env.get("BOT_MAX_CALLS_PER_ROOM")) || 300;

serveAuthed(async ({ body, user, svc }) => {
  const roomId = String(body.roomId ?? "");
  // 座位在对局中不会变（take_seat / leave_seat 都拒 playing），所以一次调用只读一次；
  // 在座校验也用这一份——这一枪会花钱，不让房间外的人打（看门狗每个真人都在打，省一次查询）
  const { data: seatRows } = await svc.from("room_seats").select("seat, user_id").eq("room_id", roomId);
  const seats = (seatRows ?? []) as { seat: number; user_id: string }[];
  if (!seats.some((s) => s.user_id === user.id)) return json({ error: "not_a_member" }, 403);
  const { data: people } = await svc.from("profiles").select("id, username, is_bot")
    .in("id", seats.map((s) => s.user_id));
  const profile = new Map(((people ?? []) as { id: string; username: string; is_bot: boolean }[]).map((p) => [p.id, p]));
  const userOf = (seat: number) => seats.find((s) => s.seat === seat)?.user_id ?? "";
  const nameOf = (seat: number) => profile.get(userOf(seat))?.username ?? `座位${seat + 1}`;

  const chain = runBotTurn({
    loadState: async () => {
      const { data } = await svc.from("room_state_private").select("state").eq("room_id", roomId).maybeSingle();
      return (data?.state as GameState | undefined) ?? null;
    },
    isBot: (seat) => !!profile.get(userOf(seat))?.is_bot,
    nameOf,
    claim: async (version) => {
      const { data, error } = await svc.rpc("claim_bot_step", { p_room: roomId, p_version: version });
      if (!error) return data as number | null;
      // 认领这一步查不了（多半是 0010 没推）：当作预算耗尽——不问模型、只走兜底，不花钱也不卡桌
      console.error("claim_bot_step failed，这一步只走兜底", error);
      return Number.POSITIVE_INFINITY;
    },
    commit: async ({ seat, version, action }) => {
      const res = await applyAndCommit(svc, {
        roomId,
        actor: userOf(seat),
        expectedVersion: version,
        idempotencyKey: botKey(roomId, version, seat),
        action,
      });
      return res.ok
        ? { ok: true, status: 200, idempotent: res.idempotent }
        : { ok: false, status: res.status, reason: res.body.reason as string | undefined };
    },
    askModel: async (view, options, budgetMs) =>
      (await askDeepSeek(view, options, budgetMs, {
        apiKey: Deno.env.get("DEEPSEEK_API_KEY"),
        // 缺席用 deepseek-flash（`llm.ts`）
        model: Deno.env.get("BOT_MODEL"),
        nameOf,
      })).action,
    nowMs: Date.now,
    maxCallsPerRoom: MAX_CALLS,
  }).catch((e) => console.error("bot-turn 链中途失败（下一次唤醒接着跑）", e));

  if (!waitUntil(chain)) await chain;
  return json({ accepted: true }, 202);
});
