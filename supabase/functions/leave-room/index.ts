import { json, serveAuthed } from "../_shared/http.ts";

/**
 * 退出房间（拔掉自己的座位），防「幽灵房间」：人早走了、座位还占着。
 * 带 `userId` = 房主在等候室请那个 AI 离座（AI 玩家审计 N7）。
 *
 * 规则全在 `leave_seat` 一个事务里（0010，注释写全了）：对局中不能退；大厅删座后压缩座位号、
 * 推进 version、重建 GameState.seats；打完只删座；房主交给剩下座位号最小的**真人**；
 * 一个真人都不剩直接删房。幂等：房间没了、或本来就不在座，都算「已经退了」。
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

serveAuthed(async ({ body, user, svc }) => {
  const roomId = String(body.roomId ?? "");
  const target = typeof body.userId === "string" ? body.userId : user.id;
  // 不是 UUID 的房间 / 人不可能在座：照旧口径算「已经退了」。不先挡的话 RPC 报 22P02，变成 500
  if (!UUID.test(roomId) || !UUID.test(target)) return json({ ok: true });

  const { data, error } = await svc.rpc("leave_seat", { p_room: roomId, p_actor: user.id, p_target: target });
  if (error) {
    console.error("leave_seat failed", error);
    return json({ error: "apply_failed" }, 500);
  }
  if (data.error) return json({ reason: data.error }, data.error === "not_the_host" ? 403 : 409);
  return json({ ok: true });
});
