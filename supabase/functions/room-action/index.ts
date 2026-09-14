import type { Action, GameState } from "../../../packages/engine/src/index.ts";
import { applyAndCommit } from "../_shared/apply.ts";
import { json, serveAuthed, waitUntil } from "../_shared/http.ts";
import { isClientKey } from "../_shared/idempotency.ts";

serveAuthed(async ({ body, user, svc, req }) => {
  const { roomId, expectedVersion, idempotencyKey } = body as {
    roomId: string;
    expectedVersion: number;
    idempotencyKey: unknown;
  };
  /**
   * 房间层动作与引擎动作走同一个端点。`restartGame` 不在引擎的 `Action` 里——引擎只管
   * 一局之内的规则，「把房间倒回等候室」是房间的事，所以类型上是并集，路由上在
   * `applyAndCommit` 之前岔开。
   */
  const action = body.action as Action | { type: "restartGame"; seat: number };
  // 浅校验，不是主防线：字段的形状与值域由引擎裁决（它才是权威，且单测覆盖得到）。
  // 这里只挡「连 action 都不是个对象」——那会在下面读 `action.type` 时就抛，根本到不了引擎。
  if (!action || typeof action !== "object" || typeof action.type !== "string")
    return json({ reason: "bad_action" }, 400);
  // `bot:` 前缀归服务端（AI 玩家审计 N6，见 `_shared/idempotency.ts`）。放在所有分支之前：
  // restartGame 用不上键，但它的调用方一样带着 UUID，没必要给它开个口子
  if (!isClientKey(idempotencyKey)) return json({ reason: "bad_idempotency_key" }, 400);

  const { data: room } = await svc.from("rooms").select("created_by, status, config").eq("id", roomId).single();
  if (!room) return json({ error: "room_not_found" }, 404);

  // 座位号由服务端认定，不听客户端的——否则谁都能冒充别人出牌
  const { data: seat } = await svc.from("room_seats").select("seat")
    .eq("room_id", roomId).eq("user_id", user.id).maybeSingle();
  if (!seat) return json({ error: "not_a_member" }, 403);
  if (action.type === "startGame" && room.created_by !== user.id)
    return json({ reason: "not_the_host" }, 400);

  /*
    再来一局（原房间重开）。**不是引擎动作**——引擎只管一局之内的规则，「把房间倒回等候室」
    是房间层的事，所以它在引擎之前岔开，走自己的 RPC。

    2026-08-02 拍板：任何在座玩家都能点（上面的 seat 查询已经是那道门），不限房主。
    这里的 status 预检查挡不住 TOCTOU，真正的门闩写在 restart_room 的 where 里。
    幂等预检查对这条路没有意义：`restart_room` 既不记 key 也不写事件，反而**清空** room_events。
  */
  if (action.type === "restartGame") {
    if (room.status !== "finished") return json({ reason: "game_not_finished" }, 400);
    // 全新的 lobby state，形状与 create-room 那份逐字一致（GameState 归引擎，不在 SQL 里拼）
    const fresh: GameState = {
      // version 与 seats 这里写什么都不算数：restart_room 在锁内压缩座位号、从 room_seats 重建 seats，
      // 并写入 CAS 之后的 version（0010 的 `lobby_resync`）。在 Edge 里拼座位是锁外读，会把刚走的人带进下一局
      version: 0,
      phase: "lobby",
      seats: [],
      config: room.config as GameState["config"],
    };
    const { data: restarted, error: restartError } = await svc.rpc("restart_room", {
      p_room: roomId,
      p_expected_version: expectedVersion,
      p_actor: user.id,
      p_state: fresh,
    });
    if (restartError) {
      console.error("restart_room failed", restartError);
      return json({ error: "apply_failed" }, 500);
    }
    // null = CAS 冲突或房间已经不在 finished（零副作用）。多半是别人抢先重开了——
    // 客户端照样进等候室，结果一致
    if (!restarted) return json({ error: "version_conflict" }, 409);
    if (restarted.error) return json({ reason: restarted.error }, 403);
    return json({ version: restarted.version });
  }

  const res = await applyAndCommit(svc, {
    roomId,
    actor: user.id,
    expectedVersion,
    idempotencyKey,
    action: { ...(action as Action), seat: seat.seat },
  });
  if (!res.ok) return json(res.body, res.status);

  /*
    牌桌刚变过，可能轮到 AI 了——这是唯一**及时**的唤醒点
    （客户端看门狗 `game-channel.ts::BOT_WATCHDOG_MS` 是兜底）。
    拿**调用者自己的 JWT** 转发：`bot-turn` 照旧走 serveAuthed + 在座校验，
    不必引 service key、不必引共享密钥、不必引第二套鉴权。
    `config.bots` 由 `add-bot` 写，纯真人局一枪都不放。

    响应不等它（fire-and-forget）：`waitUntil` 保住 isolate 把这一枪发完——`bot-turn` 立刻回 202、
    链在它自己的 isolate 里跑，所以这里只陪到响应头。没有 `EdgeRuntime` 时就是发出去不管，失败由看门狗补。
  */
  if ((room.config as { bots?: boolean } | null)?.bots) {
    const wake = fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/bot-turn`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
        Authorization: req.headers.get("Authorization") ?? "",
      },
      body: JSON.stringify({ roomId }),
    }).catch((e) => console.error("唤醒 bot 失败（客户端看门狗会补）", e));
    waitUntil(wake);
  }
  return json(res.idempotent ? { version: res.version, idempotent: true } : { version: res.version });
});
