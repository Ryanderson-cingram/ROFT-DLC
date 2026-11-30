import { describe, expect, it } from "vitest";
import { composeAuthVerifiers, createGuestTokenIssuer, sanitizeUsername } from "../src/guest-auth.ts";

describe("guest-auth", () => {
  it("签发并校验 HMAC 游客令牌，篡改后拒绝", async () => {
    const issuer = createGuestTokenIssuer("test-secret-key");
    const { token, user } = issuer.issue("  凛  ");
    expect(user.username).toBe("凛");
    expect(token.startsWith("guest.")).toBe(true);

    const verified = await issuer.verify(token);
    expect(verified).toEqual(user);

    // 篡改签名或密钥不同均拒绝
    const tampered = `${token.slice(0, -2)}xx`;
    expect(await issuer.verify(tampered)).toBeNull();
    const otherIssuer = createGuestTokenIssuer("different-secret");
    expect(await otherIssuer.verify(token)).toBeNull();
  });

  it("清理非法用户名并提供默认昵称", () => {
    expect(sanitizeUsername("a:b\nc")).toBe("abc");
    expect(sanitizeUsername("   ").length).toBeGreaterThanOrEqual(4);
    expect(sanitizeUsername("一二三四五六七八九十一二三四五六七八").length).toBe(16);
  });

  it("composeAuthVerifiers 按顺序降级验签", async () => {
    const guest = createGuestTokenIssuer("s");
    const { token, user } = guest.issue("小满");
    const composed = composeAuthVerifiers(
      async (t) => (t === "sb-jwt" ? { id: "sb-1", username: "老白" } : null),
      guest.verify,
    );
    expect(await composed("sb-jwt")).toEqual({ id: "sb-1", username: "老白" });
    expect(await composed(token)).toEqual(user);
    expect(await composed("nope")).toBeNull();
  });
});
