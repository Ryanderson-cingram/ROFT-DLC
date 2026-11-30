import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSessionMock = vi.fn();
const refreshSessionMock = vi.fn();
const signOutMock = vi.fn();
const signInAnonymouslyMock = vi.fn();
const selectMaybeSingleMock = vi.fn();
const updateEqMock = vi.fn();
const updateMock = vi.fn(() => ({ eq: updateEqMock }));

vi.mock("./supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: getSessionMock,
      refreshSession: refreshSessionMock,
      signOut: signOutMock,
      signInAnonymously: signInAnonymouslyMock,
    },
    from: (table: string) => {
      if (table !== "profiles") throw new Error(`unexpected table: ${table}`);
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: selectMaybeSingleMock,
          }),
        }),
        update: updateMock,
      };
    },
  }),
}));

import { AuthRequiredError, ensureAuthSession, updateNickname } from "./game-client";

describe("game-client 正式账号鉴权策略（关闭匿名登录）", () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = prevKey;
  });

  it("未登录时抛出 AuthRequiredError(unauthenticated) 且绝不触发 signInAnonymously", async () => {
    getSessionMock.mockResolvedValue({ data: { session: null } });

    await expect(ensureAuthSession()).rejects.toMatchObject({
      name: "AuthRequiredError",
      reason: "unauthenticated",
    });
    expect(signInAnonymouslyMock).not.toHaveBeenCalled();
  });

  it("检测到历史残留匿名会话时主动 signOut 并抛出 AuthRequiredError(anonymous_disabled)", async () => {
    getSessionMock.mockResolvedValue({
      data: {
        session: {
          access_token: "anon-jwt",
          user: { id: "u-anon", is_anonymous: true },
        },
      },
    });
    signOutMock.mockResolvedValue({ error: null });

    await expect(ensureAuthSession()).rejects.toSatisfy(
      (e: unknown) => e instanceof AuthRequiredError && e.reason === "anonymous_disabled",
    );
    expect(signOutMock).toHaveBeenCalledTimes(1);
    expect(signInAnonymouslyMock).not.toHaveBeenCalled();
  });

  it("正式账号尚未建档取名时抛出 AuthRequiredError(profile_incomplete)", async () => {
    getSessionMock.mockResolvedValue({
      data: {
        session: {
          access_token: "real-jwt",
          user: { id: "u-1", is_anonymous: false },
        },
      },
    });
    selectMaybeSingleMock.mockResolvedValue({ data: null, error: null });

    await expect(ensureAuthSession()).rejects.toMatchObject({
      name: "AuthRequiredError",
      reason: "profile_incomplete",
    });
  });

  it("正式已建档账号正常返回会话，修改昵称仅走列级授权 UPDATE (username)", async () => {
    getSessionMock.mockResolvedValue({
      data: {
        session: {
          access_token: "real-jwt",
          user: { id: "u-1", is_anonymous: false },
        },
      },
    });
    selectMaybeSingleMock.mockResolvedValue({ data: { username: "阿凛" }, error: null });
    updateEqMock.mockResolvedValue({ error: null });

    const session = await ensureAuthSession();
    expect(session).toEqual({
      token: "real-jwt",
      user: { id: "u-1", username: "阿凛" },
      kind: "supabase",
    });

    const renamed = await updateNickname("新阿凛");
    expect(updateMock).toHaveBeenCalledWith({ username: "新阿凛" });
    expect(updateEqMock).toHaveBeenCalledWith("id", "u-1");
    expect(renamed.user.username).toBe("新阿凛");
  });
});
