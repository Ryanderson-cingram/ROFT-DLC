import { describe, expect, it } from "vitest";
import {
  EMOTE_IDS,
  isClientIdempotencyKey,
  isEmoteId,
  parseClientMessage,
  projectEventsForSeat,
  serializeMessage,
  type StoredRoomEvent,
} from "../src/index.ts";

describe("protocol codec", () => {
  it("规范化 room.join 房间码为大写并去掉前后空格", () => {
    const msg = parseClientMessage(JSON.stringify({ type: "room.join", reqId: "r1", roomCode: " ab23cd " }));
    expect(msg).toEqual({ type: "room.join", reqId: "r1", roomCode: "AB23CD" });
  });

  it("拒绝非法 JSON 与未知消息类型，永不抛异常", () => {
    expect(parseClientMessage("{broken")).toBeNull();
    expect(parseClientMessage(JSON.stringify({ type: "unknown" }))).toBeNull();
    expect(parseClientMessage(JSON.stringify({ type: "room.action", reqId: "r1", idempotencyKey: "k", expectedVersion: -1, action: { type: "drawCard" } }))).toBeNull();
    expect(parseClientMessage(JSON.stringify({ type: "ping", ts: "now" }))).toBeNull();
  });

  it("保留前缀 bot: / sys: 不允许作为客户端幂等键", () => {
    expect(isClientIdempotencyKey("550e8400-e29b-41d4-a716-446655440000")).toBe(true);
    expect(isClientIdempotencyKey("bot:room1:1:0")).toBe(false);
    expect(isClientIdempotencyKey("sys:timeout:room1:1")).toBe(false);
    expect(isClientIdempotencyKey("")).toBe(false);
  });

  it("projectEventsForSeat 严格隔离私有载荷，不向其他座位泄露手牌/摸牌明细", () => {
    const stored: StoredRoomEvent[] = [
      {
        seq: 1,
        roomVersion: 2,
        type: "cardsDrawn",
        public: { seat: 1, count: 2 },
        private: { seat: 1, payload: { cards: [{ id: "R5#1", color: "R", face: "5" }] } },
      },
      {
        seq: 2,
        roomVersion: 2,
        type: "cardPlayed",
        public: { seat: 0, cards: [{ id: "R7#0", color: "R", face: "7" }] },
      },
    ];

    const seat0 = projectEventsForSeat(stored, 0);
    expect(seat0[0].private).toBeUndefined();
    expect(seat0[0].public).toEqual({ seat: 1, count: 2 });

    const seat1 = projectEventsForSeat(stored, 1);
    expect(seat1[0].private).toEqual({ cards: [{ id: "R5#1", color: "R", face: "5" }] });
    expect(seat1[1].private).toBeUndefined();
  });

  it("serializeMessage 与 parseClientMessage 往返一致", () => {
    const raw = serializeMessage({ type: "ping", ts: 12345 });
    expect(parseClientMessage(raw)).toEqual({ type: "ping", ts: 12345 });
  });

  it("room.emote 仅放行白名单 4 个预设表情，拦截未知或任意文本", () => {
    expect(EMOTE_IDS).toEqual(["nice", "smug", "shock", "boo"]);
    for (const id of EMOTE_IDS) {
      expect(isEmoteId(id)).toBe(true);
      const raw = serializeMessage({ type: "room.emote", emoteId: id });
      expect(parseClientMessage(raw)).toEqual({ type: "room.emote", emoteId: id });
    }
    expect(isEmoteId("cry")).toBe(false);
    expect(parseClientMessage(JSON.stringify({ type: "room.emote", emoteId: "custom_spam" }))).toBeNull();
    expect(parseClientMessage(JSON.stringify({ type: "room.emote", emoteId: 123 }))).toBeNull();
  });
});
