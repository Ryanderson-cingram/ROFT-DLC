import { describe, expect, it } from "vitest";
import { applyAction, projectView, type GameState } from "@roft/engine";
import { serializeMessage, type ClientMessage, type RoomInfo, type RoomMember, type ServerMessage } from "@roft/protocol";
import {
  createWechatSocketFactory,
  GameStore,
  GameTransport,
  type SocketLike,
  type WechatSocketTask,
} from "../src/index.ts";

class MockSocket implements SocketLike {
  readonly sent: ClientMessage[] = [];
  closed = false;
  private openCb: (() => void) | null = null;
  private msgCb: ((data: string) => void) | null = null;
  private closeCb: ((code: number, reason: string) => void) | null = null;
  private errCb: ((err: unknown) => void) | null = null;

  send(data: string): void {
    this.sent.push(JSON.parse(data) as ClientMessage);
  }
  close(code = 1000, reason = ""): void {
    if (this.closed) return;
    this.closed = true;
    this.closeCb?.(code, reason);
  }
  onOpen(handler: () => void): void {
    this.openCb = handler;
  }
  onMessage(handler: (data: string) => void): void {
    this.msgCb = handler;
  }
  onClose(handler: (code: number, reason: string) => void): void {
    this.closeCb = handler;
  }
  onError(handler: (err: unknown) => void): void {
    this.errCb = handler;
  }

  emitOpen(): void {
    this.openCb?.();
  }
  emitServer(msg: ServerMessage): void {
    this.msgCb?.(serializeMessage(msg));
  }
  emitDrop(): void {
    this.closed = true;
    this.closeCb?.(1006, "dropped");
  }
  emitError(err: unknown): void {
    this.errCb?.(err);
  }
}

const flush = () => new Promise<void>((r) => setTimeout(r, 10));

function makeStartedState(): GameState {
  const lobby: GameState = {
    version: 2,
    phase: "lobby",
    seats: [{ userId: "u0" }, { userId: "u1" }, { userId: "u2" }],
    config: { rulePack: "gods", skillDraft: "draft3" },
  };
  return applyAction(lobby, { type: "startGame", seat: 0 }, { rng: () => 0.25, now: "2026-11-29T00:00:00.000Z" }).state;
}

describe("GameTransport + GameStore 端到端行为", () => {
  it("完成 auth → joinRoom → room.sync → 动作触发 → room.update 动效 Cue 消费", async () => {
    const sockets: MockSocket[] = [];
    const transport = new GameTransport({
      url: "wss://example.test/ws",
      getToken: () => "tok-0",
      createSocket: () => {
        const s = new MockSocket();
        sockets.push(s);
        return s;
      },
      heartbeatIntervalMs: 60_000,
    });
    const store = new GameStore(transport);
    let notifications = 0;
    store.subscribe(() => {
      notifications += 1;
    });

    store.connect();
    expect(store.getState().connection).toBe("connecting");
    const sock = sockets[0];
    sock.emitOpen();
    await flush();

    // 自动发 auth
    expect(sock.sent[0]).toMatchObject({ type: "auth", token: "tok-0" });
    sock.emitServer({
      type: "auth.ok",
      reqId: sock.sent[0].type === "auth" ? sock.sent[0].reqId : undefined,
      protocolVersion: 1,
      user: { id: "u0", username: "林" },
    });
    expect(store.getState().connection).toBe("connected");
    expect(store.getState().user).toEqual({ id: "u0", username: "林" });

    // 加入房间并收到 room.sync
    const joinP = store.joinRoom("ab23cd");
    const joinMsg = sock.sent.find((m) => m.type === "room.join")!;
    if (joinMsg.type !== "room.join") throw new Error("unreachable");
    expect(joinMsg.roomCode).toBe("AB23CD");

    const game = makeStartedState();
    const room: RoomInfo = {
      id: "room-1",
      code: "AB23CD",
      status: "playing",
      hostUserId: "u0",
      rulePack: "gods",
      version: game.version,
      hasBots: false,
    };
    const members: RoomMember[] = [
      { seat: 0, userId: "u0", username: "林", ready: true, isBot: false, online: true },
      { seat: 1, userId: "u1", username: "柴", ready: true, isBot: false, online: true },
      { seat: 2, userId: "u2", username: "曼", ready: true, isBot: false, online: true },
    ];
    sock.emitServer({
      type: "room.sync",
      reqId: joinMsg.reqId,
      room,
      members,
      version: game.version,
      snapshot: projectView(game, 0),
      recentEvents: [{ seq: 1, roomVersion: 3, type: "gameStarted", public: { handSize: 7 } }],
    });

    expect(await joinP).toEqual({ ok: true });
    expect(store.getState().snapshot?.youSeat).toBe(0);
    expect(store.nameOf(1)).toBe("柴");
    expect(store.logLines()).toHaveLength(1);

    // 收到 room.update：自动规划动效 Cue 并支持 ackCue 消费
    sock.emitServer({
      type: "room.update",
      roomId: "room-1",
      status: "playing",
      version: game.version + 1,
      snapshot: projectView({ ...game, version: game.version + 1 }, 0),
      events: [{ seq: 2, roomVersion: game.version + 1, type: "skillRevealed", public: { seat: 1, skillId: "heart-1" } }],
    });
    expect(store.getState().cues).toHaveLength(1);
    expect(store.getState().cues[0].kind).toBe("skill_reveal");
    store.ackCue(store.getState().cues[0].id);
    expect(store.getState().cues).toHaveLength(0);
    expect(notifications).toBeGreaterThan(3);

    store.destroy();
  });

  it("小程序 onShow resume() 立即重连并自动重新 room.join，且同幂等键安全重试", async () => {
    const sockets: MockSocket[] = [];
    const transport = new GameTransport({
      url: "wss://example.test/ws",
      getToken: () => "tok-0",
      createSocket: () => {
        const s = new MockSocket();
        sockets.push(s);
        return s;
      },
      heartbeatIntervalMs: 60_000,
      reconnectDelaysMs: [5000], // 长退避，验证 resume() 能绕过退避立即重连
      actionRetryDelaysMs: [40],
    });
    const store = new GameStore(transport);
    store.connect();
    sockets[0].emitOpen();
    await flush();
    sockets[0].emitServer({ type: "auth.ok", protocolVersion: 1, user: { id: "u0", username: "林" } });

    const game = makeStartedState();
    const joinP = store.joinRoom("XY99ZZ");
    const j1 = sockets[0].sent.find((m) => m.type === "room.join")!;
    if (j1.type !== "room.join") throw new Error("unreachable");
    sockets[0].emitServer({
      type: "room.sync",
      reqId: j1.reqId,
      room: { id: "r1", code: "XY99ZZ", status: "playing", hostUserId: "u0", rulePack: "gods", version: game.version, hasBots: false },
      members: [{ seat: 0, userId: "u0", username: "林", ready: true, isBot: false, online: true }],
      version: game.version,
      snapshot: projectView(game, 0),
      recentEvents: [],
    });
    await joinP;

    // 发起动作后立刻掉线
    const actP = store.triggerAction(store.getState().snapshot!.legalActions[0]);
    const firstAct = sockets[0].sent.find((m) => m.type === "room.action")!;
    if (firstAct.type !== "room.action") throw new Error("unreachable");
    sockets[0].emitDrop();
    expect(store.getState().connection).toBe("reconnecting");

    // 模拟小程序 onShow 调 resume() → 立刻建立新连接并自动重发 auth + room.join
    store.resume();
    expect(sockets).toHaveLength(2);
    sockets[1].emitOpen();
    await flush();
    sockets[1].emitServer({ type: "auth.ok", protocolVersion: 1, user: { id: "u0", username: "林" } });

    // 自动重发 room.join
    expect(sockets[1].sent.some((m) => m.type === "room.join" && m.roomCode === "XY99ZZ")).toBe(true);

    // 等待同幂等键重试发出
    await new Promise((r) => setTimeout(r, 60));
    const retryAct = sockets[1].sent.find((m) => m.type === "room.action");
    expect(retryAct?.type).toBe("room.action");
    if (retryAct?.type !== "room.action") throw new Error("unreachable");
    expect(retryAct.idempotencyKey).toBe(firstAct.idempotencyKey);

    sockets[1].emitServer({ type: "action.ack", reqId: retryAct.reqId, ok: true, version: game.version + 1, idempotent: true });
    expect(await actP).toEqual({ ok: true, version: game.version + 1, idempotent: true });

    store.destroy();
  });

  it("createWechatSocketFactory 兼容 Promise 返回的 Taro.connectSocket", async () => {
    let openCb: (() => void) | undefined;
    let msgCb: ((res: { data: string | ArrayBuffer }) => void) | undefined;
    const sent: string[] = [];

    const fakeTask: WechatSocketTask = {
      send: ({ data }) => sent.push(data),
      close: () => {},
      onOpen: (cb) => {
        openCb = cb;
      },
      onMessage: (cb) => {
        msgCb = cb;
      },
      onClose: () => {},
      onError: () => {},
    };

    const factory = createWechatSocketFactory(async () => fakeTask);
    const sock = factory("wss://mini.example/ws");
    let opened = false;
    let received = "";
    sock.onOpen(() => {
      opened = true;
    });
    sock.onMessage((d) => {
      received = d;
    });

    await flush();
    openCb?.();
    sock.send('{"type":"ping","ts":1}');
    msgCb?.({ data: '{"type":"pong","ts":1}' });

    expect(opened).toBe(true);
    expect(sent).toEqual(['{"type":"ping","ts":1}']);
    expect(received).toBe('{"type":"pong","ts":1}');
  });

  it("统一长连接分页 loadOlderEvents 与单一事实源 inFlightAction 生命周期", async () => {
    const sockets: MockSocket[] = [];
    const transport = new GameTransport({
      url: "wss://example.test/ws",
      getToken: () => "tok-0",
      createSocket: () => {
        const s = new MockSocket();
        sockets.push(s);
        return s;
      },
      heartbeatIntervalMs: 60_000,
    });
    const store = new GameStore(transport);
    store.connect();
    sockets[0].emitOpen();
    await flush();
    sockets[0].emitServer({ type: "auth.ok", protocolVersion: 1, user: { id: "u0", username: "林" } });

    const game = makeStartedState();
    const joinP = store.joinRoom("PG12AB");
    const j = sockets[0].sent.find((m) => m.type === "room.join")!;
    if (j.type !== "room.join") throw new Error("unreachable");
    sockets[0].emitServer({
      type: "room.sync",
      reqId: j.reqId,
      room: { id: "r-pg", code: "PG12AB", status: "playing", hostUserId: "u0", rulePack: "gods", version: game.version, hasBots: false },
      members: [{ seat: 0, userId: "u0", username: "林", ready: true, isBot: false, online: true }],
      version: game.version,
      snapshot: projectView(game, 0),
      recentEvents: [
        { seq: 11, roomVersion: 5, type: "turnEnded", public: { seat: 0 } },
        { seq: 12, roomVersion: 6, type: "turnEnded", public: { seat: 1 } },
      ],
    });
    await joinP;

    // 1. 首屏最早 seq = 11 > 1 → hasOlderEvents 为 true；调用 loadOlderEvents 走 room.events.fetch
    expect(store.getState().hasOlderEvents).toBe(true);
    const loadP = store.loadOlderEvents(10);
    expect(store.getState().loadingOlderEvents).toBe(true);
    const fetchMsg = sockets[0].sent.find((m) => m.type === "room.events.fetch")!;
    if (fetchMsg.type !== "room.events.fetch") throw new Error("unreachable");
    expect(fetchMsg.beforeSeq).toBe(11);
    expect(fetchMsg.limit).toBe(10);

    sockets[0].emitServer({
      type: "room.events.page",
      reqId: fetchMsg.reqId,
      roomId: "r-pg",
      events: [
        { seq: 1, roomVersion: 3, type: "gameStarted", public: { handSize: 7 } },
        { seq: 2, roomVersion: 4, type: "turnEnded", public: { seat: 0 } },
      ],
      hasMore: false,
    });
    await loadP;

    expect(store.getState().loadingOlderEvents).toBe(false);
    expect(store.getState().hasOlderEvents).toBe(false);
    expect(store.getState().events.map((e) => e.seq)).toEqual([1, 2, 11, 12]);

    // 2. 触发需要定色弹窗的无色牌：进入 pending，绝不误设 inFlightAction
    await store.playCards([{ id: "W#1", color: null, face: "wild" }]);
    expect(store.getState().pending?.kind).toBe("color");
    expect(store.getState().inFlightAction).toBeNull();

    // 3. 真正发出动作时写入 inFlightAction，收到新版本 room.update 后自动清空
    const sendP = store.pickColor("R");
    expect(store.getState().inFlightAction).toMatchObject({ type: "playCards", cardIds: ["W#1"], chosenColor: "R" });
    const actMsg = sockets[0].sent.find((m) => m.type === "room.action")!;
    if (actMsg.type !== "room.action") throw new Error("unreachable");
    sockets[0].emitServer({
      type: "room.update",
      roomId: "r-pg",
      status: "playing",
      version: game.version + 1,
      snapshot: projectView({ ...game, version: game.version + 1 }, 0),
      events: [{ seq: 13, roomVersion: game.version + 1, type: "turnEnded", public: { seat: 0 } }],
    });
    sockets[0].emitServer({ type: "action.ack", reqId: actMsg.reqId, ok: true, version: game.version + 1 });
    await sendP;
    expect(store.getState().inFlightAction).toBeNull();

    store.destroy();
  });

  it("房间元操作 pendingMetaOp 生命周期：加载态、防连点、失败写 error 并允许重试", async () => {
    const sockets: MockSocket[] = [];
    const transport = new GameTransport({
      url: "wss://example.test/ws",
      getToken: () => "tok-0",
      createSocket: () => {
        const s = new MockSocket();
        sockets.push(s);
        return s;
      },
      heartbeatIntervalMs: 60_000,
    });
    const store = new GameStore(transport);
    store.connect();
    sockets[0].emitOpen();
    await flush();
    sockets[0].emitServer({ type: "auth.ok", protocolVersion: 1, user: { id: "u0", username: "房主" } });

    // 1. 发起 addBot：pendingMetaOp 立即亮起，连点被拒且不再发第二条消息
    const p1 = store.addBot();
    expect(store.getState().pendingMetaOp).toEqual({ op: "addBot" });
    const dup = await store.addBot();
    expect(dup).toEqual({ ok: false, reason: "meta_in_flight" });

    const metaMsgs = sockets[0].sent.filter((m) => m.type === "room.meta");
    expect(metaMsgs).toHaveLength(1);
    const req1 = metaMsgs[0];
    if (req1.type !== "room.meta") throw new Error("unreachable");

    // 2. 服务端返回失败：清空 pendingMetaOp 并写入可读 error
    sockets[0].emitServer({ type: "meta.ack", reqId: req1.reqId, ok: false, reason: "no_bot_available" });
    const r1 = await p1;
    expect(r1).toEqual({ ok: false, reason: "no_bot_available" });
    expect(store.getState().pendingMetaOp).toBeNull();
    expect(store.getState().error?.reason).toBe("no_bot_available");

    // 3. 失败后立即可重试并成功，error 同步清零
    const p2 = store.addBot();
    expect(store.getState().pendingMetaOp).toEqual({ op: "addBot" });
    expect(store.getState().error).toBeNull();
    const req2 = sockets[0].sent.filter((m) => m.type === "room.meta")[1];
    if (req2.type !== "room.meta") throw new Error("unreachable");
    sockets[0].emitServer({ type: "meta.ack", reqId: req2.reqId, ok: true });
    const r2 = await p2;
    expect(r2).toEqual({ ok: true });
    expect(store.getState().pendingMetaOp).toBeNull();

    store.destroy();
  });

  it("sendEmote 仅在 playing 态通过旁路发送，收到 room.emote 更新瞬态 lastEmote", async () => {
    const sockets: MockSocket[] = [];
    const transport = new GameTransport({
      url: "wss://example.test/ws",
      getToken: () => "tok-em",
      createSocket: () => {
        const s = new MockSocket();
        sockets.push(s);
        return s;
      },
      heartbeatIntervalMs: 60_000,
    });
    const store = new GameStore(transport);
    store.connect();
    sockets[0].emitOpen();
    await flush();
    sockets[0].emitServer({ type: "auth.ok", protocolVersion: 1, user: { id: "u0", username: "林" } });

    const game = makeStartedState();
    const joinP = store.joinRoom("EM01XY");
    const j = sockets[0].sent.find((m) => m.type === "room.join")!;
    if (j.type !== "room.join") throw new Error("unreachable");
    sockets[0].emitServer({
      type: "room.sync",
      reqId: j.reqId,
      room: { id: "r-em", code: "EM01XY", status: "lobby", hostUserId: "u0", rulePack: "base", version: 1, hasBots: false },
      members: [{ seat: 0, userId: "u0", username: "林", ready: true, isBot: false, online: true }],
      version: 1,
      snapshot: projectView(game, 0),
      recentEvents: [],
    });
    await joinP;

    // 大厅态不可发送
    expect(store.sendEmote("boo")).toBe(false);

    // 切入 playing 后可立即旁路发送
    sockets[0].emitServer({
      type: "room.update",
      roomId: "r-em",
      status: "playing",
      version: game.version,
      snapshot: projectView(game, 0),
      events: [],
    });
    expect(store.sendEmote("boo")).toBe(true);
    expect(sockets[0].sent.at(-1)).toEqual({ type: "room.emote", emoteId: "boo" });

    // 收到服务端广播后写入 lastEmote
    sockets[0].emitServer({
      type: "room.emote",
      roomId: "r-em",
      seat: 1,
      emoteId: "shock",
      seq: 3,
      sentAt: 123456,
    });
    expect(store.getState().lastEmote).toEqual({
      seat: 1,
      emoteId: "shock",
      seq: 3,
      sentAt: 123456,
    });

    store.destroy();
  });
});
