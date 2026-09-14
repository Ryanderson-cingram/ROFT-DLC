"use client";

import type { Action, ClientSnapshot } from "@roft/engine";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { callEdge, humanReason, newIdempotencyKey, shouldRetry } from "./api";
import { createClient } from "./supabase/client";

/** 铃铛 payload（0001 迁移的 notify_room_event 触发器发的）。 */
type Bell = { roomId: string; version: number; seq: number };

/**
 * 出错了，以及**这个错要不要担心牌面是不是陈的**。
 *
 * - `action`：你刚才那个动作被拒（引擎给的拒因）。一次性，关掉重来即可，牌面是新的。
 * - `sync`：拉快照失败，或撞上 409 版本冲突。**屏幕上的牌面可能已经过时**，
 *   所以这一档要多给一条「重新载入牌面」的出口，不能只让人关掉了事。
 *
 * 从前两者合成一个 `string`，于是「还没轮到你」和「牌面是陈的」长得一模一样。
 */
export type ChannelError = { text: string; kind: "action" | "sync" };

const POLL_LINKED_MS = 30_000;
const POLL_UNLINKED_MS = 3_000;
/**
 * AI 看门狗：有 AI 的桌上，`version` 这么久没动就补一枪 `bot-turn`。
 *
 * **这是兜底不是主路径**——主路径是 `room-action` 落库后当场唤醒（那才没有空白）。
 * 这里管的是那一枪没打出去（冷启动、isolate 提前回收、本地没有 `EdgeRuntime`）。
 *
 * **不在客户端判「该谁动」**（AI 玩家审计 K7）：「我的回合但 AI 欠窗口响应」、抽 3 选 1 时我在 0 号座，
 * 用 `currentSeat` 猜都会漏。该不该动由 `bot-turn` 按快照判；没 AI 欠动作时它查几次库就收手，
 * 同一版有几个真人一起补枪也只放一条去问模型（`claim_bot_step`）。
 * 这个数与 `packages/bot` 的 `STEP_CAP_MS` 挂钩：单步想得比它久，每个开着页面的人都会补一枪。
 */
const BOT_WATCHDOG_MS = 8_000;
/**
 * 看门狗多久看一眼。比阈值短得多：周期若等于阈值，版本在一格中间变动时要拖到下下格才补枪（实际 8–16 秒）。
 * 看一眼只比一次时间戳，不发请求。
 */
const BOT_WATCHDOG_TICK_MS = 1_000;
/**
 * 同 key 重试的退避档位（毫秒）。两次就够：再多用户已经在盯着一个不动的牌桌了，
 * 与其继续无声等待，不如把错误摆出来让他自己决定。
 */
const RETRY_DELAYS = [150, 500];

/**
 * 对局的数据链路：铃铛 → 拉快照。
 *
 * Realtime 不是真相，Postgres 才是（spec §3.2），所以铃铛只当「去拉一次」的信号，
 * 内容一律来自 get-snapshot。官方明言 Broadcast 不保证送达，于是有三道兜底：
 * 轮询本房 version、回前台必拉、（重）订阅成功必拉。
 *
 * 轮询频率随铃铛状态变：铃铛通着就 30s（spec §3.2 的低频兜底），铃铛断着
 * （TIMED_OUT / CHANNEL_ERROR，实测在房间页→对局页切换时会撞上）就 3s，
 * 免得整桌人对着 30s 的陈旧牌面干等。
 */
export function useGameChannel(roomId: string | null) {
  const supabase = useMemo(() => createClient(), []);
  const [snapshot, setSnapshot] = useState<ClientSnapshot | null>(null);
  const [error, setError] = useState<ChannelError | null>(null);
  const [loaded, setLoaded] = useState(false);
  // 版本放 ref：铃铛回调与轮询都要读最新值，不能吃闭包里的旧快照。
  const version = useRef(-1);
  // 牌桌上一次真的动是什么时候（看门狗用）
  const movedAt = useRef(Date.now());
  const [linked, setLinked] = useState(false);
  // 这一桌有没有 AI（`rooms.config.bots`，由 add-bot 写）。没有就不放看门狗那一枪
  const [hasBots, setHasBots] = useState(false);

  const pull = useCallback(async () => {
    if (!roomId) return;
    const res = await callEdge<{ version: number; view: ClientSnapshot }>("get-snapshot", { roomId });
    setLoaded(true);
    if (!res.ok) {
      // 拉不到快照 = 屏幕上的牌面就是此刻能拿到的全部，且可能是陈的
      setError({ text: humanReason(res.reason), kind: "sync" });
      return;
    }
    if (res.data.version !== version.current) movedAt.current = Date.now();
    version.current = res.data.version;
    setSnapshot(res.data.view);
  }, [roomId]);

  useEffect(() => {
    pull();
  }, [pull]);

  useEffect(() => {
    if (!roomId) return;
    const channel = supabase
      .channel(`room:${roomId}`)
      .on("broadcast", { event: "bell" }, ({ payload }: { payload: Bell }) => {
        // 只在落后时才拉：自己动作的回声会带回同一个 version，不必重复请求。
        if (payload.version > version.current) pull();
      })
      // 重连成功必拉：断线期间漏掉的铃铛没人补发。
      .subscribe((status) => {
        setLinked(status === "SUBSCRIBED");
        if (status === "SUBSCRIBED") pull();
      });
    return () => {
      setLinked(false);
      supabase.removeChannel(channel);
    };
  }, [roomId, pull, supabase]);

  useEffect(() => {
    if (!roomId) return;
    const tick = async () => {
      // 顺带把 config 读回来：看门狗要靠 `config.bots` 判断这一桌有没有 AI，
      // 而这条查询本来就要发——不为它多打一次请求。
      const { data } = await supabase.from("rooms").select("version, config").eq("id", roomId).maybeSingle();
      if (!data) return;
      setHasBots(!!(data.config as { bots?: boolean } | null)?.bots);
      if (data.version > version.current) pull();
    };
    // 挂上就先跑一次：setInterval 首次要等满一个间隔，铃铛一通就是 30 秒，这期间看门狗不知道有 AI
    tick();
    const poll = setInterval(tick, linked ? POLL_LINKED_MS : POLL_UNLINKED_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") pull();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [roomId, pull, supabase, linked]);

  // `config.bots` 开局后不会变（add-bot 只在大厅落座），所以整局这一位是稳的，计时器不会反复重建
  const watch = hasBots && !!snapshot && snapshot.phase !== "finished";
  useEffect(() => {
    if (!roomId || !watch) return;
    const timer = setInterval(() => {
      if (Date.now() - movedAt.current < BOT_WATCHDOG_MS) return;
      // 先记账再发：不然下一格又会补一枪，而 bot 想一步棋要好几秒
      movedAt.current = Date.now();
      callEdge("bot-turn", { roomId });
    }, BOT_WATCHDOG_TICK_MS);
    return () => clearInterval(timer);
  }, [roomId, watch]);

  const send = useCallback(
    async (action: Action) => {
      if (!roomId) return;
      setError(null);
      // 同一次意图复用同一个 key：只有这样重试才安全，服务端会还回第一次的结果。
      const idempotencyKey = newIdempotencyKey();
      const post = () =>
        callEdge<{ version: number }>("room-action", {
          roomId,
          expectedVersion: version.current,
          idempotencyKey,
          action,
        });

      /*
        同 key 重试，最多 RETRY_DELAYS.length 次。

        重试之所以**安全**，是因为服务端在跑引擎之前先按 (room_id, idempotency_key)
        查一次账：这个 key 落过账就直接把当时的 version 还回来，不会重复结算。
        （从前那道闸在 RPC 里，永远等不到重放——引擎先按已经前进的状态把动作拒了。）

        策略见 `shouldRetry`：只重试「还没被裁决」的失败，确定性的 4xx 一次就停。
      */
      let res = await post();
      for (const wait of RETRY_DELAYS) {
        if (res.ok || !shouldRetry(res.status)) break;
        await new Promise((r) => setTimeout(r, wait));
        res = await post();
      }

      if (res.ok) {
        await pull();
        return;
      }
      // 409：状态已经变了，原动作可能已经非法 —— 拉新快照让用户自己看，不自动重放。
      await pull();
      // 409 归 sync：它说的正是「你看到的牌面已经不是现在的牌面」
      setError(
        res.status === 409
          ? { text: "桌面刚变过，看一眼再重来。", kind: "sync" }
          : { text: humanReason(res.reason), kind: "action" },
      );
    },
    [roomId, pull],
  );

  // 弹窗关掉时清空。`pull` 一并给出去：`sync` 那一档的「重新载入牌面」要用它
  const clearError = useCallback(() => setError(null), []);

  return { snapshot, error, loaded, send, clearError, reload: pull };
}
