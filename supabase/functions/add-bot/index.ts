import { json, serveAuthed } from "../_shared/http.ts";

/**
 * 请一个 AI 入座。任何在座玩家都能点（同「再来一局」的口径，不限房主）；
 * 请离座只有房主能做（`leave-room` 带 `userId`）。
 *
 * 最大的收获不是「多个陪练」：`startGame` 要 3–4 人（`actions/start-game.ts`），
 * 补上 bot 之后**一个人也能开局**——在这之前三个真人凑不齐就打不了。
 */
serveAuthed(async ({ body, user, svc }) => {
  const roomId = String(body.roomId ?? "");
  const { data: room } = await svc.from("rooms").select("id").eq("id", roomId).maybeSingle();
  if (!room) return json({ error: "room_not_found" }, 404);

  // 同一桌不坐两个同名 AI：挑一个还没在这一桌的
  const { data: seats } = await svc.from("room_seats").select("user_id").eq("room_id", roomId);
  const here = new Set((seats ?? []).map((s) => s.user_id as string));
  const { data: bots } = await svc.from("profiles").select("id").eq("is_bot", true).order("username");
  const free = (bots ?? []).map((b) => b.id as string).find((id) => !here.has(id));
  if (!free) return json({ reason: "no_bot_available" }, 409);

  // 「请人的得在座」、status 门闩、满座、并发，以及 AI 的两件事（座位已准备、`rooms.config.bots = true`）
  // 都在 take_seat 的锁里做完（0010）——在座校验与 config 以前在这里分几步写，任何一步失败都会留下
  // 「AI 坐下了却没人唤醒」或「往别人的桌上塞 AI」。
  // 两个人同时请到同一个 AI 时，后到的那条会拿回同一个座位——结果是只多了一个 AI，不报错
  const { data: seated, error } = await svc.rpc("take_seat", { p_room: roomId, p_user: free, p_actor: user.id });
  if (error) {
    console.error("take_seat failed", error);
    return json({ error: "apply_failed" }, 500);
  }
  if (seated.error) {
    const status = ({ room_not_found: 404, not_a_member: 403 } as Record<string, number>)[seated.error] ?? 409;
    return json({ error: seated.error }, status);
  }
  return json({ seat: seated.seat });
});
