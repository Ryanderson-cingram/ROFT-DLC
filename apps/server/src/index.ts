import { GameGateway } from "./gateway.ts";
import { composeAuthVerifiers, createGuestTokenIssuer } from "./guest-auth.ts";
import { MemoryRoomStore } from "./store/memory.ts";
import { createSupabaseAuthVerifier, SupabaseRoomStore } from "./store/supabase.ts";
import type { AuthUser, AuthVerifier, RoomStore } from "./types.ts";

export { GameGateway } from "./gateway.ts";
export { composeAuthVerifiers, createGuestTokenIssuer, sanitizeUsername } from "./guest-auth.ts";
export { RoomPersistQueue } from "./persist-queue.ts";
export type { PersistFailure, RoomPersistQueueOptions } from "./persist-queue.ts";
export { RoomActor } from "./room-actor.ts";
export { MemoryRoomStore } from "./store/memory.ts";
export { createSupabaseAuthVerifier, SupabaseRoomStore } from "./store/supabase.ts";
export type * from "./types.ts";

/** 本地无 Supabase 环境变量时的开发鉴权：`dev:<userId>:<username>`。 */
function createDevAuthVerifier(): AuthVerifier {
  return async (token: string): Promise<AuthUser | null> => {
    if (!token.startsWith("dev:")) return null;
    const [, id, username] = token.split(":");
    if (!id) return null;
    return { id, username: username || `开发玩家-${id.slice(0, 6)}` };
  };
}

async function main(): Promise<void> {
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? "0.0.0.0";
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  let store: RoomStore;
  let verifyAuth: AuthVerifier;

  const hasSupabase = Boolean(supabaseUrl && serviceKey);
  // 启用 Supabase 时绝不回落硬编码开发密钥；仅纯本地内存模式下允许默认开发密钥
  const guestSecret =
    process.env.GUEST_AUTH_SECRET ??
    (!hasSupabase && process.env.NODE_ENV !== "production" ? "roft-local-dev-guest-secret" : undefined);
  const guestAuth = guestSecret ? createGuestTokenIssuer(guestSecret) : undefined;

  if (supabaseUrl && serviceKey) {
    store = new SupabaseRoomStore(supabaseUrl, serviceKey);
    // 先走本地前缀校验的 guestAuth（零网络开销），再走远程 Supabase Auth
    verifyAuth = composeAuthVerifiers(
      guestAuth?.verify,
      createSupabaseAuthVerifier(supabaseUrl, serviceKey),
    );
    console.log(
      `[roft-server] 使用 SupabaseRoomStore + Supabase Auth${guestAuth ? " + 签名游客令牌" : ""}`,
    );
  } else if (process.env.NODE_ENV === "production") {
    throw new Error("生产环境必须配置 SUPABASE_URL 与 SUPABASE_SERVICE_ROLE_KEY");
  } else {
    store = new MemoryRoomStore();
    verifyAuth = composeAuthVerifiers(guestAuth?.verify, createDevAuthVerifier());
    console.log("[roft-server] 未配置 Supabase 环境变量，使用 MemoryRoomStore + 游客签名令牌/开发鉴权");
  }

  const gateway = new GameGateway({
    store,
    verifyAuth,
    guestAuth,
    corsOrigin: process.env.CORS_ORIGIN ?? "*",
    bot: {
      apiKey: process.env.DEEPSEEK_API_KEY,
      model: process.env.BOT_MODEL,
      maxCallsPerRoom: Number(process.env.BOT_MAX_CALLS_PER_ROOM) || 300,
    },
  });

  const addr = await gateway.listen(port, host);
  console.log(`[roft-server] 监听 http://${addr.host}:${addr.port} (WS: /ws, Health: /health)`);

  const shutdown = async () => {
    console.log("[roft-server] 正在优雅停服...");
    await gateway.close();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}

const isEntrypoint = process.argv[1]?.endsWith("src/index.ts") || process.argv[1]?.endsWith("dist/index.js");
if (isEntrypoint) {
  void main();
}
