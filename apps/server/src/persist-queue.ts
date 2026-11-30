import type { CommitActionInput, CommitActionResult } from "./types.ts";

export interface PersistFailure {
  job: CommitActionInput;
  reason: string;
  conflict?: boolean;
}

export interface RoomPersistQueueOptions {
  /** 单条落库执行器（严格按 FIFO 顺序串行调用）。 */
  commit: (job: CommitActionInput) => Promise<CommitActionResult>;
  /** 瞬时错误退避重试间隔（毫秒）；幂等键保证重试零副作用。 */
  retryDelaysMs?: readonly number[];
  /** 单条成功落库后回调（用于更新持久化水位 `persistedVersion` / `persistedSeq`）。 */
  onCommitted?: (job: CommitActionInput, result: Extract<CommitActionResult, { ok: true }>) => void;
  /** 重试耗尽或遇到 CAS 冲突等不可恢复异常时触发（由 RoomActor 回源重同步自愈）。 */
  onUnrecoverableError?: (failure: PersistFailure) => void | Promise<void>;
}

const DEFAULT_RETRY_DELAYS_MS = [120, 400, 1200] as const;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 房间级串行 Write-Behind 持久化队列（游戏权威服热态/持久化解耦核心）。
 *
 * 语义保证：
 * 1. **严格 FIFO 顺序**：同一房间的 `version = v, v+1, v+2...` 严格按序提交，绝不乱序触发 CAS 冲突；
 * 2. **瞬时故障自动重试**：借助 `idempotencyKey` 幂等保障，网络抖动/超时安全重放零副作用；
 * 3. **屏障可等待（Flush Barrier）**：终局结算、成员变更、重开、空房回收与优雅停服前 `await flush()` 保证零丢步；
 * 4. **不可恢复故障自愈钩子**：遇到冲突或重试耗尽时清空脏队列并通知上层回源重同步。
 */
export class RoomPersistQueue {
  private readonly commit: RoomPersistQueueOptions["commit"];
  private readonly retryDelaysMs: readonly number[];
  private readonly onCommitted?: RoomPersistQueueOptions["onCommitted"];
  private readonly onUnrecoverableError?: RoomPersistQueueOptions["onUnrecoverableError"];

  private readonly queue: CommitActionInput[] = [];
  private running = false;
  private generation = 0;
  private idleWaiters: Array<(ok: boolean) => void> = [];

  constructor(opts: RoomPersistQueueOptions) {
    this.commit = opts.commit;
    this.retryDelaysMs = opts.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    this.onCommitted = opts.onCommitted;
    this.onUnrecoverableError = opts.onUnrecoverableError;
  }

  /** 当前尚未完成落库的待写任务数（含正在执行中的 1 条）。 */
  get pendingCount(): number {
    return this.queue.length + (this.running ? 1 : 0);
  }

  /** 追加一条待持久化动作并立即异步排空队列。 */
  enqueue(job: CommitActionInput): void {
    this.queue.push(job);
    if (!this.running) {
      this.running = true;
      void this.pump();
    }
  }

  /** 等待当前已入队的所有持久化任务落盘完成；全部成功返回 `true`，发生不可恢复错误返回 `false`。 */
  flush(): Promise<boolean> {
    if (!this.running && this.queue.length === 0) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  /** 清空待写队列并递增代次（用于重开局或回源重同步后作废旧代次重试）。 */
  reset(): void {
    this.generation += 1;
    this.queue.length = 0;
    this.resolveWaiters(true);
  }

  private async pump(): Promise<void> {
    let batchOk = true;
    const startGen = this.generation;

    while (this.queue.length > 0 && this.generation === startGen) {
      const job = this.queue.shift()!;
      const outcome = await this.commitWithRetry(job, startGen);
      if (this.generation !== startGen) {
        // 已被 reset 接管，直接安静退出
        break;
      }
      if (outcome.ok) {
        this.onCommitted?.(job, outcome.result);
        continue;
      }

      // 不可恢复失败：丢弃后续基于失真状态的待写项，交由上层回源重同步
      batchOk = false;
      this.queue.length = 0;
      try {
        await this.onUnrecoverableError?.({
          job,
          reason: outcome.reason,
          ...(outcome.conflict ? { conflict: true } : {}),
        });
      } catch (err) {
        console.error("[RoomPersistQueue] onUnrecoverableError handler failed:", err);
      }
      break;
    }

    this.running = false;
    this.resolveWaiters(batchOk);

    // 若在回调期间又有新任务入队，继续排空
    if (this.queue.length > 0 && !this.running) {
      this.running = true;
      void this.pump();
    }
  }

  private async commitWithRetry(
    job: CommitActionInput,
    gen: number,
  ): Promise<
    | { ok: true; result: Extract<CommitActionResult, { ok: true }> }
    | { ok: false; reason: string; conflict?: boolean }
  > {
    let lastReason = "persist_failed";
    for (let attempt = 0; attempt <= this.retryDelaysMs.length; attempt++) {
      if (this.generation !== gen) {
        return { ok: false, reason: "queue_reset" };
      }
      try {
        const res = await this.commit(job);
        if (res.ok) return { ok: true, result: res };
        if (res.conflict) {
          return { ok: false, reason: res.reason, conflict: true };
        }
        lastReason = res.reason;
      } catch (err) {
        lastReason = err instanceof Error ? err.message : "persist_exception";
      }

      if (attempt < this.retryDelaysMs.length) {
        await sleep(this.retryDelaysMs[attempt]);
      }
    }
    return { ok: false, reason: lastReason };
  }

  private resolveWaiters(ok: boolean): void {
    if (this.idleWaiters.length === 0) return;
    const waiters = this.idleWaiters.splice(0);
    for (const resolve of waiters) resolve(ok);
  }
}
