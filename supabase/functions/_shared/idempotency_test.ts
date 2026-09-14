import assert from "node:assert/strict";
import { botKey } from "../../../packages/bot/src/drive.ts";
import { isClientKey } from "./idempotency.ts";

// 跑：deno test supabase/functions/_shared/idempotency_test.ts
// AI 玩家审计 N6：客户端不许用 AI 的幂等键命名空间（room-action 据此回 400 bad_idempotency_key）。

Deno.test("botKey 生成的键客户端用不了：两边共用一个前缀", () => {
  assert.equal(isClientKey(botKey("room-1", 8, 2)), false);
});

Deno.test("远期版本的 AI 键同样拒收：攻击者不必掐准下一版", () => {
  assert.equal(isClientKey(botKey("room-1", 8 + 50, 0)), false);
});

Deno.test("不是字符串就拒：缺键、数字、包着前缀的数组都绕不过去", () => {
  for (const k of [undefined, 42, ["bot:x"]]) assert.equal(isClientKey(k), false, JSON.stringify(k));
});

Deno.test("客户端的 UUID 与 e2e 脚本的具名键照常通过", () => {
  assert.equal(isClientKey(crypto.randomUUID()), true);
  assert.equal(isClientKey("e2e-final"), true);
});
