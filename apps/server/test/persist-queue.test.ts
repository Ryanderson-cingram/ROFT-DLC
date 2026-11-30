import { describe, expect, it } from "vitest";
import type { GameState } from "@roft/engine";
import { RoomPersistQueue } from "../src/persist-queue.ts";
import type { CommitActionInput, CommitActionResult } from "../src/types.ts";

function makeJob(version: number): CommitActionInput {
  const state: GameState = {
    version: version + 1,
    phase: "turnStart",
    seats: [{ userId: "u0" }, { userId: "u1" }],
  };
  return {
    roomId: "room-1",
    actorUserId: "u0",
    expectedVersion: version,
    idempotencyKey: `k-${version}`,
    state,
    events: [{ type: "turnEnded", public: { seat: 0 } }],
    newStatus: null,
  };
}

describe("RoomPersistQueue（Write-Behind 持久化队列）", () => {
  it("严格按 FIFO 顺序落盘并支持 flush 屏障等待", async () => {
    const started: number[] = [];
    const finished: number[] = [];

    const q = new RoomPersistQueue({
      retryDelaysMs: [5, 10],
      commit: async (job): Promise<CommitActionResult> => {
        started.push(job.expectedVersion);
        // 故意让早入队的任务耗时更长，验证不会乱序并发提交
        await new Promise((r) => setTimeout(r, job.expectedVersion === 1 ? 30 : 5));
        finished.push(job.expectedVersion);
        return {
          ok: true,
          version: job.expectedVersion + 1,
          status: "playing",
          storedEvents: [],
        };
      },
    });

    q.enqueue(makeJob(1));
    q.enqueue(makeJob(2));
    q.enqueue(makeJob(3));

    const ok = await q.flush();
    expect(ok).toBe(true);
    expect(started).toEqual([1, 2, 3]);
    expect(finished).toEqual([1, 2, 3]);
    expect(q.pendingCount).toBe(0);
  });

  it("瞬时落库失败自动按退避重试并在恢复后继续排空后续版本", async () => {
    let v1Attempts = 0;
    const committedVersions: number[] = [];

    const q = new RoomPersistQueue({
      retryDelaysMs: [5, 10],
      commit: async (job): Promise<CommitActionResult> => {
        if (job.expectedVersion === 1) {
          v1Attempts += 1;
          if (v1Attempts < 3) {
            return { ok: false, reason: "transient_network" };
          }
        }
        return {
          ok: true,
          version: job.expectedVersion + 1,
          status: "playing",
          storedEvents: [],
        };
      },
      onCommitted: (_job, res) => {
        committedVersions.push(res.version);
      },
    });

    q.enqueue(makeJob(1));
    q.enqueue(makeJob(2));

    expect(await q.flush()).toBe(true);
    expect(v1Attempts).toBe(3);
    expect(committedVersions).toEqual([2, 3]);
  });

  it("遇到 CAS 冲突等不可恢复错误时立刻丢弃后续脏任务并触发自愈回调", async () => {
    const executed: number[] = [];
    const failures: Array<{ version: number; reason: string; conflict?: boolean }> = [];

    const q = new RoomPersistQueue({
      retryDelaysMs: [5, 10],
      commit: async (job): Promise<CommitActionResult> => {
        executed.push(job.expectedVersion);
        if (job.expectedVersion === 1) {
          return { ok: false, conflict: true, reason: "version_conflict" };
        }
        return {
          ok: true,
          version: job.expectedVersion + 1,
          status: "playing",
          storedEvents: [],
        };
      },
      onUnrecoverableError: (failure) => {
        failures.push({
          version: failure.job.expectedVersion,
          reason: failure.reason,
          conflict: failure.conflict,
        });
      },
    });

    q.enqueue(makeJob(1));
    q.enqueue(makeJob(2));
    q.enqueue(makeJob(3));

    expect(await q.flush()).toBe(false);
    expect(executed).toEqual([1]);
    expect(failures).toEqual([{ version: 1, reason: "version_conflict", conflict: true }]);
    expect(q.pendingCount).toBe(0);
  });
});
