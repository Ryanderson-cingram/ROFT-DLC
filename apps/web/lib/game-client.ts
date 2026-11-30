"use client";

import { useEffect, useRef, useState } from "react";
import type { RulePack } from "@roft/engine";
import {
  createBrowserSocketFactory,
  GameStore,
  GameTransport,
  type GameStoreState,
} from "@roft/client-core";
import { createClient as createSupabaseBrowserClient } from "./supabase/client";

export interface AuthSession {
  token: string;
  user: { id: string; username: string };
  kind: "guest" | "supabase";
}

export interface ActiveProfile {
  id: string;
  username: string;
  kind: "guest" | "supabase";
}

export type AuthRequiredReason = "unauthenticated" | "anonymous_disabled" | "profile_incomplete";

/** 需要跳转到 `/login` 完成正式账号登录或首次取名时抛出的强类型错误。 */
export class AuthRequiredError extends Error {
  readonly reason: AuthRequiredReason;

  constructor(reason: AuthRequiredReason) {
    super(
      reason === "profile_incomplete"
        ? "请先完成牌桌昵称设置"
        : reason === "anonymous_disabled"
          ? "匿名登录已关闭，请登录正式账号"
          : "请先登录账号",
    );
    this.name = "AuthRequiredError";
    this.reason = reason;
  }
}

const STORAGE_KEY = "roft_guest_session_v1";
const DEFAULT_NICKNAMES = ["阿凛", "阿柴", "小满", "老白", "青霜", "墨影", "星野", "南风"];

/** 判断前端是否配置了云端 Supabase 环境变量（配置时强制走正式账号登录体系）。 */
export function hasSupabaseConfig(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() &&
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim(),
  );
}

/** 规范化昵称以满足 `public.profiles` 的 `char_length(username) between 2 and 24` 约束。 */
export function normalizeUsername(raw?: string): string {
  const cleaned = (raw ?? "").trim().replace(/[\r\n\t:]/g, "").slice(0, 24);
  if (cleaned.length >= 2) return cleaned;
  if (cleaned.length === 1) return `玩家${cleaned}`;
  const pick = DEFAULT_NICKNAMES[Math.floor(Math.random() * DEFAULT_NICKNAMES.length)];
  const suffix = Math.floor(10 + Math.random() * 90);
  return `${pick}${suffix}`;
}

/** 推导游戏网关的 HTTP 与 WebSocket 地址（兼容本地开发与海外线上部署）。 */
export function gameServerUrls(): { httpBase: string; wsUrl: string } {
  const configured = process.env.NEXT_PUBLIC_GAME_SERVER_URL?.trim();
  const httpBase = (
    configured ||
    (typeof window !== "undefined" ? `${window.location.protocol}//${window.location.hostname}:8787` : "http://localhost:8787")
  ).replace(/\/$/, "");
  const wsUrl = httpBase.replace(/^http/i, "ws") + "/ws";
  return { httpBase, wsUrl };
}

export function loadStoredSession(): AuthSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthSession;
    if (parsed && typeof parsed.token === "string" && parsed.user?.id && parsed.user?.username) {
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function saveStoredSession(session: AuthSession): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch {
    // ignore storage errors
  }
}

export function clearStoredSession(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

async function safeFetch(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    const { httpBase } = gameServerUrls();
    throw new Error(`无法连接游戏网关 (${httpBase})，请先启动 apps/server`);
  }
}

export async function issueGuestSession(username?: string): Promise<AuthSession> {
  const { httpBase } = gameServerUrls();
  const res = await safeFetch(`${httpBase}/api/auth/guest`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(username ? { username } : {}),
  });
  if (!res.ok) {
    throw new Error(`本地游客登录失败 (${res.status})`);
  }
  const data = (await res.json()) as { token: string; user: { id: string; username: string } };
  const session: AuthSession = { token: data.token, user: data.user, kind: "guest" };
  saveStoredSession(session);
  return session;
}

/**
 * 云端正式账号会话校验（已关闭匿名登录）：
 * 1. 无会话 → 抛 `AuthRequiredError("unauthenticated")`；
 * 2. 历史残留匿名会话（`is_anonymous`）→ 清理退出并抛 `AuthRequiredError("anonymous_disabled")`；
 * 3. 已登录但尚未在 `/login` 完成取名建档 → 抛 `AuthRequiredError("profile_incomplete")`；
 * 4. 仅在显式调用 `updateNickname` 时走列级授权 `UPDATE (username)` 更新昵称。
 */
async function ensureSupabaseSession(renameTo?: string): Promise<AuthSession> {
  const supabase = createSupabaseBrowserClient();
  let {
    data: { session },
  } = await supabase.auth.getSession();

  if (session && session.expires_at && session.expires_at * 1000 - Date.now() < 60_000) {
    const refreshed = await supabase.auth.refreshSession();
    if (refreshed.data.session) session = refreshed.data.session;
  }

  if (!session) {
    throw new AuthRequiredError("unauthenticated");
  }

  if (session.user.is_anonymous) {
    await supabase.auth.signOut();
    throw new AuthRequiredError("anonymous_disabled");
  }

  const uid = session.user.id;
  const { data: profile, error: profileReadErr } = await supabase
    .from("profiles")
    .select("username")
    .eq("id", uid)
    .maybeSingle();

  if (profileReadErr) {
    throw new Error(`读取玩家档案失败：${profileReadErr.message}`);
  }

  let username = (profile?.username as string | undefined) ?? "";
  if (!username) {
    throw new AuthRequiredError("profile_incomplete");
  }

  if (renameTo !== undefined) {
    const nextName = renameTo.trim();
    if (nextName.length < 2 || nextName.length > 24) {
      throw new Error("昵称需要 2–24 个字");
    }
    if (nextName !== username) {
      const { error: updateErr } = await supabase
        .from("profiles")
        .update({ username: nextName })
        .eq("id", uid);
      if (updateErr) {
        throw new Error(`更新玩家昵称失败：${updateErr.message}`);
      }
      username = nextName;
    }
  }

  return {
    token: session.access_token,
    user: { id: uid, username },
    kind: "supabase",
  };
}

/** 读取当前已登录且已建档的玩家概要（大厅与导航栏展示用，绝不触发匿名注册）。 */
export async function loadActiveProfile(): Promise<ActiveProfile | null> {
  if (hasSupabaseConfig()) {
    try {
      const session = await ensureSupabaseSession();
      return { id: session.user.id, username: session.user.username, kind: "supabase" };
    } catch {
      return null;
    }
  }
  const cached = loadStoredSession();
  return cached ? { id: cached.user.id, username: cached.user.username, kind: "guest" } : null;
}

/** 退出当前登录态（云端退出 Supabase Auth；本地清除开发游客缓存）。 */
export async function signOutSession(): Promise<void> {
  clearStoredSession();
  if (hasSupabaseConfig()) {
    await createSupabaseBrowserClient().auth.signOut();
  }
}

/** 修改昵称：云端模式严格通过 `UPDATE (username)` 修改当前档案；本地开发模式重签游客令牌。 */
export async function updateNickname(rawName: string): Promise<AuthSession> {
  const trimmed = rawName.trim();
  if (trimmed.length < 2 || trimmed.length > 24) {
    throw new Error("昵称需要 2–24 个字");
  }
  if (hasSupabaseConfig()) {
    return ensureSupabaseSession(trimmed);
  }
  return issueGuestSession(trimmed);
}

/** 获取可用登录态：云端强制走正式 Supabase 账号；纯本地无 Supabase 时走开发游客模式。 */
export async function ensureAuthSession(): Promise<AuthSession> {
  if (hasSupabaseConfig()) {
    return ensureSupabaseSession();
  }

  const cached = loadStoredSession();
  if (cached) {
    try {
      const { httpBase } = gameServerUrls();
      const check = await fetch(`${httpBase}/api/auth/me`, {
        headers: { Authorization: `Bearer ${cached.token}` },
      });
      if (check.ok || check.status !== 401) return cached;
    } catch {
      // 网络抖动时保留本地缓存，避免静默换号丢失进行中牌局
      return cached;
    }
  }
  return issueGuestSession(normalizeUsername());
}

export async function createRoomViaGateway(rulePack: RulePack): Promise<{
  code: string;
  roomId: string;
  session: AuthSession;
}> {
  const session = await ensureAuthSession();
  const { httpBase } = gameServerUrls();
  const res = await safeFetch(`${httpBase}/api/rooms`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session.token}`,
    },
    body: JSON.stringify({ rulePack }),
  });
  if (res.status === 401) {
    throw new AuthRequiredError("unauthenticated");
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { reason?: string };
    throw new Error(err.reason ?? `创建房间失败 (${res.status})`);
  }
  const data = (await res.json()) as { code: string; roomId: string };
  return { ...data, session };
}

export async function previewRoomViaGateway(code: string): Promise<{
  code: string;
  status: "lobby" | "playing" | "finished";
  rulePack: RulePack;
  memberCount: number;
  maxSeats: number;
} | null> {
  const { httpBase } = gameServerUrls();
  const res = await safeFetch(`${httpBase}/api/rooms/${encodeURIComponent(code.toUpperCase())}`);
  if (!res.ok) return null;
  return res.json();
}

/**
 * 订阅房间实时状态的 React Hook：
 * 底层完全由 `@roft/client-core` 的 `GameStore` 驱动；当未登录或匿名会话被拒时置位 `authRequired`。
 */
export function useRoomGameStore(roomCode: string): {
  store: GameStore | null;
  state: GameStoreState | null;
  authError: string | null;
  authRequired: boolean;
} {
  const storeRef = useRef<GameStore | null>(null);
  const [state, setState] = useState<GameStoreState | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(false);

  useEffect(() => {
    let disposed = false;
    let joined = false;
    const { wsUrl } = gameServerUrls();

    const transport = new GameTransport({
      url: wsUrl,
      createSocket: createBrowserSocketFactory(),
      getToken: async () => {
        const s = await ensureAuthSession();
        return s.token;
      },
    });
    const store = new GameStore(transport);
    storeRef.current = store;
    setState(store.getState());
    setAuthError(null);
    setAuthRequired(false);

    const unsub = store.subscribe(() => {
      if (disposed) return;
      const next = store.getState();
      setState(next);
      if (next.error?.kind === "auth" && next.error.reason === "unauthenticated") {
        setAuthRequired(true);
      }
      if (next.connection === "connected" && !joined && !next.room) {
        joined = true;
        void store.joinRoom(roomCode.toUpperCase());
      }
    });

    const onVisible = () => {
      if (document.visibilityState === "visible") store.resume();
    };
    document.addEventListener("visibilitychange", onVisible);

    ensureAuthSession()
      .then(() => {
        if (!disposed) store.connect();
      })
      .catch((err) => {
        if (disposed) return;
        if (err instanceof AuthRequiredError) {
          setAuthRequired(true);
          return;
        }
        setAuthError(err instanceof Error ? err.message : "连接游戏服务器失败");
      });

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisible);
      unsub();
      store.destroy();
      storeRef.current = null;
    };
  }, [roomCode]);

  return { store: storeRef.current, state, authError, authRequired };
}
