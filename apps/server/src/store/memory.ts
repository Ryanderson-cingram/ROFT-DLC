import { randomBytes, randomUUID } from "node:crypto";
import type { GameState, RulePack } from "@roft/engine";
import type { RoomStatus, StoredRoomEvent } from "@roft/protocol";
import { hourIn, sliceCurrentGame, tallyGame } from "@roft/stats";
import type {
  AuthUser,
  CommitActionInput,
  CommitActionResult,
  CreateRoomOptions,
  RoomRecord,
  RoomStore,
  StoredMember,
} from "../types.ts";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function newRoomCode(): string {
  const bytes = randomBytes(6);
  let out = "";
  for (let i = 0; i < 6; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

const DEFAULT_BOTS: AuthUser[] = [
  { id: "00000000-0000-4000-8000-000000000b01", username: "墨影·AI", isBot: true },
  { id: "00000000-0000-4000-8000-000000000b02", username: "青霜·AI", isBot: true },
  { id: "00000000-0000-4000-8000-000000000b03", username: "赤霄·AI", isBot: true },
  { id: "00000000-0000-4000-8000-000000000b04", username: "玄冥·AI", isBot: true },
];

interface InternalRoom {
  id: string;
  code: string;
  status: RoomStatus;
  hostUserId: string;
  rulePack: RulePack;
  version: number;
  hasBots: boolean;
  members: StoredMember[];
  state: GameState;
  events: StoredRoomEvent[];
  seq: number;
  idempotency: Map<string, number>;
  botClaimedVersion: number;
  botCalls: number;
}

function cloneRecord(r: InternalRoom): RoomRecord {
  return {
    info: {
      id: r.id,
      code: r.code,
      status: r.status,
      hostUserId: r.hostUserId,
      rulePack: r.rulePack,
      version: r.version,
      hasBots: r.hasBots,
    },
    members: r.members.map((m) => ({ ...m })),
    state: structuredClone(r.state),
    recentEvents: r.events.slice(-80).map((e) => structuredClone(e)),
  };
}

/**
 * 进程内内存存储实现：严格复刻 `0010_bots.sql` 与 `0006_stats_and_achievements.sql` 的
 * 事务语义（CAS、幂等、座位压缩、房主移交、全离删房、终局统计）。
 */
export class MemoryRoomStore implements RoomStore {
  private readonly roomsById = new Map<string, InternalRoom>();
  private readonly idByCode = new Map<string, string>();
  private readonly bots: AuthUser[];
  /** 可选供测试读取：每场终局计算出的统计结果。 */
  readonly talliedGames: Array<{ roomId: string; seats: number }> = [];

  constructor(opts: { bots?: AuthUser[] } = {}) {
    this.bots = opts.bots ?? DEFAULT_BOTS;
  }

  async createRoom(host: AuthUser, opts: CreateRoomOptions = {}): Promise<RoomRecord> {
    const rulePack: RulePack = opts.rulePack === "gods" ? "gods" : "base";
    let code = newRoomCode();
    while (this.idByCode.has(code)) code = newRoomCode();
    const id = randomUUID();
    const state: GameState = {
      version: 0,
      phase: "lobby",
      seats: [{ userId: host.id }],
      config: {
        rulePack,
        skillDraft: "draft3",
        ...(opts.engineConfig ? { engine: opts.engineConfig } : {}),
      },
    };
    const room: InternalRoom = {
      id,
      code,
      status: "lobby",
      hostUserId: host.id,
      rulePack,
      version: 0,
      hasBots: false,
      members: [{ seat: 0, userId: host.id, username: host.username, ready: false, isBot: false }],
      state,
      events: [],
      seq: 0,
      idempotency: new Map(),
      botClaimedVersion: -1,
      botCalls: 0,
    };
    this.roomsById.set(id, room);
    this.idByCode.set(code, id);
    return cloneRecord(room);
  }

  async loadRoomByCode(code: string): Promise<RoomRecord | null> {
    const id = this.idByCode.get(code.trim().toUpperCase());
    return id ? this.loadRoomById(id) : null;
  }

  async loadRoomById(roomId: string): Promise<RoomRecord | null> {
    const room = this.roomsById.get(roomId);
    return room ? cloneRecord(room) : null;
  }

  async joinRoom(
    roomId: string,
    user: AuthUser,
  ): Promise<{ ok: true; seat: number; room: RoomRecord } | { ok: false; reason: string }> {
    const room = this.roomsById.get(roomId);
    if (!room) return { ok: false, reason: "room_not_found" };

    const existing = room.members.find((m) => m.userId === user.id);
    if (existing) {
      if (user.username && !existing.isBot) existing.username = user.username;
      return { ok: true, seat: existing.seat, room: cloneRecord(room) };
    }
    if (room.status !== "lobby") return { ok: false, reason: "already_started" };
    if (room.members.length >= 4) return { ok: false, reason: "room_full" };

    const seat = room.members.length;
    const isBot = !!user.isBot;
    room.members.push({ seat, userId: user.id, username: user.username, ready: isBot, isBot });
    if (isBot) room.hasBots = true;
    room.version += 1;
    this.resyncLobbySeats(room);
    return { ok: true, seat, room: cloneRecord(room) };
  }

  async leaveRoom(
    roomId: string,
    actorUserId: string,
    targetUserId?: string,
  ): Promise<{ ok: true; deleted: boolean; room?: RoomRecord } | { ok: false; reason: string }> {
    const room = this.roomsById.get(roomId);
    if (!room) return { ok: true, deleted: true };

    const target = targetUserId ?? actorUserId;
    if (target === actorUserId) {
      if (room.status === "playing") return { ok: false, reason: "game_in_progress" };
    } else {
      if (room.hostUserId !== actorUserId) return { ok: false, reason: "not_the_host" };
      if (room.status !== "lobby") return { ok: false, reason: "not_in_lobby" };
      const targetMember = room.members.find((m) => m.userId === target);
      if (!targetMember) return { ok: true, deleted: false, room: cloneRecord(room) };
      if (!targetMember.isBot) return { ok: false, reason: "not_a_bot" };
    }

    const idx = room.members.findIndex((m) => m.userId === target);
    if (idx === -1) return { ok: true, deleted: false, room: cloneRecord(room) };
    room.members.splice(idx, 1);

    const heir = room.members
      .filter((m) => !m.isBot)
      .sort((a, b) => a.seat - b.seat)[0];
    if (!heir) {
      this.roomsById.delete(room.id);
      this.idByCode.delete(room.code);
      return { ok: true, deleted: true };
    }

    if (!room.members.some((m) => m.userId === room.hostUserId && !m.isBot)) {
      room.hostUserId = heir.userId;
    }

    if (room.status === "lobby") {
      room.version += 1;
      this.resyncLobbySeats(room);
    }
    return { ok: true, deleted: false, room: cloneRecord(room) };
  }

  async toggleReady(
    roomId: string,
    userId: string,
    ready?: boolean,
  ): Promise<{ ok: true; room: RoomRecord } | { ok: false; reason: string }> {
    const room = this.roomsById.get(roomId);
    if (!room) return { ok: false, reason: "room_not_found" };
    const member = room.members.find((m) => m.userId === userId);
    if (!member) return { ok: false, reason: "not_a_member" };
    if (room.status !== "lobby") return { ok: false, reason: "not_in_lobby" };
    member.ready = typeof ready === "boolean" ? ready : !member.ready;
    return { ok: true, room: cloneRecord(room) };
  }

  async addBot(
    roomId: string,
    actorUserId: string,
  ): Promise<{ ok: true; seat: number; room: RoomRecord } | { ok: false; reason: string }> {
    const room = this.roomsById.get(roomId);
    if (!room) return { ok: false, reason: "room_not_found" };
    if (!room.members.some((m) => m.userId === actorUserId)) {
      return { ok: false, reason: "not_a_member" };
    }
    if (room.status !== "lobby") return { ok: false, reason: "already_started" };
    if (room.members.length >= 4) return { ok: false, reason: "room_full" };

    const occupied = new Set(room.members.map((m) => m.userId));
    const free = this.bots.find((b) => !occupied.has(b.id));
    if (!free) return { ok: false, reason: "no_bot_available" };

    return this.joinRoom(roomId, free);
  }

  async restartRoom(
    roomId: string,
    actorUserId: string,
    expectedVersion: number,
  ): Promise<{ ok: true; room: RoomRecord } | { ok: false; reason: string; conflict?: true }> {
    const room = this.roomsById.get(roomId);
    if (!room) return { ok: false, reason: "room_not_found" };
    if (!room.members.some((m) => m.userId === actorUserId)) {
      return { ok: false, reason: "not_a_member" };
    }
    if (room.status !== "finished") return { ok: false, reason: "game_not_finished" };
    if (room.version !== expectedVersion) {
      return { ok: false, conflict: true, reason: "version_conflict" };
    }

    room.version += 1;
    room.status = "lobby";
    room.events = [];
    room.seq = 0;
    room.idempotency.clear();
    room.botClaimedVersion = -1;
    room.botCalls = 0;
    for (const m of room.members) m.ready = m.isBot;
    room.state = {
      version: room.version,
      phase: "lobby",
      seats: [],
      config: room.state.config,
    };
    this.resyncLobbySeats(room);
    return { ok: true, room: cloneRecord(room) };
  }

  async findIdempotentAction(roomId: string, idempotencyKey: string): Promise<{ version: number } | null> {
    const room = this.roomsById.get(roomId);
    if (!room) return null;
    const version = room.idempotency.get(idempotencyKey);
    return version === undefined ? null : { version };
  }

  async commitAction(req: CommitActionInput): Promise<CommitActionResult> {
    const room = this.roomsById.get(req.roomId);
    if (!room) return { ok: false, reason: "room_not_found" };

    const existingVersion = room.idempotency.get(req.idempotencyKey);
    if (existingVersion !== undefined) {
      return {
        ok: true,
        version: existingVersion,
        idempotent: true,
        status: room.status,
        storedEvents: [],
      };
    }

    if (room.version !== req.expectedVersion) {
      return { ok: false, conflict: true, reason: "version_conflict" };
    }

    const nextVersion = req.expectedVersion + 1;
    const nextStatus: RoomStatus = req.newStatus ?? room.status;
    const storedEvents: StoredRoomEvent[] = [];

    for (const ev of req.events) {
      room.seq += 1;
      const item: StoredRoomEvent = {
        seq: room.seq,
        roomVersion: nextVersion,
        type: ev.type,
        public: ev.public ?? {},
        ...(ev.private ? { private: ev.private } : {}),
      };
      room.events.push(item);
      storedEvents.push(structuredClone(item));
    }

    room.version = nextVersion;
    room.status = nextStatus;
    room.state = structuredClone({ ...req.state, version: nextVersion });
    room.idempotency.set(req.idempotencyKey, nextVersion);

    if (req.finishedResult && !room.members.some((m) => m.isBot)) {
      try {
        const allEvents = sliceCurrentGame(
          room.events.map((e) => ({ type: e.type, public: e.public })),
        );
        const tallied = tallyGame(allEvents, room.state, hourIn(new Date()));
        this.talliedGames.push({ roomId: room.id, seats: tallied.size });
      } catch {
        // 统计是派生数据，永不阻塞终局收口
      }
    }

    return {
      ok: true,
      version: nextVersion,
      status: nextStatus,
      storedEvents,
    };
  }

  async claimBotStep(roomId: string, version: number): Promise<number | null> {
    const room = this.roomsById.get(roomId);
    if (!room) return null;
    if (room.botClaimedVersion >= version) return null;
    room.botClaimedVersion = version;
    room.botCalls += 1;
    return room.botCalls;
  }

  async loadEventsPage(
    roomId: string,
    opts: { beforeSeq?: number; limit: number },
  ): Promise<{ events: StoredRoomEvent[]; hasMore: boolean }> {
    const room = this.roomsById.get(roomId);
    if (!room) return { events: [], hasMore: false };
    const limit = Math.max(1, Math.min(50, Math.floor(opts.limit)));
    const filtered =
      typeof opts.beforeSeq === "number"
        ? room.events.filter((e) => e.seq < opts.beforeSeq!)
        : room.events;
    const hasMore = filtered.length > limit;
    const slice = filtered.slice(-limit).map((e) => structuredClone(e));
    return { events: slice, hasMore };
  }

  private resyncLobbySeats(room: InternalRoom): void {
    room.members.sort((a, b) => a.seat - b.seat);
    room.members.forEach((m, idx) => {
      m.seat = idx;
    });
    room.state = {
      ...room.state,
      version: room.version,
      seats: room.members.map((m) => ({ userId: m.userId })),
    };
  }
}
