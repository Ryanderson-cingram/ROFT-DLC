import { afterEach, describe, expect, it } from "vitest";
import type { ServerMessage } from "@roft/protocol";
import { MemoryRoomStore, RoomActor, type AuthUser } from "../src/index.ts";
import type { RoomConnection } from "../src/room-actor.ts";

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function mockConn(id: string, user: AuthUser) {
  const inbox: ServerMessage[] = [];
  const conn: RoomConnection = {
    id,
    user,
    send(payload: string) {
      inbox.push(JSON.parse(payload) as ServerMessage);
    },
  };
  const take = <T extends ServerMessage>(pred: (m: ServerMessage) => boolean): T | undefined => {
    const idx = inbox.findIndex(pred);
    if (idx === -1) return undefined;
    return inbox.splice(idx, 1)[0] as T;
  };
  const last = <T extends ServerMessage>(type: T["type"]): T | undefined =>
    [...inbox].reverse().find((m) => m.type === type) as T | undefined;
  return { conn, inbox, take, last };
}

const U0: AuthUser = { id: "00000000-0000-4000-8000-000000000001", username: "林" };
const U1: AuthUser = { id: "00000000-0000-4000-8000-000000000002", username: "柴" };
const U2: AuthUser = { id: "00000000-0000-4000-8000-000000000003", username: "曼" };

async function waitUntil(pred: () => boolean, timeoutMs = 2500): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitUntil timed out after ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe("RoomActor 权威协调器（无网络纯进程内测试）", () => {
  const actors: RoomActor[] = [];
  afterEach(() => {
    for (const a of actors.splice(0)) a.dispose();
  });

  it("三人开局：逐座位推送严格隔离手牌与 skillDraft 候选，且乐观锁与幂等键收口正确", async () => {
    const store = new MemoryRoomStore();
    const record = await store.createRoom(U0, { rulePack: "gods" });
    const actor = new RoomActor({ store, record, rng: lcg(42) });
    actors.push(actor);

    const c0 = mockConn("c0", U0);
    const c1 = mockConn("c1", U1);
    const c2 = mockConn("c2", U2);
    expect((await actor.join(c0.conn, "j0")).ok).toBe(true);
    expect((await actor.join(c1.conn, "j1")).ok).toBe(true);
    expect((await actor.join(c2.conn, "j2")).ok).toBe(true);

    // 非房主开局被拒
    const forbidden = await actor.submitAction({
      actorUserId: U1.id,
      expectedVersion: 2,
      idempotencyKey: "k-bad-start",
      action: { type: "startGame", seat: 0 },
    });
    expect(forbidden).toEqual({ ok: false, code: "FORBIDDEN", reason: "not_the_host" });

    // 房主开局
    const started = await actor.submitAction({
      actorUserId: U0.id,
      expectedVersion: 2,
      idempotencyKey: "k-start",
      action: { type: "startGame", seat: 0 },
    });
    expect(started).toEqual({ ok: true, version: 3 });

    const u0 = c0.last<Extract<ServerMessage, { type: "room.update" }>>("room.update")!;
    const u1 = c1.last<Extract<ServerMessage, { type: "room.update" }>>("room.update")!;
    const u2 = c2.last<Extract<ServerMessage, { type: "room.update" }>>("room.update")!;
    expect(u0.snapshot.youSeat).toBe(0);
    expect(u1.snapshot.youSeat).toBe(1);
    expect(u2.snapshot.youSeat).toBe(2);
    expect(u0.snapshot.yourHand).toHaveLength(7);
    expect(u1.snapshot.yourHand).toHaveLength(7);

    // 手牌与抽选候选两两互斥
    const ids0 = new Set(u0.snapshot.yourHand.map((c) => c.id));
    expect(u1.snapshot.yourHand.some((c) => ids0.has(c.id))).toBe(false);
    const opts0 = u0.snapshot.activeWindow?.context.options as string[];
    const opts1 = u1.snapshot.activeWindow?.context.options as string[];
    expect(opts0).toHaveLength(3);
    expect(opts0.some((id) => opts1.includes(id))).toBe(false);

    // 同幂等键重放（即便带旧 expectedVersion = 2）直接返回首次版本
    const replay = await actor.submitAction({
      actorUserId: U0.id,
      expectedVersion: 2,
      idempotencyKey: "k-start",
      action: { type: "startGame", seat: 0 },
    });
    expect(replay).toEqual({ ok: true, version: 3, idempotent: true });

    // 过期版本 + 新 key → VERSION_CONFLICT
    const conflict = await actor.submitAction({
      actorUserId: U0.id,
      expectedVersion: 2,
      idempotencyKey: "k-stale",
      action: u0.snapshot.legalActions[0],
    });
    expect(conflict).toEqual({ ok: false, code: "VERSION_CONFLICT", reason: "version_conflict" });
  });

  it("断线重连：掉线期间对局推进，重连 join 立即下发最新全量 room.sync", async () => {
    const store = new MemoryRoomStore();
    const record = await store.createRoom(U0, { rulePack: "gods" });
    const actor = new RoomActor({ store, record, rng: lcg(7) });
    actors.push(actor);

    const c0 = mockConn("c0", U0);
    const c1 = mockConn("c1", U1);
    const c2 = mockConn("c2", U2);
    await actor.join(c0.conn);
    await actor.join(c1.conn);
    await actor.join(c2.conn);
    await actor.submitAction({
      actorUserId: U0.id,
      expectedVersion: 2,
      idempotencyKey: "k-start",
      action: { type: "startGame", seat: 0 },
    });

    // 座位 2 断线
    actor.detach(c2.conn.id);

    const u0 = c0.last<Extract<ServerMessage, { type: "room.update" }>>("room.update")!;
    await actor.submitAction({
      actorUserId: U0.id,
      expectedVersion: u0.version,
      idempotencyKey: "k-pick-0",
      action: u0.snapshot.legalActions[0],
    });

    // 座位 2 重连
    const c2Re = mockConn("c2-re", U2);
    await actor.join(c2Re.conn, "re-1");
    const sync = c2Re.take<Extract<ServerMessage, { type: "room.sync" }>>((m) => m.type === "room.sync")!;
    expect(sync.version).toBe(4);
    expect(sync.snapshot.youSeat).toBe(2);
    expect(sync.snapshot.activeWindow?.actors).toEqual([1, 2]);
  });

  it("服务端权威窗口超时：无人响应时自动 claimTimeout 推进阶段并广播", async () => {
    const store = new MemoryRoomStore();
    const record = await store.createRoom(U0, {
      rulePack: "gods",
      engineConfig: { draft: { windowMs: 80 } },
    });
    const actor = new RoomActor({ store, record, rng: lcg(11) });
    actors.push(actor);

    const c0 = mockConn("c0", U0);
    await actor.join(c0.conn);
    await actor.join(mockConn("c1", U1).conn);
    await actor.join(mockConn("c2", U2).conn);

    await actor.submitAction({
      actorUserId: U0.id,
      expectedVersion: 2,
      idempotencyKey: "k-start",
      action: { type: "startGame", seat: 0 },
    });

    await waitUntil(() => {
      const upd = c0.last<Extract<ServerMessage, { type: "room.update" }>>("room.update");
      return upd?.snapshot.phase === "turnStart";
    });
    const settled = c0.last<Extract<ServerMessage, { type: "room.update" }>>("room.update")!;
    expect(settled.version).toBe(4);
    expect(settled.snapshot.activeWindow).toBeUndefined();
    expect(settled.snapshot.players[0].skillId).toBeTruthy();
  });

  it("进程内 AI 驱动：1 真人 + 2 AI 开局后自动完成抽选并推进回合，且房主离座可移交", async () => {
    const store = new MemoryRoomStore();
    const record = await store.createRoom(U0, { rulePack: "gods" });
    const actor = new RoomActor({ store, record, rng: lcg(19) });
    actors.push(actor);

    const c0 = mockConn("c0", U0);
    await actor.join(c0.conn);
    expect((await actor.handleMeta(U0.id, { op: "addBot" })).ok).toBe(true);
    expect((await actor.handleMeta(U0.id, { op: "addBot" })).ok).toBe(true);

    await actor.submitAction({
      actorUserId: U0.id,
      expectedVersion: 2,
      idempotencyKey: "k-start",
      action: { type: "startGame", seat: 0 },
    });

    // 两个 AI 自动完成 skillDraft，只剩座位 0 真人待选
    await waitUntil(() => {
      const upd = c0.last<Extract<ServerMessage, { type: "room.update" }>>("room.update");
      return (
        upd?.snapshot.activeWindow?.type === "skillDraft" &&
        upd.snapshot.activeWindow.actors.length === 1 &&
        upd.snapshot.activeWindow.actors[0] === 0
      );
    });
    const beforeHumanPick = c0.last<Extract<ServerMessage, { type: "room.update" }>>("room.update")!;
    expect(beforeHumanPick.version).toBe(5);

    // 真人选完技能进入正式回合
    await actor.submitAction({
      actorUserId: U0.id,
      expectedVersion: beforeHumanPick.version,
      idempotencyKey: "k-human-pick",
      action: beforeHumanPick.snapshot.legalActions[0],
    });
    const live = c0.last<Extract<ServerMessage, { type: "room.update" }>>("room.update")!;
    expect(live.snapshot.phase).toBe("turnStart");
    expect(live.snapshot.currentSeat).toBe(0);
  });

  it("瞬态表情旁路：开局前拒绝、开局后即时广播且零 DB 写入、严格执行 2.5s CD 与 30s 上限", async () => {
    let clock = 100_000;
    const store = new MemoryRoomStore();
    const record = await store.createRoom(U0, { rulePack: "base" });
    const actor = new RoomActor({ store, record, nowMs: () => clock });
    actors.push(actor);
    const c0 = mockConn("c0", U0);
    const c1 = mockConn("c1", U1);
    const c2 = mockConn("c2", U2);
    await actor.join(c0.conn);
    await actor.join(c1.conn);
    await actor.join(c2.conn);

    // 大厅未开局：静默拒绝
    expect(actor.sendEmote(U0.id, "nice")).toBe(false);
    expect(c1.last("room.emote")).toBeUndefined();

    // 三人入座后房主开局
    const sync0 = c0.last<Extract<ServerMessage, { type: "room.sync" }>>("room.sync")!;
    const started = await actor.submitAction({
      actorUserId: U0.id,
      expectedVersion: sync0.version,
      idempotencyKey: "k-emote-start",
      action: { type: "startGame", seat: 0 },
    });
    expect(started.ok).toBe(true);
    await actor.flush();
    const persistedBefore = (await store.loadRoomByCode(record.info.code))!;

    // 开局后任意时刻均可广播表情，且不改变版本号与事件日志
    expect(actor.sendEmote(U1.id, "boo")).toBe(true);
    const ev = c0.last<Extract<ServerMessage, { type: "room.emote" }>>("room.emote");
    expect(ev).toEqual({
      type: "room.emote",
      roomId: actor.roomId,
      seat: 1,
      emoteId: "boo",
      seq: 1,
      sentAt: clock,
    });
    const persistedAfter = (await store.loadRoomByCode(record.info.code))!;
    expect(persistedAfter.info.version).toBe(persistedBefore.info.version);
    expect(persistedAfter.recentEvents.length).toBe(persistedBefore.recentEvents.length);

    // 2.5s 冷却期内静默丢弃
    clock += 2499;
    expect(actor.sendEmote(U1.id, "smug")).toBe(false);
    clock += 1;
    expect(actor.sendEmote(U1.id, "smug")).toBe(true);

    // 30s 滑动窗口最多 6 次（目前已发 2 次，再发 4 次成功，第 7 次被限流）
    for (let i = 0; i < 4; i++) {
      clock += 3000;
      expect(actor.sendEmote(U1.id, "shock")).toBe(true);
    }
    clock += 3000;
    expect(actor.sendEmote(U1.id, "nice")).toBe(false);

    // 滑动窗口滑出首次发送时间后恢复
    clock = 130_001;
    expect(actor.sendEmote(U1.id, "nice")).toBe(true);

    actor.dispose();
  });
});
