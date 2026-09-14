// 建 AI 玩家的账号。**跑一次就够**，幂等（脚本自己建过的跳过）。
//
// 跑法（本地）：supabase start && node scripts/seed-bots.mjs
//     （远端）：API=https://xxx.supabase.co SVC=<service_role_key> node scripts/seed-bots.mjs
//
// 为什么要建真账号：`profiles.id` 外键指向 `auth.users`，`room_seats.user_id` 又指向
// `profiles`。让 bot 走这条正路，座位 / RLS / 命盘就全部零改动——
// bot 是一个不会自己点按钮的玩家，不是系统里的第二种东西。
//
// **只认自己建的号**（AI 玩家审计 N5）：注册接口是开着的，`botN@roft.local` 谁都能在这个脚本
// 跑之前抢注。所以账号用**固定 id** 建、带上 `app_metadata.bot`（只有 service role 写得了），
// 邮箱已存在时只接受「同一个固定 id 且带着这个标记」的号，否则报错退出、绝不给它打 is_bot。
// 库里还有一道 `profiles_bot_guard` 触发器兜底（0010）：没有这个标记的号，谁来写 is_bot 都会被拒。
//
// 同 `e2e-stats.mjs`：不引 SDK，直接打 REST/Auth，端口密钥从 `supabase status` 现读。
import { execFileSync } from "node:child_process";

const BOTS = [
  { id: "b07b07b0-0000-4000-8000-000000000001", username: "小赤" },
  { id: "b07b07b0-0000-4000-8000-000000000002", username: "小青" },
  { id: "b07b07b0-0000-4000-8000-000000000003", username: "小墨" },
];

// 远端要 API 与 SVC 两个一起给；只给一个就回落到本地实例，会把远端的密钥打到本地地址上——直接拒
if (!!process.env.API !== !!process.env.SVC) {
  console.error("✗ API 与 SVC 要么都给（远端），要么都不给（本地，从 supabase status 读）");
  process.exit(1);
}
const status = process.env.SVC
  ? null
  : JSON.parse(execFileSync("supabase", ["status", "-o", "json"], { encoding: "utf8" }));
const API = process.env.API ?? status.API_URL;
const SVC = process.env.SVC ?? status.SERVICE_ROLE_KEY;
const headers = { apikey: SVC, Authorization: `Bearer ${SVC}`, "Content-Type": "application/json" };

/** 失败照样往下建别的 bot，但进程最后必须非零退出——运维脚本静默成功最坑人。 */
function fail(...msg) {
  console.error("✗", ...msg);
  process.exitCode = 1;
}

for (const [i, { id, username }] of BOTS.entries()) {
  const email = `bot${i + 1}@roft.local`;
  // 密码没人会用：bot 从不登录，它的动作由 `bot-turn` 用 service key 代为落库
  const created = await fetch(`${API}/auth/v1/admin/users`, {
    method: "POST",
    headers,
    body: JSON.stringify({ id, email, password: crypto.randomUUID(), email_confirm: true, app_metadata: { bot: true } }),
  });
  if (!created.ok) {
    const body = await created.json().catch(() => ({}));
    // 只有「邮箱已存在」才可能是脚本自己上次建的；弱密码、格式错等其它 4xx/5xx 都是真失败
    if (body.error_code !== "email_exists") {
      fail(`${username}：建账号失败`, created.status, body);
      continue;
    }
    const got = await fetch(`${API}/auth/v1/admin/users/${id}`, { headers });
    const user = got.ok ? await got.json() : null;
    if (user?.email !== email || user?.app_metadata?.bot !== true) {
      fail(`${username}：${email} 已被别的账号占用（不是本脚本建的）。先在 Auth 后台核实并删掉它，再重跑。`);
      continue;
    }
  }
  const up = await fetch(`${API}/rest/v1/profiles?on_conflict=id`, {
    method: "POST",
    headers: { ...headers, Prefer: "resolution=merge-duplicates" },
    body: JSON.stringify({ id, username, is_bot: true }),
  });
  if (up.ok) console.log(`✓ ${username} ${id}`);
  else fail(`${username}：写 profile 失败`, await up.text());
}
