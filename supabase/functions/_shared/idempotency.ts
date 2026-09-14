import { BOT_KEY_PREFIX } from "../../../packages/bot/src/drive.ts";

/**
 * 幂等键的命名空间（AI 玩家审计 N6）。
 *
 * AI 的键由 `botKey(roomId, version, seat)` 确定性生成，在座的人谁都算得出来。客户端键若也能用这个前缀，
 * 就能随手占掉 AI 将来某一步的键——AI 在那一版提交时被幂等预检查当成「已经做过」，牌桌冻结。
 * 所以这个前缀归服务端：`room-action` 收到带前缀的键一律 400。
 *
 * 前缀与 `botKey` 共用 `packages/bot` 的同一个常量，不另写一份字面量：两边各改各的，这道闸会静悄悄地失效。
 * 这个模块不引 supabase 客户端，`deno test` 直接跑。
 */

/**
 * 客户端带来的键能不能用。**不是字符串就拒**，不是「是字符串才查」——
 * 数组 `["bot:x"]` 之类会整个绕过前缀检查，原样传给 `.eq` 与 RPC 的 text 参数，安不安全全看 PostgREST 怎么转。
 * 不强制 UUID：`scripts/e2e-stats.mjs` 用的是具名键。
 */
export const isClientKey = (k: unknown): k is string => typeof k === "string" && !k.startsWith(BOT_KEY_PREFIX);
