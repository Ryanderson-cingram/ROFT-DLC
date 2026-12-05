import type { Action } from "@roft/engine";
import { EMOTE_IDS, type ClientEvent, type ClientMessage, type EmoteId, type ServerMessage, type StoredRoomEvent } from "./types.ts";

const EMOTE_ID_SET: ReadonlySet<string> = new Set(EMOTE_IDS);

export function isEmoteId(v: unknown): v is EmoteId {
  return typeof v === "string" && EMOTE_ID_SET.has(v);
}

/** 服务端保留的幂等键前缀：客户端不可使用，防伪造 AI 或系统超时键。 */
export const RESERVED_KEY_PREFIXES = ["bot:", "sys:"] as const;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isNonEmptyString = (v: unknown, maxLen = 128): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= maxLen;

/** 校验客户端提供的幂等键：非空、≤128 字符、且不占用服务端保留前缀（`bot:` / `sys:`）。 */
export function isClientIdempotencyKey(key: unknown): key is string {
  if (!isNonEmptyString(key, 128)) return false;
  return !RESERVED_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function serializeMessage(msg: ClientMessage | ServerMessage): string {
  return JSON.stringify(msg);
}

/**
 * 信任边界：解析客户端发来的原始 JSON 帧。
 * 只校验外层信封与基础字段形状，永不抛异常；引擎动作的深层规则校验交由 `@roft/engine`。
 */
export function parseClientMessage(raw: string): ClientMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.type !== "string") return null;

  switch (parsed.type) {
    case "auth": {
      if (!isNonEmptyString(parsed.token, 4096)) return null;
      if (parsed.reqId !== undefined && !isNonEmptyString(parsed.reqId)) return null;
      if (parsed.protocolVersion !== undefined && !Number.isInteger(parsed.protocolVersion)) return null;
      return {
        type: "auth",
        ...(parsed.reqId !== undefined ? { reqId: parsed.reqId } : {}),
        token: parsed.token,
        ...(parsed.protocolVersion !== undefined ? { protocolVersion: parsed.protocolVersion as number } : {}),
      };
    }

    case "room.join": {
      if (!isNonEmptyString(parsed.reqId) || !isNonEmptyString(parsed.roomCode, 32)) return null;
      return { type: "room.join", reqId: parsed.reqId, roomCode: parsed.roomCode.trim().toUpperCase() };
    }

    case "room.leave": {
      if (!isNonEmptyString(parsed.reqId)) return null;
      return { type: "room.leave", reqId: parsed.reqId };
    }

    case "room.action": {
      if (!isNonEmptyString(parsed.reqId)) return null;
      if (!isNonEmptyString(parsed.idempotencyKey)) return null;
      if (!Number.isInteger(parsed.expectedVersion) || (parsed.expectedVersion as number) < 0) return null;
      if (!isRecord(parsed.action) || typeof parsed.action.type !== "string") return null;
      return {
        type: "room.action",
        reqId: parsed.reqId,
        idempotencyKey: parsed.idempotencyKey,
        expectedVersion: parsed.expectedVersion as number,
        action: parsed.action as unknown as Action,
      };
    }

    case "room.meta": {
      if (!isNonEmptyString(parsed.reqId) || typeof parsed.op !== "string") return null;
      switch (parsed.op) {
        case "toggleReady":
          if (parsed.ready !== undefined && typeof parsed.ready !== "boolean") return null;
          return {
            type: "room.meta",
            reqId: parsed.reqId,
            op: "toggleReady",
            ...(parsed.ready !== undefined ? { ready: parsed.ready } : {}),
          };
        case "addBot":
          return { type: "room.meta", reqId: parsed.reqId, op: "addBot" };
        case "removeBot":
          if (!isNonEmptyString(parsed.userId)) return null;
          return { type: "room.meta", reqId: parsed.reqId, op: "removeBot", userId: parsed.userId };
        case "restartGame":
          if (!Number.isInteger(parsed.expectedVersion) || (parsed.expectedVersion as number) < 0) return null;
          return {
            type: "room.meta",
            reqId: parsed.reqId,
            op: "restartGame",
            expectedVersion: parsed.expectedVersion as number,
          };
        default:
          return null;
      }
    }

    case "room.events.fetch": {
      if (!isNonEmptyString(parsed.reqId)) return null;
      if (
        parsed.beforeSeq !== undefined &&
        (!Number.isInteger(parsed.beforeSeq) || (parsed.beforeSeq as number) < 1)
      ) {
        return null;
      }
      if (
        parsed.limit !== undefined &&
        (!Number.isInteger(parsed.limit) || (parsed.limit as number) < 1 || (parsed.limit as number) > 50)
      ) {
        return null;
      }
      return {
        type: "room.events.fetch",
        reqId: parsed.reqId,
        ...(parsed.beforeSeq !== undefined ? { beforeSeq: parsed.beforeSeq as number } : {}),
        ...(parsed.limit !== undefined ? { limit: parsed.limit as number } : {}),
      };
    }

    case "room.emote": {
      if (!isEmoteId(parsed.emoteId)) return null;
      return { type: "room.emote", emoteId: parsed.emoteId };
    }

    case "ping": {
      if (typeof parsed.ts !== "number" || !Number.isFinite(parsed.ts)) return null;
      return { type: "ping", ts: parsed.ts };
    }

    default:
      return null;
  }
}

/**
 * 事件视角投影：只保留 `public`，并仅当 `private.seat === seat` 时透出 `private.payload`。
 * 杜绝他人摸牌或洗牌审计信息通过长连接泄露。
 */
export function projectEventsForSeat(events: readonly StoredRoomEvent[], seat: number): ClientEvent[] {
  return events.map((ev) => ({
    seq: ev.seq,
    roomVersion: ev.roomVersion,
    type: ev.type,
    public: ev.public,
    ...(ev.private && ev.private.seat === seat ? { private: ev.private.payload } : {}),
  }));
}
