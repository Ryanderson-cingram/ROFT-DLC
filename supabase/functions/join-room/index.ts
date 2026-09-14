import { json, serveAuthed } from "../_shared/http.ts";

/**
 * 按房间码入座。挑位、占位、推进 version、重建 GameState.seats 全在 `take_seat` 一个事务里
 * （0010）——Edge 里分几次往返做的话，和开局交错会多出幽灵座位（AI 玩家审计 N3）。
 * 幂等：已经在座就把原座位还回去，重复点「加入」不该报错。
 */
serveAuthed(async ({ body, user, svc }) => {
  const code = String(body.code ?? "").trim().toUpperCase();
  const { data: room } = await svc.from("rooms").select("id").eq("code", code).maybeSingle();
  if (!room) return json({ error: "room_not_found" }, 404);

  const { data: seated, error } = await svc.rpc("take_seat", { p_room: room.id, p_user: user.id });
  if (error) {
    console.error("take_seat failed", error);
    return json({ error: "apply_failed" }, 500);
  }
  // room_not_found 只在查到房间之后恰好被删时出现
  if (seated.error) return json({ error: seated.error }, seated.error === "room_not_found" ? 404 : 409);
  return json({ roomId: room.id, code, seat: seated.seat });
});
