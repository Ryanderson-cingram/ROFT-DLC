import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { AuthUser, AuthVerifier } from "./types.ts";

export interface GuestTokenIssuer {
  issue(username?: string): { token: string; user: AuthUser };
  verify: AuthVerifier;
}

const DEFAULT_NAMES = ["凛", "阿柴", "小满", "老白", "青霜", "墨影", "星野", "南风"];
const GUEST_ID_RE = /^guest_[0-9a-f]{16}$/;
const GUEST_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function sanitizeUsername(raw: unknown): string {
  if (typeof raw === "string") {
    const cleaned = raw.trim().replace(/[\r\n\t:]/g, "").slice(0, 16);
    if (cleaned.length > 0) return cleaned;
  }
  const pick = DEFAULT_NAMES[Math.floor(Math.random() * DEFAULT_NAMES.length)];
  const suffix = Math.floor(100 + Math.random() * 900);
  return `${pick}${suffix}`;
}

/**
 * 轻量级 HMAC-SHA256 签名游客令牌（零数据库写入，Web 与 Taro 4 小程序共用）。
 * 令牌格式：`guest.<base64url(json)>.<base64url(hmac)>`
 */
export function createGuestTokenIssuer(secret: string): GuestTokenIssuer {
  const sign = (payloadB64: string): string =>
    createHmac("sha256", secret).update(payloadB64).digest("base64url");

  return {
    issue(rawName?: string) {
      const user: AuthUser = {
        id: `guest_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        username: sanitizeUsername(rawName),
      };
      const payloadB64 = Buffer.from(
        JSON.stringify({ id: user.id, username: user.username, iat: Date.now() }),
        "utf8",
      ).toString("base64url");
      const sig = sign(payloadB64);
      return { token: `guest.${payloadB64}.${sig}`, user };
    },

    async verify(token: string): Promise<AuthUser | null> {
      if (!token.startsWith("guest.")) return null;
      const parts = token.split(".");
      if (parts.length !== 3) return null;
      const [, payloadB64, sig] = parts;
      const expected = sign(payloadB64);
      const a = Buffer.from(sig, "utf8");
      const b = Buffer.from(expected, "utf8");
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      try {
        const parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as {
          id?: unknown;
          username?: unknown;
          iat?: unknown;
        };
        if (
          typeof parsed.id !== "string" ||
          typeof parsed.username !== "string" ||
          !GUEST_ID_RE.test(parsed.id)
        ) {
          return null;
        }
        if (typeof parsed.iat === "number" && Date.now() - parsed.iat > GUEST_TOKEN_TTL_MS) {
          return null;
        }
        return { id: parsed.id, username: parsed.username };
      } catch {
        return null;
      }
    },
  };
}

/** 组合多个鉴权器（例如：优先验 Supabase JWT，再验游客签名令牌或本地 dev 令牌）。 */
export function composeAuthVerifiers(...verifiers: Array<AuthVerifier | null | undefined>): AuthVerifier {
  const active = verifiers.filter((v): v is AuthVerifier => typeof v === "function");
  return async (token: string): Promise<AuthUser | null> => {
    for (const verify of active) {
      const user = await verify(token);
      if (user) return user;
    }
    return null;
  };
}
