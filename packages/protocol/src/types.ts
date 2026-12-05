import type { Action, ClientSnapshot, RulePack } from "@roft/engine";

/** 当前长连接协议版本号（握手校验与向前演进用）。 */
export const PROTOCOL_VERSION = 1 as const;

export type RoomStatus = "lobby" | "playing" | "finished";

/** 预设对局快捷表情白名单（单一真源，跨端协议与服务端限流共用）。 */
export const EMOTE_IDS = ["nice", "smug", "shock", "boo"] as const;
export type EmoteId = (typeof EMOTE_IDS)[number];

export interface RoomMember {
  seat: number;
  userId: string;
  username: string;
  ready: boolean;
  isBot: boolean;
  online: boolean;
}

export interface RoomInfo {
  id: string;
  code: string;
  status: RoomStatus;
  hostUserId: string;
  rulePack: RulePack;
  version: number;
  hasBots: boolean;
}

/**
 * 面向单个座位的脱敏事件（用于前端动效演出与行动记录）。
 *
 * 隐私边界：
 * - `audit` 永不下发；
 * - 只有命中当前座位的 `private.payload` 才会进入 `private`，他人的私有载荷绝不透出。
 */
export interface ClientEvent {
  seq: number;
  roomVersion: number;
  type: string;
  public: Record<string, unknown>;
  private?: Record<string, unknown>;
}

/** 服务端持久化的事件形态（供 `projectEventsForSeat` 投影）。 */
export interface StoredRoomEvent {
  seq: number;
  roomVersion: number;
  type: string;
  public: Record<string, unknown>;
  private?: { seat: number; payload: Record<string, unknown> };
}

/** 房间层元操作（与引擎 `Action` 严格分离，见旧 spec & `toggle-ready` 原则）。 */
export type RoomMetaOp =
  | { op: "toggleReady"; ready?: boolean }
  | { op: "addBot" }
  | { op: "removeBot"; userId: string }
  | { op: "restartGame"; expectedVersion: number };

// ────────────────────────────────────── Client → Server

export type ClientMessage =
  | { type: "auth"; reqId?: string; token: string; protocolVersion?: number }
  | { type: "room.join"; reqId: string; roomCode: string }
  | { type: "room.leave"; reqId: string }
  | {
      type: "room.action";
      reqId: string;
      idempotencyKey: string;
      expectedVersion: number;
      action: Action;
    }
  | ({ type: "room.meta"; reqId: string } & RoomMetaOp)
  | { type: "room.events.fetch"; reqId: string; beforeSeq?: number; limit?: number }
  | { type: "room.emote"; emoteId: EmoteId }
  | { type: "ping"; ts: number };

// ────────────────────────────────────── Server → Client

export type ActionAckErrorCode =
  | "REJECTED"
  | "VERSION_CONFLICT"
  | "FORBIDDEN"
  | "BAD_REQUEST"
  | "INTERNAL";

export type ServerMessage =
  | { type: "auth.ok"; reqId?: string; protocolVersion: number; user: { id: string; username: string } }
  | { type: "auth.error"; reqId?: string; reason: string }
  | {
      type: "room.sync";
      reqId?: string;
      room: RoomInfo;
      members: RoomMember[];
      version: number;
      snapshot: ClientSnapshot;
      recentEvents: ClientEvent[];
    }
  | {
      type: "room.update";
      roomId: string;
      status: RoomStatus;
      version: number;
      snapshot: ClientSnapshot;
      events: ClientEvent[];
    }
  | {
      type: "room.events.page";
      reqId: string;
      roomId: string;
      events: ClientEvent[];
      hasMore: boolean;
    }
  | { type: "room.members"; roomId: string; room: RoomInfo; members: RoomMember[] }
  | { type: "room.presence"; roomId: string; onlineUserIds: string[] }
  | { type: "room.emote"; roomId: string; seat: number; emoteId: EmoteId; seq: number; sentAt: number }
  | { type: "room.closed"; roomId: string; reason: string }
  | { type: "action.ack"; reqId: string; ok: true; version: number; idempotent?: true }
  | { type: "action.ack"; reqId: string; ok: false; code: ActionAckErrorCode; reason: string }
  | { type: "meta.ack"; reqId: string; ok: true; version?: number }
  | { type: "meta.ack"; reqId: string; ok: false; reason: string }
  | { type: "error"; reqId?: string; code: string; reason: string }
  | { type: "pong"; ts: number; serverTime: number };
