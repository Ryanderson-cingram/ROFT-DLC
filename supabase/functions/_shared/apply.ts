import { applyAction, type Action, type GameState } from "../../../packages/engine/src/index.ts";
import type { SupabaseClient } from "./db.ts";
import { tallyFinishedGame } from "./stats.ts";

/**
 * 一次引擎动作的完整写路径：幂等预检查 → 读 state → 跑引擎 → 终局统计 → 一个事务落库。
 *
 * 抽成共用的，是因为 `bot-turn` 也要走它。**AI 玩家与人类玩家必须是同一条代码路径**——
 * 这样 bot 在物理上就做不出人类做不到的事，也绕不开引擎、绕不开 CAS、绕不开统计结算。
 * 「AI 会不会作弊」这个类别就此整个删掉，不靠自觉、不靠额外的校验。
 *
 * `seat` 由**调用方**按服务端认定填进 `action`（人类查 room_seats，bot 是它自己那一格），
 * 这里不再认一次——它只管「拿着一个已经定好座位的动作把账落了」。
 */
export type CommitResult =
  | { ok: true; version: number; idempotent?: true }
  | { ok: false; status: number; body: Record<string, unknown> };

export async function applyAndCommit(
  svc: SupabaseClient,
  req: {
    roomId: string;
    /** `room_events.actor`：人或 bot 的 profiles.id */
    actor: string;
    expectedVersion: number;
    idempotencyKey: string;
    action: Action;
  },
): Promise<CommitResult> {
  /*
    幂等预检查：这个 key 已经落过账就直接把当时的 version 还回去。

    **必须在引擎之前**。`apply_room_action` 里那道幂等闸看起来管着重放，
    但它永远等不到重放——引擎在它之前就跑了，而重放时库里的状态**已经前进**，
    于是同一个动作会被按新状态拒掉（打出最后一张 → `wrong_phase`，
    普通出牌 → `not_in_hand` / `not_your_turn`），400 直接返回，根本到不了 RPC。

    这条路真实存在：`callEdge` 的 `status === 0` 不只是「没到服务端」——
    响应在**回程**丢了（Wi-Fi 掉线、手机切后台、代理超时）也是 0，
    而 `game-channel.ts::send` 正是在 0 的时候拿同一个 key 重试一次。
    bot 那边同理：它的 key 由 `(roomId, version, seat)` 确定性生成，两次并发唤醒
    撞上同一步时，第二次会在这里原样收口。

    与 RPC 里那道闸是**分工**不是重复：
    - 这里挡**顺序重放**（第一次已经完成）——只有事务外的预检查做得到，因为引擎在事务里。
    - RPC 的唯一约束挡**并发重放**（两个同 key 同时到）——只有数据库做得到。
  */
  const { data: done } = await svc.from("room_events")
    .select("room_version").eq("room_id", req.roomId).eq("idempotency_key", req.idempotencyKey).maybeSingle();
  if (done) return { ok: true, version: done.room_version, idempotent: true };

  const { data: priv } = await svc.from("room_state_private").select("state").eq("room_id", req.roomId).single();
  if (!priv) return { ok: false, status: 404, body: { error: "room_not_found" } };

  const result = applyAction({ ...(priv.state as GameState) }, req.action, {
    rng: () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32,
    now: new Date().toISOString(),
  });
  if (result.rejected) return { ok: false, status: 400, body: { reason: result.rejected.reason } };

  const finished = result.state.phase === "finished";
  /*
    终局这一步顺带把跨局统计与成就算出来（0006 的三张表）。
    `room_events` 打完 24 小时就被 `purge_stale_rooms` 回收，所以**这一刻不算就永远算不出来**。

    整段用 try 包住、失败只记日志：统计是派生数据，游戏本身才是主线。
    这里若把错误抛出去，客户端会拿到 500 并用**同一个 idempotency_key** 重试，
    于是每次都在同一处炸——这一局就永远收不了场。丢一局统计远比卡死一桌人轻。
  */
  let stats: Awaited<ReturnType<typeof tallyFinishedGame>> | null = null;
  if (finished) {
    try {
      stats = await tallyFinishedGame(svc, req.roomId, result);
    } catch (e) {
      console.error("tallyFinishedGame failed（这一局的统计丢了，对局照常收场）", e);
    }
  }

  // CAS + state + status + events + 统计 全在这一个事务里。null = 版本冲突且零副作用。
  const { data: applied, error } = await svc.rpc("apply_room_action", {
    p_room: req.roomId,
    p_expected_version: req.expectedVersion,
    p_actor: req.actor,
    p_state: result.state,
    // 成就解锁跟着这一批事件一起落库，客户端的 room-log 增量拉取自然就收到了
    p_events: [...result.events, ...(stats?.events ?? [])],
    p_idempotency_key: req.idempotencyKey,
    p_stats: stats?.rows ?? null,
    // 终局那一步以前**没人写** `rooms.status`（0001 建了 check 却没有写入路径），于是房间
    // 永远停在 playing——重开的前置条件与回收的「打完 24 小时」都靠它，2026-08-02 补上。
    // 引擎的 phase 是唯一权威，这里只是把它同步到房间层。
    p_new_status: req.action.type === "startGame" ? "playing" : finished ? "finished" : null,
  });
  if (error) {
    console.error("apply_room_action failed", error);
    return { ok: false, status: 500, body: { error: "apply_failed" } };
  }
  if (!applied) return { ok: false, status: 409, body: { error: "version_conflict" } };
  return applied.idempotent
    ? { ok: true, version: applied.version, idempotent: true }
    : { ok: true, version: applied.version };
}
