import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FIXTURE_NAMES, makeSnapshot } from "@/test-support/snapshot";
import { useRoomLog, type LogEvent } from "./room-log";

/**
 * `useRoomLog` 的拉取口径。`room_events` 用一份内存表假扮：查询构造器照 PostgREST 的语义
 * 实现 `gt` / `order` / `limit`，所以测的是「这条查询取回哪几行」，不是「调了哪几个方法」。
 */
const rows: LogEvent[] = [];
const add = (n: number) => {
  for (let i = 0; i < n; i++) {
    const seq = rows.length + 1;
    rows.push({ id: seq, seq, type: "cardsDrawn", public_payload: { seat: 0, count: seq } });
  }
};

vi.mock("./supabase/client", () => ({
  createClient: () => ({
    from: () => {
      let r = rows;
      const q = {
        select: () => q,
        eq: () => q,
        gt: (_col: string, v: number) => ((r = r.filter((x) => x.seq > v)), q),
        order: (_col: string, o: { ascending: boolean }) =>
          ((r = [...r].sort((a, b) => (o.ascending ? a.seq - b.seq : b.seq - a.seq))), q),
        limit: (n: number) => ((r = r.slice(0, n)), q),
        then: (resolve: (v: { data: LogEvent[] }) => void) => resolve({ data: r }),
      };
      return q;
    },
  }),
}));

describe("useRoomLog 的拉取", () => {
  it("局中刷新、库里已有 250 条：首次拉的是最新的那截，跑马灯就是最后一条；之后照常增量、不重不漏", async () => {
    add(250);
    const { result, rerender } = renderHook(({ v }) => useRoomLog("room", makeSnapshot({ version: v }), FIXTURE_NAMES), {
      initialProps: { v: 250 },
    });
    // 从前升序 limit 200 取回的是 1‥200，这里会停在「摸了 200 张」
    await waitFor(() => expect(result.current[0]?.line.what).toBe("摸了 250 张"));

    add(2);
    rerender({ v: 252 });
    await waitFor(() => expect(result.current[0]?.line.what).toBe("摸了 252 张"));
    expect(result.current.slice(0, 3).map((x) => x.id)).toEqual([252, 251, 250]);
    expect(new Set(result.current.map((x) => x.id)).size).toBe(result.current.length);
  });
});
