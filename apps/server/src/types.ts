import type { ApplyResult, DeepPartial, EngineConfig, EngineEvent, GameState, RulePack } from "@roft/engine";
import type { RoomInfo, RoomMember, RoomStatus, StoredRoomEvent } from "@roft/protocol";

export interface AuthUser {
  id: string;
  username: string;
  isBot?: boolean;
}

export type AuthVerifier = (token: string) => Promise<AuthUser | null>;

export type StoredMember = Omit<RoomMember, "online">;

export interface RoomRecord {
  info: RoomInfo;
  members: StoredMember[];
  state: GameState;
  recentEvents: StoredRoomEvent[];
}

export interface CreateRoomOptions {
  rulePack?: RulePack;
  engineConfig?: DeepPartial<EngineConfig>;
}

export interface CommitActionInput {
  roomId: string;
  actorUserId: string;
  expectedVersion: number;
  idempotencyKey: string;
  state: GameState;
  events: EngineEvent[];
  newStatus: RoomStatus | null;
  finishedResult?: ApplyResult;
}

export type CommitActionResult =
  | {
      ok: true;
      version: number;
      idempotent?: true;
      status: RoomStatus;
      storedEvents: StoredRoomEvent[];
    }
  | { ok: false; conflict?: true; reason: string };

/**
 * 房间与对局持久化抽象层。
 *
 * 将长连接网关与底层数据库彻底解耦：
 * - `MemoryRoomStore`：本地开发与秒级集成测试；
 * - `SupabaseRoomStore`：零迁移复用现有 Supabase Postgres 表与事务 RPC；
 * - 未来切原生 PostgreSQL / 国内云只需新增一个实现，网关与协议零改动。
 */
export interface RoomStore {
  createRoom(host: AuthUser, opts?: CreateRoomOptions): Promise<RoomRecord>;
  loadRoomByCode(code: string): Promise<RoomRecord | null>;
  loadRoomById(roomId: string): Promise<RoomRecord | null>;

  joinRoom(
    roomId: string,
    user: AuthUser,
  ): Promise<{ ok: true; seat: number; room: RoomRecord } | { ok: false; reason: string }>;

  leaveRoom(
    roomId: string,
    actorUserId: string,
    targetUserId?: string,
  ): Promise<{ ok: true; deleted: boolean; room?: RoomRecord } | { ok: false; reason: string }>;

  toggleReady(
    roomId: string,
    userId: string,
    ready?: boolean,
  ): Promise<{ ok: true; room: RoomRecord } | { ok: false; reason: string }>;

  addBot(
    roomId: string,
    actorUserId: string,
  ): Promise<{ ok: true; seat: number; room: RoomRecord } | { ok: false; reason: string }>;

  restartRoom(
    roomId: string,
    actorUserId: string,
    expectedVersion: number,
  ): Promise<{ ok: true; room: RoomRecord } | { ok: false; reason: string; conflict?: true }>;

  /** 幂等预检查：必须在跑引擎之前调用，避免重放被推进后的状态误拒。 */
  findIdempotentAction(roomId: string, idempotencyKey: string): Promise<{ version: number } | null>;

  /** 原子提交：CAS 乐观锁 + state + events + status + 终局统计。 */
  commitAction(req: CommitActionInput): Promise<CommitActionResult>;

  /** Bot 按步认领：同版本只允许单次调用模型，返回本局累计调用次数，冲突返回 null。 */
  claimBotStep(roomId: string, version: number): Promise<number | null>;

  /** 分页读取更早的房间事件（按 `seq` 升序返回，`beforeSeq` 不传时取最新一页）。 */
  loadEventsPage(
    roomId: string,
    opts: { beforeSeq?: number; limit: number },
  ): Promise<{ events: StoredRoomEvent[]; hasMore: boolean }>;
}

export interface BotRuntimeOptions {
  /** 是否开启 AI 决策调用外部 LLM；缺省或未配 apiKey 时直接走引擎确定性兜底。 */
  apiKey?: string;
  model?: string;
  maxCallsPerRoom?: number;
  /** 可选自定义模型回调（便于单测注入确定性策略）。 */
  askModel?: (
    view: Parameters<typeof import("@roft/bot").askDeepSeek>[0],
    options: Parameters<typeof import("@roft/bot").askDeepSeek>[1],
    budgetMs: number,
    nameOf: (seat: number) => string,
  ) => Promise<import("@roft/engine").Action | null>;
}
