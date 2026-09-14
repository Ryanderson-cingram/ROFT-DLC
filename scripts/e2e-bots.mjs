// AI 玩家的端到端冒烟：引擎 → 边缘函数 → RPC → 表，走真实客户端的请求形状。**不在 CI 里跑**。
//
// 跑法：
//   supabase start                                  # 迁移 0010 已应用；AI 账号：node scripts/seed-bots.mjs
//   supabase functions serve --no-verify-jwt &      # 不配 DEEPSEEK_API_KEY：AI 全程走确定性兜底
//   node scripts/e2e-bots.mjs
//
// 同 `e2e-stats.mjs`：不引 SDK，端口密钥从 `supabase status` 现读，幂等（先清场、结束再清场）。
// 与它不同：这是门禁式的——任何一条 ✗ 都让进程非零退出。
//
// 场景：
//   1. 1 真人 + 3 AI 打完一整局（AI 靠 room-action 尾巴唤醒，8 秒没进展就像看门狗一样补一枪 bot-turn）
//   2. 有 AI 的局不结算；room_events 里有 AI 的事件；终局快照的骰子字段能读
//   3. 再来一局：AI 座位保持已准备，state.seats 与 room_seats 一致，房主直接再开
//   4. 大厅里房主请 AI 离座（座位号压缩、version 推进）；非房主请离被拒
//   5. 真人都走了、只剩 AI → 房间被删
//   6. 并发 5 枪 bot-turn：不重复落账、没有 5xx
//   7. 安全：客户端不许用 `bot:` 前缀的幂等键；本人改不了 is_bot；登录页的建档 upsert 对已有档成功

import { execFileSync } from "node:child_process";

const status = process.env.SVC
  ? null
  : JSON.parse(execFileSync("supabase", ["status", "-o", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
const API = process.env.API ?? status.API_URL;
const SVC = process.env.SVC ?? status.SERVICE_ROLE_KEY;
const ANON = process.env.ANON ?? status.ANON_KEY;

const svcHeaders = { apikey: SVC, Authorization: `Bearer ${SVC}`, "Content-Type": "application/json" };
const rest = async (path, init = {}) => {
  const r = await fetch(`${API}/rest/v1/${path}`, { ...init, headers: { ...svcHeaders, ...(init.headers ?? {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error(`REST ${path} → ${r.status} ${t}`);
  return t ? JSON.parse(t) : null;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// —— 断言 ——
let bad = 0;
const check = (label, ok, detail = "") => {
  if (!ok) {
    bad++;
    process.exitCode = 1;
  }
  console.log(`${ok ? "✓" : "✗"} ${label}${ok || !detail ? "" : `  ${detail}`}`);
};
const eq = (label, got, want) =>
  check(label, JSON.stringify(got) === JSON.stringify(want), `实得 ${JSON.stringify(got)}，应为 ${JSON.stringify(want)}`);

// —— 人 ——
const HUMANS = [
  { id: "e2eb0700-0000-4000-8000-00000000000a", email: "bots-a@roft.test", username: "测试甲" },
  { id: "e2eb0700-0000-4000-8000-00000000000b", email: "bots-b@roft.test", username: "测试乙" },
];
const [A, B] = HUMANS;
const PW = "pw-test-123456";

/** 函数自己回的 5xx（场景 6 要「全程没有 5xx」）。 */
const serverErrors = [];
/** 运行时换 worker 撞上的 5xx：不是函数代码的错，照 `api.ts::shouldRetry` 同一个 body 重发。 */
const runtimeHiccups = [];
/**
 * 本地 edge runtime 的 worker 累计 CPU 到软上限（本地 1s）就退役，退役那一刻路由过去的请求回
 * `WorkerAlreadyRetired` 500；文件热重载时网关回 502。两者都没进到函数代码。
 */
const isRuntimeHiccup = (status, data) =>
  (status === 500 && JSON.stringify(data).includes("WorkerAlreadyRetired")) ||
  (status === 502 && String(data?.message).includes("upstream server"));

/** 打边缘函数，形状同 `apps/web/lib/api.ts::callEdge`。 */
async function edge(name, who, body) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(`${API}/functions/v1/${name}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: ANON, Authorization: `Bearer ${who.token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const data = await r.json().catch(() => ({}));
    if (isRuntimeHiccup(r.status, data) && attempt < 3) {
      runtimeHiccups.push(`${name} → ${r.status}`);
      await sleep(300);
      continue;
    }
    if (r.status >= 500) serverErrors.push(`${name} → ${r.status} ${JSON.stringify(data)}`);
    return { status: r.status, data };
  }
}
const act = (who, roomId, expectedVersion, action, idempotencyKey = crypto.randomUUID()) =>
  edge("room-action", who, { roomId, expectedVersion, idempotencyKey, action });

const roomRow = async (id) => (await rest(`rooms?id=eq.${id}&select=version,status,created_by,config`))[0];
const seatRows = (id) => rest(`room_seats?room_id=eq.${id}&select=seat,user_id,ready&order=seat`);
const stateOf = async (id) => (await rest(`room_state_private?room_id=eq.${id}&select=state`))[0]?.state;

async function cleanup() {
  const ids = HUMANS.map((h) => h.id).join(",");
  const seated = await rest(`room_seats?user_id=in.(${ids})&select=room_id`);
  const hosted = await rest(`rooms?created_by=in.(${ids})&select=id`);
  const rooms = [...new Set([...seated.map((s) => s.room_id), ...hosted.map((r) => r.id)])];
  if (rooms.length) await rest(`rooms?id=in.(${rooms.join(",")})`, { method: "DELETE" });
  for (const t of ["player_stats", "player_achievements", "player_recent"])
    await rest(`${t}?user_id=in.(${ids})`, { method: "DELETE" });
  for (const h of HUMANS) await fetch(`${API}/auth/v1/admin/users/${h.id}`, { method: "DELETE", headers: svcHeaders });
}

// —— 真人的简单策略（场景 1 的「真人」）——

/** 把 legalActions 里的一条补成能提交的完整动作：定色、洗牌卡面、弃/交哪几张。 */
function complete(v, a) {
  const ids = (n) => v.yourHand.slice(0, n).map((c) => c.id);
  if (a.type === "playCards") {
    const card = v.yourHand.find((c) => c.id === a.cardIds[0]);
    return {
      ...a,
      ...(card?.color === null ? { chosenColor: v.wildColorLock ?? "R" } : {}),
      ...(card?.face === "shuffle" ? { shuffleChoice: "shuffle" } : {}),
    };
  }
  if (a.type === "respond") {
    if (a.choice === "cancel") return { ...a, chosenColor: v.wildColorLock ?? "R" };
    if (a.choice === "discard" && v.drawDiscard) return { ...a, cardIds: ids(v.drawDiscard.picks) };
    if (a.choice === "give" && v.handOver) return { ...a, cardIds: ids(v.handOver.max) };
  }
  return a;
}

/** 按优先级排好的候选：出牌（普通的在前）→ 窗口默认选项 → 窗口第一条 → 摸牌 → 结束回合。 */
function candidates(v) {
  const L = v.legalActions;
  const plays = L.filter((a) => a.type === "playCards");
  const responds = L.filter((a) => a.type === "respond");
  return [
    ...plays.filter((a) => !a.useSkill && !a.useAssault),
    ...plays.filter((a) => a.useSkill || a.useAssault),
    ...responds.filter((a) => a.choice === v.pendingWindow?.defaultChoice),
    ...responds,
    ...L.filter((a) => a.type === "drawCard"),
    ...L.filter((a) => a.type === "endTurn"),
  ].map((a) => complete(v, a));
}

const w0 = (v) => v.pendingWindow?.type ?? v.phase;
const BOT_WATCHDOG_MS = 8_000;
const STALL_LIMIT_MS = 30_000;

/**
 * 真人坐在桌上一直打到终局。返回过程统计；超时 / 卡住由调用方断言。
 * `burst`：AI 欠动作时，每个 version 并发打 5 枪 bot-turn（场景 6）。
 */
async function playToEnd(roomId, me, { limitMs = 5 * 60_000, burst = false } = {}) {
  const t0 = Date.now();
  const stat = { humanActions: 0, pokes: 0, bursts: 0, claimTimeouts: 0, maxStallMs: 0, refused: [], snapshotErrors: 0, finished: false, lastView: null };
  const refused = new Set();
  const claimed = new Set();
  const burstAt = new Set();
  let version = -1;
  let movedAt = Date.now();
  let pokedAt = Date.now();

  while (Date.now() - t0 < limitMs) {
    const snap = await edge("get-snapshot", me, { roomId });
    if (snap.status !== 200) {
      stat.snapshotErrors++;
      await sleep(500);
      continue;
    }
    const v = snap.data.view;
    stat.lastView = v;
    if (v.version !== version) {
      version = v.version;
      movedAt = Date.now();
    }
    stat.maxStallMs = Math.max(stat.maxStallMs, Date.now() - movedAt);
    if (v.phase === "finished") {
      stat.finished = true;
      break;
    }
    if (Date.now() - movedAt > STALL_LIMIT_MS) break;

    const botOwes = v.pendingWindow
      ? v.pendingWindow.actors.some((s) => s !== v.youSeat)
      : v.currentSeat !== v.youSeat;
    if (burst && botOwes && !burstAt.has(v.version)) {
      burstAt.add(v.version);
      stat.bursts++;
      const shots = await Promise.all(Array.from({ length: 5 }, () => edge("bot-turn", me, { roomId })));
      stat.burstStatuses = [...new Set([...(stat.burstStatuses ?? []), ...shots.map((s) => s.status)])];
    }

    const mine = v.players[v.youSeat];
    const key = (a) => `${v.version}:${JSON.stringify(a)}`;
    let action = null;
    // U6：回合外只剩 1 张且没喊过就补喊（同 bot 反射层的口径）
    const call = v.legalActions.find((a) => a.type === "callUno");
    if (call && mine.handCount === 1 && !mine.saidUno && v.currentSeat !== v.youSeat && !refused.has(key(call)))
      action = call;
    action ??= candidates(v).find((a) => !refused.has(key(a))) ?? null;

    if (action) {
      const res = await act(me, roomId, v.version, action);
      if (res.status === 200) stat.humanActions++;
      else if (res.status === 400) {
        refused.add(key(action));
        // 快照过期（AI 在我读快照与提交之间走了一步）时引擎按新局面拒，这是竞速不是 bug；
        // 局面没变却被拒 = legalActions 给了引擎不认的动作
        const stale = (await roomRow(roomId)).version !== v.version;
        stat.refused.push({ action, reason: res.data.reason, stale, window: w0(v) });
      } else if (res.status >= 500) refused.add(key(action));
      continue;
    }

    // 窗口到点没人理：真实客户端的倒计时环会发 claimTimeout（任何在座的人都能催）
    const w = v.pendingWindow;
    if (w && v.windowId && Date.now() > Date.parse(w.deadline) + 1_000 && !claimed.has(v.windowId)) {
      claimed.add(v.windowId);
      const res = await act(me, roomId, v.version, { type: "claimTimeout", seat: v.youSeat, windowId: v.windowId });
      if (res.status === 200) stat.claimTimeouts++;
      continue;
    }
    // 看门狗：同 `game-channel.ts::BOT_WATCHDOG_MS`
    if (Date.now() - movedAt > BOT_WATCHDOG_MS && Date.now() - pokedAt > BOT_WATCHDOG_MS) {
      pokedAt = Date.now();
      stat.pokes++;
      await edge("bot-turn", me, { roomId });
    }
    await sleep(300);
  }
  stat.ms = Date.now() - t0;
  // 没打完就把现场留下来：清场会删房，事后就无从复盘了
  if (!stat.finished) {
    const file = `/tmp/e2e-bots-stall-${roomId}.json`;
    (await import("node:fs")).writeFileSync(file, JSON.stringify({ state: await stateOf(roomId), view: stat.lastView }, null, 2));
    console.log(`  现场已存到 ${file}`);
  }
  return stat;
}

const BOTS = (await rest("profiles?is_bot=eq.true&select=id,username&order=username")).map((b) => b.id);

try {
  await cleanup();
  if (BOTS.length < 3) throw new Error(`本地只有 ${BOTS.length} 个 AI 账号，先跑 node scripts/seed-bots.mjs`);

  // —— 建人：admin 建号 → 密码登录 → 登录页形状的建档 ——
  for (const h of HUMANS) {
    const mk = await fetch(`${API}/auth/v1/admin/users`, {
      method: "POST", headers: svcHeaders,
      body: JSON.stringify({ id: h.id, email: h.email, password: PW, email_confirm: true }),
    });
    if (!mk.ok) throw new Error(`createUser ${await mk.text()}`);
    const si = await fetch(`${API}/auth/v1/token?grant_type=password`, {
      method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" },
      body: JSON.stringify({ email: h.email, password: PW }),
    });
    h.token = (await si.json()).access_token;
    if (!h.token) throw new Error(`signIn ${h.email} 失败`);
  }
  /** `login/page.tsx`：`upsert({ id, username }, { ignoreDuplicates: true })` 的线上形状。 */
  const loginUpsert = (h) => fetch(`${API}/rest/v1/profiles`, {
    method: "POST",
    headers: { apikey: ANON, Authorization: `Bearer ${h.token}`, "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates" },
    body: JSON.stringify({ id: h.id, username: h.username }),
  });
  for (const h of HUMANS) {
    const r = await loginUpsert(h);
    if (!r.ok) throw new Error(`建档 ${h.username} → ${r.status} ${await r.text()}`);
  }

  const everyone = [...HUMANS.map((h) => h.id), ...BOTS];
  const countRows = async () => {
    const out = {};
    for (const t of ["player_stats", "player_achievements", "player_recent"])
      out[t] = (await rest(`${t}?user_id=in.(${everyone.join(",")})&select=user_id`)).length;
    return out;
  };
  const rowsBefore = await countRows();

  // ================================================================ 1
  console.log("\n—— 1. 1 真人 + 3 AI 打完一局 ——");
  const created = await edge("create-room", A, { rulePack: "gods" });
  eq("create-room → 200", created.status, 200);
  const R1 = created.data.roomId;
  for (let i = 0; i < 3; i++) {
    const r = await edge("add-bot", A, { roomId: R1 });
    eq(`add-bot #${i + 1} → 座位 ${i + 1}`, [r.status, r.data.seat], [200, i + 1]);
  }
  // 本地只有 3 个 AI 账号，这一桌已经全请来了：先撞上的是「没有空闲的 AI」（满座在场景 4 验）
  const noBot = await edge("add-bot", A, { roomId: R1 });
  eq("AI 全在这一桌再请 → 409 no_bot_available", [noBot.status, noBot.data.reason], [409, "no_bot_available"]);

  // —— 7（前半，开局前）——
  console.log("\n—— 7. 安全 ——");
  let room = await roomRow(R1);
  const spoof = await act(A, R1, room.version, { type: "startGame", seat: 0 }, `bot:${R1}:${room.version}:1`);
  eq("客户端用 bot: 前缀的键 → 400 bad_idempotency_key", [spoof.status, spoof.data.reason], [400, "bad_idempotency_key"]);
  const patch = await fetch(`${API}/rest/v1/profiles?id=eq.${A.id}`, {
    method: "PATCH",
    headers: { apikey: ANON, Authorization: `Bearer ${A.token}`, "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify({ is_bot: true }),
  });
  check("真人 PATCH is_bot=true → 被拒", patch.status === 401 || patch.status === 403, `实得 ${patch.status} ${await patch.text()}`);
  eq("is_bot 仍是 false", (await rest(`profiles?id=eq.${A.id}&select=is_bot`))[0]?.is_bot, false);
  const again = await loginUpsert(A);
  check("登录页形状的 upsert 对已有 profile 成功", again.ok, `实得 ${again.status} ${await again.text()}`);

  console.log("\n—— 1（续）——");
  room = await roomRow(R1);
  eq("rooms.config.bots = true", room.config?.bots, true);
  const start1 = await act(A, R1, room.version, { type: "startGame", seat: 0 });
  eq("startGame → 200", start1.status, 200);
  const g1 = await playToEnd(R1, A);
  console.log(`  用时 ${(g1.ms / 1000).toFixed(1)}s，真人动作 ${g1.humanActions} 次，看门狗补枪 ${g1.pokes} 次，claimTimeout ${g1.claimTimeouts} 次，被拒 ${g1.refused.length} 次`);
  const refusedLine = (g) => [...new Set(g.refused.map((r) => `${r.action.type}:${r.reason}@${r.window}${r.stale ? "(过期)" : ""}`))].join("、");
  if (g1.refused.length) console.log(`  被拒：${refusedLine(g1)}`);
  const winner = (await stateOf(R1))?.board?.winner;
  console.log(`  终局：${winner === undefined ? "平局" : `座位 ${winner + 1} 赢`}`);
  eq("真人没有在局面未变时被拒（否则 legalActions 与引擎不一致）", g1.refused.filter((r) => !r.stale), []);
  check("5 分钟内打到 finished", g1.finished, `停在 phase=${g1.lastView?.phase} version=${g1.lastView?.version}`);
  check("version 从没超过 30 秒不变", g1.maxStallMs <= STALL_LIMIT_MS, `最长 ${g1.maxStallMs}ms`);
  eq("get-snapshot 全程没失败", g1.snapshotErrors, 0);
  eq("rooms.status = finished", (await roomRow(R1))?.status, "finished");

  // ================================================================ 2
  console.log("\n—— 2. 终局之后 ——");
  eq("有 AI 的局不结算：stats / achievements / recent 没有新行", await countRows(), rowsBefore);
  const botEvents = await rest(`room_events?room_id=eq.${R1}&actor=in.(${BOTS.join(",")})&select=id&limit=1`);
  eq("room_events 里有 AI 座位的事件", botEvents.length, 1);
  const endSnap = await edge("get-snapshot", A, { roomId: R1 });
  eq("终局 get-snapshot → 200", endSnap.status, 200);
  const dice = endSnap.data.view?.dice;
  check("dice 缺席或形状完整", dice == null || (Number.isInteger(dice.seat) && Array.isArray(dice.values)), JSON.stringify(dice));
  const lastDice = (await stateOf(R1))?.lastDice;
  check("state.lastDice 缺席或形状完整", lastDice == null || Array.isArray(lastDice.values), JSON.stringify(lastDice));
  eq("终局快照 dice 与 state.lastDice 一致", dice ?? null, lastDice ?? null);

  // ================================================================ 3
  console.log("\n—— 3. 再来一局 ——");
  room = await roomRow(R1);
  const restart = await act(A, R1, room.version, { type: "restartGame", seat: 0 });
  eq("restartGame → 200", restart.status, 200);
  room = await roomRow(R1);
  let seats = await seatRows(R1);
  let state = await stateOf(R1);
  eq("rooms.status = lobby", room.status, "lobby");
  eq("AI 座位 ready = true", seats.filter((s) => BOTS.includes(s.user_id)).map((s) => s.ready), [true, true, true]);
  eq("state.seats 与 room_seats 一致", state.seats.map((s) => s.userId), seats.map((s) => s.user_id));
  eq("state.version = rooms.version", state.version, room.version);
  eq("state.phase = lobby", state.phase, "lobby");
  const start2 = await act(A, R1, room.version, { type: "startGame", seat: 0 });
  eq("房主直接再开局 → 200", start2.status, 200);

  // ================================================================ 6
  console.log("\n—— 6. 并发唤醒 ——");
  // 开局后 3 个 AI 都欠着抽 3 选 1；room-action 的尾巴已经在跑，再叠 5 枪
  const shots = await Promise.all(Array.from({ length: 5 }, () => edge("bot-turn", A, { roomId: R1 })));
  eq("开局后并发 5 枪 bot-turn → 全 202", shots.map((s) => s.status), [202, 202, 202, 202, 202]);
  const g2 = await playToEnd(R1, A, { burst: true });
  console.log(`  第二局用时 ${(g2.ms / 1000).toFixed(1)}s，并发齐射 ${g2.bursts} 轮，真人动作 ${g2.humanActions} 次，被拒 ${g2.refused.length} 次`);
  if (g2.refused.length) console.log(`  被拒：${refusedLine(g2)}`);
  eq("第二局真人没有在局面未变时被拒", g2.refused.filter((r) => !r.stale), []);
  check("第二局也打到 finished", g2.finished, `停在 phase=${g2.lastView?.phase} version=${g2.lastView?.version}`);
  check("第二局 version 从没超过 30 秒不变", g2.maxStallMs <= STALL_LIMIT_MS, `最长 ${g2.maxStallMs}ms`);
  eq("齐射只见 202", g2.burstStatuses ?? [202], [202]);
  const keyed = await rest(`room_events?room_id=eq.${R1}&idempotency_key=not.is.null&select=room_version,actor,idempotency_key&order=seq`);
  const perVersion = new Map();
  for (const e of keyed) perVersion.set(e.room_version, (perVersion.get(e.room_version) ?? 0) + 1);
  eq("room_events 里同一 version 只有一次落账", [...perVersion.values()].filter((n) => n > 1).length, 0);
  const versions = [...perVersion.keys()];
  eq("落账的 version 连续不跳", versions.every((ver, i) => i === 0 || ver === versions[i - 1] + 1), true);
  seats = await seatRows(R1);
  const seatOfUser = new Map(seats.map((s) => [s.user_id, s.seat]));
  const badBotKeys = keyed.filter((e) => BOTS.includes(e.actor))
    .filter((e) => e.idempotency_key !== `bot:${R1}:${e.room_version - 1}:${seatOfUser.get(e.actor)}`);
  eq("AI 的幂等键 = bot:<room>:<落账前 version>:<座位>", badBotKeys.slice(0, 3), []);
  eq("第二局结束后仍没有统计行", await countRows(), rowsBefore);

  // ================================================================ 4
  console.log("\n—— 4. 大厅里请 AI 离座 ——");
  const c2 = await edge("create-room", A, {});
  const R2 = c2.data.roomId;
  const joined = await edge("join-room", B, { code: c2.data.code });
  eq("乙 join-room → 座位 1", [joined.status, joined.data.seat], [200, 1]);
  eq("甲请 AI → 座位 2", (await edge("add-bot", A, { roomId: R2 })).data.seat, 2);
  eq("乙（非房主）也能请 AI → 座位 3", (await edge("add-bot", B, { roomId: R2 })).data.seat, 3);
  eq("乙 toggle-ready → ready", (await edge("toggle-ready", B, { roomId: R2, ready: true })).data.ready, true);
  seats = await seatRows(R2);
  const bot2 = seats[2].user_id;
  room = await roomRow(R2);
  const denied = await edge("leave-room", B, { roomId: R2, userId: bot2 });
  eq("非房主请 AI 离座 → 403 not_the_host", [denied.status, denied.data.reason], [403, "not_the_host"]);
  eq("被拒零副作用：version 不动", (await roomRow(R2)).version, room.version);
  const full = await edge("add-bot", A, { roomId: R2 });
  eq("满座再请 AI → 409 room_full", [full.status, full.data.error], [409, "room_full"]);
  eq("被拒零副作用：满座时 version 不动", (await roomRow(R2)).version, room.version);
  const kicked = await edge("leave-room", A, { roomId: R2, userId: bot2 });
  eq("房主请 AI 离座 → 200", kicked.status, 200);
  const room2 = await roomRow(R2);
  seats = await seatRows(R2);
  state = await stateOf(R2);
  eq("座位号连续", seats.map((s) => s.seat), [0, 1, 2]);
  eq("离座的 AI 不在了", seats.some((s) => s.user_id === bot2), false);
  eq("state.seats 与 room_seats 一致", state.seats.map((s) => s.userId), seats.map((s) => s.user_id));
  eq("rooms.version 推进 1", room2.version, room.version + 1);
  eq("state.version = rooms.version", state.version, room2.version);
  const kickHuman = await edge("leave-room", A, { roomId: R2, userId: B.id });
  eq("房主请真人离座 → 409 not_a_bot", [kickHuman.status, kickHuman.data.reason], [409, "not_a_bot"]);

  // ================================================================ 5
  console.log("\n—— 5. 真人退出 ——");
  eq("房主甲退出 → 200", (await edge("leave-room", A, { roomId: R2 })).status, 200);
  eq("房主交给乙", (await roomRow(R2))?.created_by, B.id);
  eq("剩下座位号连续", (await seatRows(R2)).map((s) => s.seat), [0, 1]);
  eq("乙退出 → 200", (await edge("leave-room", B, { roomId: R2 })).status, 200);
  eq("大厅只剩 AI → 房间被删", await roomRow(R2), undefined);
  eq("座位随房间一起没了", (await seatRows(R2)).length, 0);
  eq("终局房间里唯一的真人退出 → 200", (await edge("leave-room", A, { roomId: R1 })).status, 200);
  eq("终局房间只剩 AI → 房间被删", await roomRow(R1), undefined);

  console.log("\n—— 全程 ——");
  eq("函数没有回过 5xx", serverErrors, []);
  if (runtimeHiccups.length)
    console.log(`  （本地运行时换 worker 撞上 ${runtimeHiccups.length} 次、已同 body 重发：${[...new Set(runtimeHiccups)].join("、")}）`);
} catch (e) {
  check(`脚本中途抛错：${e?.message ?? e}`, false);
} finally {
  await cleanup().catch((e) => console.error("清场失败", e));
}

console.log(bad === 0 ? "\n全部通过。" : `\n${bad} 条没过。`);
