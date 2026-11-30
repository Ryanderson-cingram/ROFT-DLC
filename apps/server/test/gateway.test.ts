import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { serializeMessage, type ClientMessage, type ServerMessage } from "@roft/protocol";
import {
  composeAuthVerifiers,
  createGuestTokenIssuer,
  GameGateway,
  MemoryRoomStore,
  type AuthUser,
} from "../src/index.ts";

class TestClient {
  private readonly ws: WebSocket;
  private readonly buffer: ServerMessage[] = [];
  private readonly waiters: Array<{
    pred: (m: ServerMessage) => boolean;
    resolve: (m: ServerMessage) => void;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8")) as ServerMessage;
      for (let i = 0; i < this.waiters.length; i++) {
        const w = this.waiters[i];
        if (w.pred(msg)) {
          this.waiters.splice(i, 1);
          clearTimeout(w.timer);
          w.resolve(msg);
          return;
        }
      }
      this.buffer.push(msg);
    });
  }

  static connect(url: string): Promise<TestClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.once("open", () => resolve(new TestClient(ws)));
      ws.once("error", reject);
    });
  }

  send(msg: ClientMessage): void {
    this.ws.send(serializeMessage(msg));
  }

  waitFor<T extends ServerMessage = ServerMessage>(
    pred: (m: ServerMessage) => boolean,
    timeoutMs = 3000,
  ): Promise<T> {
    const idx = this.buffer.findIndex(pred);
    if (idx !== -1) {
      const [hit] = this.buffer.splice(idx, 1);
      return Promise.resolve(hit as T);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this.waiters.findIndex((w) => w.timer === timer);
        if (i !== -1) this.waiters.splice(i, 1);
        reject(new Error(`waitFor timed out after ${timeoutMs}ms (buffered: ${this.buffer.map((m) => m.type).join(",")})`));
      }, timeoutMs);
      this.waiters.push({ pred, resolve: resolve as (m: ServerMessage) => void, reject, timer });
    });
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      if (this.ws.readyState === WebSocket.CLOSED) return resolve();
      this.ws.once("close", () => resolve());
      this.ws.close();
    });
  }
}

const USERS: Record<string, AuthUser> = {
  "tok-0": { id: "00000000-0000-4000-8000-000000000001", username: "林" },
  "tok-1": { id: "00000000-0000-4000-8000-000000000002", username: "柴" },
  "tok-2": { id: "00000000-0000-4000-8000-000000000003", username: "曼" },
};

let seq = 1;
const rid = () => `req-${seq++}`;
const ikey = () => `key-${seq++}`;

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe("GameGateway 长连接集成测试", () => {
  const gateways: GameGateway[] = [];
  const clients: TestClient[] = [];

  afterEach(async () => {
    for (const c of clients.splice(0)) await c.close();
    for (const g of gateways.splice(0)) await g.close();
  });

  async function boot(opts?: { rngSeed?: number }) {
    const store = new MemoryRoomStore();
    const guestAuth = createGuestTokenIssuer("test-gw-secret");
    const gw = new GameGateway({
      store,
      verifyAuth: composeAuthVerifiers(async (token) => USERS[token] ?? null, guestAuth.verify),
      guestAuth,
      rng: lcg(opts?.rngSeed ?? 42),
    });
    gateways.push(gw);
    const { port } = await gw.listen(0, "127.0.0.1");
    const httpBase = `http://127.0.0.1:${port}`;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;

    async function connectUser(token: string): Promise<TestClient> {
      const c = await TestClient.connect(wsUrl);
      clients.push(c);
      c.send({ type: "auth", reqId: rid(), token });
      const ok = await c.waitFor((m) => m.type === "auth.ok");
      expect(ok.type).toBe("auth.ok");
      return c;
    }

    async function createRoom(token: string, body: Record<string, unknown> = {}) {
      const res = await fetch(`${httpBase}/api/rooms`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(201);
      return (await res.json()) as { roomId: string; code: string; seat: number };
    }

    return { gw, store, httpBase, wsUrl, connectUser, createRoom };
  }

  it("三人开局：逐座位定向推送脱敏快照（手牌与抽选候选严格隔离），且版本冲突与幂等重试正确收口", async () => {
    const { connectUser, createRoom } = await boot();
    const created = await createRoom("tok-0", { rulePack: "gods" });

    const [c0, c1, c2] = await Promise.all([connectUser("tok-0"), connectUser("tok-1"), connectUser("tok-2")]);
    for (const c of [c0, c1, c2]) {
      const reqId = rid();
      c.send({ type: "room.join", reqId, roomCode: created.code });
      const sync = await c.waitFor<Extract<ServerMessage, { type: "room.sync" }>>((m) => m.type === "room.sync" && m.reqId === reqId);
      expect(sync.room.code).toBe(created.code);
    }

    // 非房主尝试开局 → FORBIDDEN
    const badStartReq = rid();
    c1.send({
      type: "room.action",
      reqId: badStartReq,
      idempotencyKey: ikey(),
      expectedVersion: 2,
      action: { type: "startGame", seat: 0 }, // 故意伪造 seat=0，服务端仍按 c1 的真实身份拒掉
    });
    const badAck = await c1.waitFor<Extract<ServerMessage, { type: "action.ack" }>>((m) => m.type === "action.ack" && m.reqId === badStartReq);
    expect(badAck).toMatchObject({ ok: false, code: "FORBIDDEN", reason: "not_the_host" });

    // 房主开局（version = 2，因为 2 名新玩家入座各 +1）
    const startKey = ikey();
    const startReq = rid();
    c0.send({
      type: "room.action",
      reqId: startReq,
      idempotencyKey: startKey,
      expectedVersion: 2,
      action: { type: "startGame", seat: 0 },
    });

    const [ack, u0, u1, u2] = await Promise.all([
      c0.waitFor<Extract<ServerMessage, { type: "action.ack" }>>((m) => m.type === "action.ack" && m.reqId === startReq),
      c0.waitFor<Extract<ServerMessage, { type: "room.update" }>>((m) => m.type === "room.update"),
      c1.waitFor<Extract<ServerMessage, { type: "room.update" }>>((m) => m.type === "room.update"),
      c2.waitFor<Extract<ServerMessage, { type: "room.update" }>>((m) => m.type === "room.update"),
    ]);

    expect(ack).toMatchObject({ ok: true, version: 3 });
    expect(u0.snapshot.youSeat).toBe(0);
    expect(u1.snapshot.youSeat).toBe(1);
    expect(u2.snapshot.youSeat).toBe(2);
    expect(u0.snapshot.yourHand).toHaveLength(7);
    // 隐私：三人的手牌集合两两互斥，且 skillDraft 候选各自独立不泄露
    const ids0 = new Set(u0.snapshot.yourHand.map((c) => c.id));
    expect(u1.snapshot.yourHand.some((c) => ids0.has(c.id))).toBe(false);
    expect(u0.snapshot.activeWindow?.type).toBe("skillDraft");
    const opts0 = u0.snapshot.activeWindow?.context.options as string[];
    const opts1 = u1.snapshot.activeWindow?.context.options as string[];
    expect(opts0).toHaveLength(3);
    expect(opts1).toHaveLength(3);
    expect(opts0.some((id) => opts1.includes(id))).toBe(false);

    // 幂等重放（同 key + 旧 expectedVersion = 2）：原样返回 version 3 且 idempotent: true
    const replayReq = rid();
    c0.send({
      type: "room.action",
      reqId: replayReq,
      idempotencyKey: startKey,
      expectedVersion: 2,
      action: { type: "startGame", seat: 0 },
    });
    const replayAck = await c0.waitFor<Extract<ServerMessage, { type: "action.ack" }>>((m) => m.type === "action.ack" && m.reqId === replayReq);
    expect(replayAck).toEqual({ type: "action.ack", reqId: replayReq, ok: true, version: 3, idempotent: true });

    // 版本冲突（新 key + 过期 expectedVersion = 2）：返回 VERSION_CONFLICT
    const staleReq = rid();
    c0.send({
      type: "room.action",
      reqId: staleReq,
      idempotencyKey: ikey(),
      expectedVersion: 2,
      action: u0.snapshot.legalActions[0],
    });
    const staleAck = await c0.waitFor<Extract<ServerMessage, { type: "action.ack" }>>((m) => m.type === "action.ack" && m.reqId === staleReq);
    expect(staleAck).toMatchObject({ ok: false, code: "VERSION_CONFLICT", reason: "version_conflict" });
  });

  it("断线重连：玩家掉线期间对局推进，重连入房立刻拿到最新权威全量快照", async () => {
    const { connectUser, createRoom } = await boot();
    const created = await createRoom("tok-0", { rulePack: "gods" });
    const [c0, c1, c2] = await Promise.all([connectUser("tok-0"), connectUser("tok-1"), connectUser("tok-2")]);

    for (const c of [c0, c1, c2]) {
      const reqId = rid();
      c.send({ type: "room.join", reqId, roomCode: created.code });
      await c.waitFor((m) => m.type === "room.sync" && m.reqId === reqId);
    }

    c0.send({
      type: "room.action",
      reqId: rid(),
      idempotencyKey: ikey(),
      expectedVersion: 2,
      action: { type: "startGame", seat: 0 },
    });
    const u0 = await c0.waitFor<Extract<ServerMessage, { type: "room.update" }>>((m) => m.type === "room.update");
    await c2.waitFor((m) => m.type === "room.update");

    // 座位 2 断线
    await c2.close();

    // 座位 0 在其掉线期间完成选技能
    c0.send({
      type: "room.action",
      reqId: rid(),
      idempotencyKey: ikey(),
      expectedVersion: u0.version,
      action: u0.snapshot.legalActions[0],
    });
    const afterPick = await c0.waitFor<Extract<ServerMessage, { type: "room.update" }>>((m) => m.type === "room.update" && m.version === u0.version + 1);
    expect(afterPick.version).toBe(4);

    // 座位 2 重连入房，立即收到 version=4 的最新权威快照
    const c2Re = await connectUser("tok-2");
    const joinReq = rid();
    c2Re.send({ type: "room.join", reqId: joinReq, roomCode: created.code });
    const resync = await c2Re.waitFor<Extract<ServerMessage, { type: "room.sync" }>>((m) => m.type === "room.sync" && m.reqId === joinReq);
    expect(resync.version).toBe(4);
    expect(resync.snapshot.youSeat).toBe(2);
    expect(resync.snapshot.activeWindow?.type).toBe("skillDraft");
    expect(resync.snapshot.activeWindow?.actors).toEqual([1, 2]);
  });

  it("服务端权威窗口超时：无人响应时服务器定时器自动 claimTimeout 并广播新状态", async () => {
    const { connectUser, createRoom } = await boot();
    // 借用新引擎的 EngineConfig 按房间覆写：把开局抽选窗口缩到 120ms
    const created = await createRoom("tok-0", {
      rulePack: "gods",
      engineConfig: { draft: { windowMs: 120 } },
    });
    const [c0, c1, c2] = await Promise.all([connectUser("tok-0"), connectUser("tok-1"), connectUser("tok-2")]);
    for (const c of [c0, c1, c2]) {
      const reqId = rid();
      c.send({ type: "room.join", reqId, roomCode: created.code });
      await c.waitFor((m) => m.type === "room.sync" && m.reqId === reqId);
    }

    // 开局进入 skillDraft（120ms 后无人响应，服务端自动超时结算进入 turnStart）
    c0.send({
      type: "room.action",
      reqId: rid(),
      idempotencyKey: ikey(),
      expectedVersion: 2,
      action: { type: "startGame", seat: 0 },
    });
    const draftUpdate = await c0.waitFor<Extract<ServerMessage, { type: "room.update" }>>((m) => m.type === "room.update" && m.version === 3);
    expect(draftUpdate.snapshot.phase).toBe("dealing");

    // 没有任何客户端发送 claimTimeout，等待服务端权威定时器自动推进到 turnStart
    const settled = await c0.waitFor<Extract<ServerMessage, { type: "room.update" }>>(
      (m) => m.type === "room.update" && m.snapshot.phase === "turnStart",
      2000,
    );
    expect(settled.version).toBe(4);
    expect(settled.snapshot.activeWindow).toBeUndefined();
    expect(settled.snapshot.players[0].skillId).toBeTruthy();
  });

  it("进程内 AI 驱动：1 真人 + 2 AI 开局，无需看门狗自动完成选技能并推进回合", async () => {
    const { connectUser, createRoom } = await boot();
    const created = await createRoom("tok-0", { rulePack: "gods" });
    const c0 = await connectUser("tok-0");
    const joinReq = rid();
    c0.send({ type: "room.join", reqId: joinReq, roomCode: created.code });
    await c0.waitFor((m) => m.type === "room.sync" && m.reqId === joinReq);

    // 连续加入 2 个 AI
    for (let i = 0; i < 2; i++) {
      const reqId = rid();
      c0.send({ type: "room.meta", reqId, op: "addBot" });
      const ack = await c0.waitFor<Extract<ServerMessage, { type: "meta.ack" }>>((m) => m.type === "meta.ack" && m.reqId === reqId);
      expect(ack.ok).toBe(true);
    }

    // 真人房主开局（此时 version = 2）
    c0.send({
      type: "room.action",
      reqId: rid(),
      idempotencyKey: ikey(),
      expectedVersion: 2,
      action: { type: "startGame", seat: 0 },
    });

    // 两个 AI 应该自动完成各自的 skillDraft，最后只剩真人（座位 0）还没选
    const afterBotsDraft = await c0.waitFor<Extract<ServerMessage, { type: "room.update" }>>(
      (m) =>
        m.type === "room.update" &&
        m.snapshot.activeWindow?.type === "skillDraft" &&
        m.snapshot.activeWindow.actors.length === 1 &&
        m.snapshot.activeWindow.actors[0] === 0,
      3000,
    );
    expect(afterBotsDraft.version).toBe(5);

    // 真人选完技能，直接进入正式牌局（turnStart）
    c0.send({
      type: "room.action",
      reqId: rid(),
      idempotencyKey: ikey(),
      expectedVersion: afterBotsDraft.version,
      action: afterBotsDraft.snapshot.legalActions[0],
    });
    const live = await c0.waitFor<Extract<ServerMessage, { type: "room.update" }>>(
      (m) => m.type === "room.update" && m.snapshot.phase === "turnStart",
      3000,
    );
    expect(live.snapshot.currentSeat).toBe(0);
    expect(live.snapshot.yourHand).toHaveLength(7);
  });

  it("游客登录 -> 查询身份 -> 建房 -> 查房预览 -> WebSocket 入房全链路打通", async () => {
    const { httpBase, connectUser, createRoom } = await boot();

    const guestRes = await fetch(`${httpBase}/api/auth/guest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "凛" }),
    });
    expect(guestRes.status).toBe(201);
    const guest = (await guestRes.json()) as { token: string; user: AuthUser };
    expect(guest.user.username).toBe("凛");

    const meRes = await fetch(`${httpBase}/api/auth/me`, {
      headers: { Authorization: `Bearer ${guest.token}` },
    });
    expect(meRes.status).toBe(200);
    expect(await meRes.json()).toEqual({ user: guest.user });

    const created = await createRoom(guest.token, { rulePack: "gods" });
    const previewRes = await fetch(`${httpBase}/api/rooms/${created.code}`);
    expect(previewRes.status).toBe(200);
    expect(await previewRes.json()).toEqual({
      code: created.code,
      status: "lobby",
      rulePack: "gods",
      memberCount: 1,
      maxSeats: 4,
    });

    const ws = await connectUser(guest.token);
    const joinReq = rid();
    ws.send({ type: "room.join", reqId: joinReq, roomCode: created.code });
    const sync = await ws.waitFor<Extract<ServerMessage, { type: "room.sync" }>>(
      (m) => m.type === "room.sync" && m.reqId === joinReq,
    );
    expect(sync.room.code).toBe(created.code);
    expect(sync.members[0].username).toBe("凛");
  });

  it("统一长连接历史分页 room.events.fetch → room.events.page，且停服时自动 flush Write-Behind 队列", async () => {
    const { gw, store, connectUser, createRoom } = await boot();
    const created = await createRoom("tok-0", { rulePack: "gods" });
    const [c0, c1, c2] = await Promise.all([connectUser("tok-0"), connectUser("tok-1"), connectUser("tok-2")]);
    for (const c of [c0, c1, c2]) {
      const reqId = rid();
      c.send({ type: "room.join", reqId, roomCode: created.code });
      await c.waitFor((m) => m.type === "room.sync" && m.reqId === reqId);
    }

    c0.send({
      type: "room.action",
      reqId: rid(),
      idempotencyKey: ikey(),
      expectedVersion: 2,
      action: { type: "startGame", seat: 0 },
    });
    const u0 = await c0.waitFor<Extract<ServerMessage, { type: "room.update" }>>((m) => m.type === "room.update");
    expect(u0.events.length).toBeGreaterThan(2);

    // 经统一 WS 协议分页拉取前 2 条事件
    const tailSeq = u0.events.at(-1)!.seq;
    const fetchReq = rid();
    c0.send({ type: "room.events.fetch", reqId: fetchReq, beforeSeq: tailSeq, limit: 2 });
    const page = await c0.waitFor<Extract<ServerMessage, { type: "room.events.page" }>>(
      (m) => m.type === "room.events.page" && m.reqId === fetchReq,
    );
    expect(page.roomId).toBe(created.roomId);
    expect(page.events).toHaveLength(2);
    expect(page.events[0].seq).toBeLessThan(page.events[1].seq);
    expect(page.events[1].seq).toBeLessThan(tailSeq);

    // 优雅停服自动 flush Write-Behind 队列，确保存储层状态已完整落盘
    await gw.close();
    const persisted = await store.loadRoomById(created.roomId);
    expect(persisted?.info.version).toBe(u0.version);
    expect(persisted?.info.status).toBe("playing");
  });
});
