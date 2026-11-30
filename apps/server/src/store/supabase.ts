import { randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { ApplyResult, EngineEvent, GameState, RulePack } from "@roft/engine";
import type { RoomStatus, StoredRoomEvent } from "@roft/protocol";
import {
  ACHIEVEMENTS,
  evaluate,
  hourIn,
  mergePrior,
  sliceCurrentGame,
  tallyGame,
  type PlayerStats,
} from "@roft/stats";
import type {
  AuthUser,
  AuthVerifier,
  CommitActionInput,
  CommitActionResult,
  CreateRoomOptions,
  RoomRecord,
  RoomStore,
  StoredMember,
} from "../types.ts";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const KNOWN_ACHIEVEMENTS = new Set(ACHIEVEMENTS.map((a) => a.id));
const MAX_TALLY_EVENTS = 5000;

function newRoomCode(): string {
  const bytes = randomBytes(6);
  let out = "";
  for (let i = 0; i < 6; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

/** 使用现有 Supabase Auth 校验客户端 JWT（零迁移复用现有账号体系）。 */
export function createSupabaseAuthVerifier(supabaseUrl: string, serviceRoleKey: string): AuthVerifier {
  const svc = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return async (token: string): Promise<AuthUser | null> => {
    const { data, error } = await svc.auth.getUser(token);
    if (error || !data.user) return null;
    const { data: profile } = await svc
      .from("profiles")
      .select("username, is_bot")
      .eq("id", data.user.id)
      .maybeSingle();
    const username =
      (profile?.username as string | undefined) ||
      (typeof data.user.user_metadata?.username === "string" ? data.user.user_metadata.username : null) ||
      `玩家-${data.user.id.slice(0, 6)}`;
    return {
      id: data.user.id,
      username,
      isBot: Boolean(profile?.is_bot),
    };
  };
}

/**
 * 生产持久化适配器：直连现有 Supabase Postgres（表结构与 RPC 与 `supabase/migrations/0001..0010` 100% 兼容）。
 * 未来若切换为独立原生 PostgreSQL，只需新增 `PostgresRoomStore` 替换此类，网关与协议层零改动。
 */
export class SupabaseRoomStore implements RoomStore {
  private readonly svc: SupabaseClient;

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    this.svc = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async createRoom(host: AuthUser, opts: CreateRoomOptions = {}): Promise<RoomRecord> {
    const rulePack: RulePack = opts.rulePack === "gods" ? "gods" : "base";
    const config = {
      rulePack,
      skillDraft: "draft3" as const,
      ...(opts.engineConfig ? { engine: opts.engineConfig } : {}),
    };

    let room: { id: string; code: string } | null = null;
    for (let i = 0; i < 5 && !room; i++) {
      const { data, error } = await this.svc
        .from("rooms")
        .insert({ code: newRoomCode(), created_by: host.id, config })
        .select("id, code")
        .single();
      if (error && error.code !== "23505") throw new Error(`createRoom failed: ${error.message}`);
      room = data;
    }
    if (!room) throw new Error("code_exhausted");

    const { error: seatErr } = await this.svc
      .from("room_seats")
      .insert({ room_id: room.id, seat: 0, user_id: host.id });
    if (seatErr) throw new Error(`createRoom seat insert failed: ${seatErr.message}`);

    const state: GameState = {
      version: 0,
      phase: "lobby",
      seats: [{ userId: host.id }],
      config,
    };
    const { error: stateErr } = await this.svc
      .from("room_state_private")
      .insert({ room_id: room.id, state });
    if (stateErr) throw new Error(`createRoom state insert failed: ${stateErr.message}`);

    const loaded = await this.loadRoomById(room.id);
    if (!loaded) throw new Error("room_not_found");
    return loaded;
  }

  async loadRoomByCode(code: string): Promise<RoomRecord | null> {
    const { data } = await this.svc
      .from("rooms")
      .select("id")
      .eq("code", code.trim().toUpperCase())
      .maybeSingle();
    if (!data?.id) return null;
    return this.loadRoomById(data.id as string);
  }

  async loadRoomById(roomId: string): Promise<RoomRecord | null> {
    const [roomRes, privRes, seatsRes, eventsRes] = await Promise.all([
      this.svc.from("rooms").select("id, code, status, created_by, config, version").eq("id", roomId).maybeSingle(),
      this.svc.from("room_state_private").select("state").eq("room_id", roomId).maybeSingle(),
      this.svc.from("room_seats").select("seat, user_id, ready").eq("room_id", roomId).order("seat"),
      this.svc
        .from("room_events")
        .select("seq, room_version, type, public_payload, private_payload")
        .eq("room_id", roomId)
        .order("seq", { ascending: false })
        .limit(80),
    ]);
    if (!roomRes.data || !privRes.data) return null;

    const seatRows = (seatsRes.data ?? []) as { seat: number; user_id: string; ready: boolean }[];
    const userIds = seatRows.map((s) => s.user_id);
    const { data: profiles } = userIds.length
      ? await this.svc.from("profiles").select("id, username, is_bot").in("id", userIds)
      : { data: [] };
    const profileMap = new Map(
      ((profiles ?? []) as { id: string; username: string; is_bot: boolean }[]).map((p) => [p.id, p]),
    );

    const members: StoredMember[] = seatRows.map((s) => {
      const p = profileMap.get(s.user_id);
      return {
        seat: s.seat,
        userId: s.user_id,
        username: p?.username ?? `座位 ${s.seat + 1}`,
        ready: Boolean(s.ready),
        isBot: Boolean(p?.is_bot),
      };
    });

    const cfg = (roomRes.data.config ?? {}) as { rulePack?: RulePack; bots?: boolean };
    const recentEvents: StoredRoomEvent[] = ((eventsRes.data ?? []) as Array<{
      seq: number;
      room_version: number;
      type: string;
      public_payload: Record<string, unknown> | null;
      private_payload: Record<string, unknown> | null;
    }>)
      .reverse()
      .map((row) => ({
        seq: row.seq,
        roomVersion: row.room_version,
        type: row.type,
        public: row.public_payload ?? {},
        ...(extractPrivatePayload(row.private_payload)
          ? { private: extractPrivatePayload(row.private_payload)! }
          : {}),
      }));

    return {
      info: {
        id: roomRes.data.id as string,
        code: roomRes.data.code as string,
        status: roomRes.data.status as RoomStatus,
        hostUserId: roomRes.data.created_by as string,
        rulePack: cfg.rulePack === "gods" ? "gods" : "base",
        version: Number(roomRes.data.version ?? 0),
        hasBots: Boolean(cfg.bots || members.some((m) => m.isBot)),
      },
      members,
      state: privRes.data.state as GameState,
      recentEvents,
    };
  }

  async joinRoom(
    roomId: string,
    user: AuthUser,
  ): Promise<{ ok: true; seat: number; room: RoomRecord } | { ok: false; reason: string }> {
    const { data, error } = await this.svc.rpc("take_seat", { p_room: roomId, p_user: user.id });
    if (error) return { ok: false, reason: "apply_failed" };
    if (data?.error) return { ok: false, reason: String(data.error) };
    const room = await this.loadRoomById(roomId);
    if (!room) return { ok: false, reason: "room_not_found" };
    return { ok: true, seat: Number(data.seat), room };
  }

  async leaveRoom(
    roomId: string,
    actorUserId: string,
    targetUserId?: string,
  ): Promise<{ ok: true; deleted: boolean; room?: RoomRecord } | { ok: false; reason: string }> {
    const { data, error } = await this.svc.rpc("leave_seat", {
      p_room: roomId,
      p_actor: actorUserId,
      p_target: targetUserId ?? actorUserId,
    });
    if (error) return { ok: false, reason: "apply_failed" };
    if (data?.error) return { ok: false, reason: String(data.error) };
    const room = await this.loadRoomById(roomId);
    return room ? { ok: true, deleted: false, room } : { ok: true, deleted: true };
  }

  async toggleReady(
    roomId: string,
    userId: string,
    ready?: boolean,
  ): Promise<{ ok: true; room: RoomRecord } | { ok: false; reason: string }> {
    const { data: seat } = await this.svc
      .from("room_seats")
      .select("seat, ready")
      .eq("room_id", roomId)
      .eq("user_id", userId)
      .maybeSingle();
    if (!seat) return { ok: false, reason: "not_a_member" };

    const next = typeof ready === "boolean" ? ready : !seat.ready;
    const { error } = await this.svc
      .from("room_seats")
      .update({ ready: next })
      .eq("room_id", roomId)
      .eq("user_id", userId);
    if (error) return { ok: false, reason: "apply_failed" };
    const room = await this.loadRoomById(roomId);
    if (!room) return { ok: false, reason: "room_not_found" };
    return { ok: true, room };
  }

  async addBot(
    roomId: string,
    actorUserId: string,
  ): Promise<{ ok: true; seat: number; room: RoomRecord } | { ok: false; reason: string }> {
    const { data: seats } = await this.svc.from("room_seats").select("user_id").eq("room_id", roomId);
    const here = new Set((seats ?? []).map((s) => s.user_id as string));
    const { data: bots } = await this.svc.from("profiles").select("id").eq("is_bot", true).order("username");
    const free = (bots ?? []).map((b) => b.id as string).find((id) => !here.has(id));
    if (!free) return { ok: false, reason: "no_bot_available" };

    const { data, error } = await this.svc.rpc("take_seat", {
      p_room: roomId,
      p_user: free,
      p_actor: actorUserId,
    });
    if (error) return { ok: false, reason: "apply_failed" };
    if (data?.error) return { ok: false, reason: String(data.error) };
    const room = await this.loadRoomById(roomId);
    if (!room) return { ok: false, reason: "room_not_found" };
    return { ok: true, seat: Number(data.seat), room };
  }

  async restartRoom(
    roomId: string,
    actorUserId: string,
    expectedVersion: number,
  ): Promise<{ ok: true; room: RoomRecord } | { ok: false; reason: string; conflict?: true }> {
    const current = await this.loadRoomById(roomId);
    if (!current) return { ok: false, reason: "room_not_found" };
    if (current.info.status !== "finished") return { ok: false, reason: "game_not_finished" };

    const fresh: GameState = {
      version: 0,
      phase: "lobby",
      seats: [],
      config: current.state.config,
    };
    const { data, error } = await this.svc.rpc("restart_room", {
      p_room: roomId,
      p_expected_version: expectedVersion,
      p_actor: actorUserId,
      p_state: fresh,
    });
    if (error) return { ok: false, reason: "apply_failed" };
    if (!data) return { ok: false, conflict: true, reason: "version_conflict" };
    if (data.error) return { ok: false, reason: String(data.error) };
    const room = await this.loadRoomById(roomId);
    if (!room) return { ok: false, reason: "room_not_found" };
    return { ok: true, room };
  }

  async findIdempotentAction(roomId: string, idempotencyKey: string): Promise<{ version: number } | null> {
    const { data } = await this.svc
      .from("room_events")
      .select("room_version")
      .eq("room_id", roomId)
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();
    return data ? { version: Number(data.room_version) } : null;
  }

  async commitAction(req: CommitActionInput): Promise<CommitActionResult> {
    let stats: Awaited<ReturnType<typeof this.tallyFinishedGame>> | null = null;
    if (req.finishedResult) {
      try {
        stats = await this.tallyFinishedGame(req.roomId, req.finishedResult);
      } catch (e) {
        console.error("[SupabaseRoomStore] tallyFinishedGame failed:", e);
      }
    }

    const allEvents: EngineEvent[] = [...req.events, ...(stats?.events ?? [])];
    const { data: applied, error } = await this.svc.rpc("apply_room_action", {
      p_room: req.roomId,
      p_expected_version: req.expectedVersion,
      p_actor: req.actorUserId,
      p_state: req.state,
      p_events: allEvents,
      p_idempotency_key: req.idempotencyKey,
      p_new_status: req.newStatus,
      p_stats: stats?.rows ?? null,
    });
    if (error) return { ok: false, reason: "apply_failed" };
    if (!applied) return { ok: false, conflict: true, reason: "version_conflict" };

    const version = Number(applied.version);
    if (applied.idempotent) {
      return {
        ok: true,
        version,
        idempotent: true,
        status: req.newStatus ?? "playing",
        storedEvents: [],
      };
    }

    const endSeq = Number(applied.seq ?? 0);
    const startSeq = Math.max(0, endSeq - allEvents.length);
    const storedEvents: StoredRoomEvent[] = allEvents.map((ev, i) => ({
      seq: startSeq + i + 1,
      roomVersion: version,
      type: ev.type,
      public: ev.public ?? {},
      ...(ev.private ? { private: ev.private } : {}),
    }));

    return {
      ok: true,
      version,
      status: req.newStatus ?? "playing",
      storedEvents,
    };
  }

  async claimBotStep(roomId: string, version: number): Promise<number | null> {
    const { data, error } = await this.svc.rpc("claim_bot_step", {
      p_room: roomId,
      p_version: version,
    });
    if (error) return Number.POSITIVE_INFINITY;
    return data === null ? null : Number(data);
  }

  async loadEventsPage(
    roomId: string,
    opts: { beforeSeq?: number; limit: number },
  ): Promise<{ events: StoredRoomEvent[]; hasMore: boolean }> {
    const limit = Math.max(1, Math.min(50, Math.floor(opts.limit)));
    let query = this.svc
      .from("room_events")
      .select("seq, room_version, type, public_payload, private_payload")
      .eq("room_id", roomId)
      .order("seq", { ascending: false })
      .limit(limit + 1);
    if (typeof opts.beforeSeq === "number" && Number.isSafeInteger(opts.beforeSeq)) {
      query = query.lt("seq", opts.beforeSeq);
    }
    const { data, error } = await query;
    if (error || !data) return { events: [], hasMore: false };

    const rows = data as Array<{
      seq: number;
      room_version: number;
      type: string;
      public_payload: Record<string, unknown> | null;
      private_payload: Record<string, unknown> | null;
    }>;
    const hasMore = rows.length > limit;
    const events: StoredRoomEvent[] = rows
      .slice(0, limit)
      .reverse()
      .map((row) => ({
        seq: row.seq,
        roomVersion: row.room_version,
        type: row.type,
        public: row.public_payload ?? {},
        ...(extractPrivatePayload(row.private_payload)
          ? { private: extractPrivatePayload(row.private_payload)! }
          : {}),
      }));
    return { events, hasMore };
  }

  private async tallyFinishedGame(roomId: string, result: ApplyResult) {
    const seats = result.state.seats ?? [];
    const userIds = seats.map((s) => s.userId).filter(Boolean);
    if (userIds.length === 0) return { rows: [], events: [] as EngineEvent[] };

    const { data: people } = await this.svc.from("profiles").select("id, is_bot").in("id", userIds);
    const humans = new Set(
      ((people ?? []) as { id: string; is_bot: boolean }[]).filter((p) => p.is_bot === false).map((p) => p.id),
    );
    if (!userIds.every((id) => humans.has(id))) return { rows: [], events: [] as EngineEvent[] };

    const { data: stored, error } = await this.svc
      .from("room_events")
      .select("type, public_payload")
      .eq("room_id", roomId)
      .order("seq", { ascending: true })
      .limit(MAX_TALLY_EVENTS);
    if (error) throw error;

    const history: EngineEvent[] = (stored ?? []).map((r) => ({
      type: r.type as string,
      public: (r.public_payload ?? {}) as Record<string, unknown>,
    }));
    const events = sliceCurrentGame([...history, ...result.events]);
    const tallied = tallyGame(events, result.state, hourIn(new Date()));

    const [priorRes, ownedRes] = await Promise.all([
      this.svc.from("player_stats").select("user_id, stats").in("user_id", userIds),
      this.svc.from("player_achievements").select("user_id, achievement_id").in("user_id", userIds),
    ]);
    if (priorRes.error) throw priorRes.error;
    if (ownedRes.error) throw ownedRes.error;

    const priorOf = new Map<string, Partial<PlayerStats>>(
      (priorRes.data ?? []).map((r) => [r.user_id as string, (r.stats ?? {}) as Partial<PlayerStats>]),
    );
    const ownedOf = new Map<string, Set<string>>();
    for (const r of ownedRes.data ?? []) {
      const set = ownedOf.get(r.user_id as string) ?? new Set<string>();
      set.add(r.achievement_id as string);
      ownedOf.set(r.user_id as string, set);
    }

    const rows = [];
    const eventsOut: EngineEvent[] = [];
    const board = result.state.board;
    for (const [seat, { delta, flags }] of tallied) {
      const userId = seats[seat]?.userId;
      if (!userId) continue;
      const next = mergePrior(priorOf.get(userId) ?? {}, delta, flags.won);
      const owned = ownedOf.get(userId) ?? new Set<string>();
      const unlocked = evaluate(next, flags, owned).filter((id) => KNOWN_ACHIEVEMENTS.has(id));
      rows.push({
        userId,
        stats: next,
        unlocked,
        recent: {
          won: delta.draws > 0 ? null : flags.won,
          skillId: board?.skills[seat] ?? null,
          turns: delta.turns,
          handLeft: board?.hands[seat]?.length ?? 0,
        },
      });
      if (unlocked.length > 0) {
        eventsOut.push({ type: "achievementUnlocked", public: { seat, ids: unlocked } });
      }
    }
    return { rows, events: eventsOut };
  }
}

function extractPrivatePayload(
  raw: Record<string, unknown> | null,
): { seat: number; payload: Record<string, unknown> } | null {
  if (!raw) return null;
  const candidate = ("private" in raw ? raw.private : raw) as unknown;
  if (
    typeof candidate === "object" &&
    candidate !== null &&
    typeof (candidate as Record<string, unknown>).seat === "number" &&
    typeof (candidate as Record<string, unknown>).payload === "object" &&
    (candidate as Record<string, unknown>).payload !== null
  ) {
    return candidate as { seat: number; payload: Record<string, unknown> };
  }
  return null;
}
