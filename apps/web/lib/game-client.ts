"use client";

import { useEffect, useRef, useState } from "react";
import type { RulePack } from "@roft/engine";
import type { ClientEvent } from "@roft/protocol";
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

const STORAGE_KEY = "roft_guest_session_v1";
const DEFAULT_NICKNAMES = ["阿凛", "阿柴", "小满", "老白", "青霜", "墨影", "星野", "南风"];

/** 判断前端是否配置了云端 Supabase 环境变量（配置时优先走 Supabase Auth + 匿名登录）。 */
export function hasSupabaseConfig(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() &&
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim(),
  );
}

/** 规范化昵称以满足 `public.profiles` 的 `char_length(username) between 2 and 24` 约束。 */
export function normalizeUsername(raw?: string): string {
  const cleaned = (raw ?? "").trim().replace(/[\r\n\t:]/g, "").slice(0, 16);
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
    throw new Error(`游客登录失败 (${res.status})`);
  }
  const data = (await res.json()) as { token: string; user: { id: string; username: string } };
  const session: AuthSession = { token: data.token, user: data.user, kind: "guest" };
  saveStoredSession(session);
  return session;
}

/**
 * 云端模式（已配置 Supabase）：
 * 1. 优先复用已有 Supabase 登录态（兼容 `/login` 注册账号与之前的匿名账号）；
 * 2. 未登录时自动触发 Supabase 匿名登录（`signInAnonymously`），拿到真实 UUID + JWT；
 * 3. 自动确保 `public.profiles` 中存在合规记录（2–24 字符），与 `SupabaseRoomStore` 外键 100% 兼容。
 */
async function ensureSupabaseSession(preferredName?: string): Promise<AuthSession> {
  const supabase = createSupabaseBrowserClient();
  let {
    data: { session },
  } = await supabase.auth.getSession();

  // 即将过期或缺失时尝试刷新一次
  if (session && session.expires_at && session.expires_at * 1000 - Date.now() < 60_000) {
    const refreshed = await supabase.auth.refreshSession();
    if (refreshed.data.session) session = refreshed.data.session;
  }

  if (!session) {
    const fallbackName = normalizeUsername(preferredName);
    const { data, error } = await supabase.auth.signInAnonymously({
      options: { data: { username: fallbackName } },
    });
    if (error || !data.session) {
      const msg = error?.message ?? "";
      if (/anonymous/i.test(msg)) {
        throw new Error("云端 Supabase 尚未开启匿名登录（Anonymous Sign-Ins），请先开启或前往 /login 登录");
      }
      throw new Error(`账号登录失败：${msg || "无法建立会话"}`);
    }
    session = data.session;
  }

  const uid = session.user.id;
  const { data: profile } = await supabase
    .from("profiles")
    .select("username")
    .eq("id", uid)
    .maybeSingle();

  let username = (profile?.username as string | undefined) ?? "";
  const wantUpdate =
    Boolean(preferredName && preferredName.trim().length > 0) &&
    normalizeUsername(preferredName) !== username;

  if (!username || wantUpdate) {
    const nextName = normalizeUsername(
      preferredName ?? (typeof session.user.user_metadata?.username === "string" ? session.user.user_metadata.username : undefined),
    );
    const { error: upsertErr } = await supabase
      .from("profiles")
      .upsert({ id: uid, username: nextName }, { onConflict: "id" });
    if (upsertErr) {
      throw new Error(`初始化玩家档案失败：${upsertErr.message}`);
    }
    username = nextName;
  }

  return {
    token: session.access_token,
    user: { id: uid, username },
    kind: "supabase",
  };
}

/** 读取当前已存在的登录昵称（大厅首屏展示用，不主动触发匿名注册）。 */
export async function loadActiveNickname(): Promise<string | null> {
  if (hasSupabaseConfig()) {
    try {
      const supabase = createSupabaseBrowserClient();
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) return null;
      const { data: profile } = await supabase
        .from("profiles")
        .select("username")
        .eq("id", session.user.id)
        .maybeSingle();
      if (typeof profile?.username === "string" && profile.username) return profile.username;
      if (typeof session.user.user_metadata?.username === "string") {
        return session.user.user_metadata.username;
      }
      return null;
    } catch {
      return null;
    }
  }
  return loadStoredSession()?.user.username ?? null;
}

/** 修改昵称：云端模式直接更新同一用户的 `profiles.username`，本地游客模式重签游客令牌。 */
export async function updateNickname(rawName: string): Promise<AuthSession> {
  const normalized = normalizeUsername(rawName);
  if (hasSupabaseConfig()) {
    return ensureSupabaseSession(normalized);
  }
  return issueGuestSession(normalized);
}

/** 获取可用登录态：云端优先走 Supabase Auth（含匿名登录），纯本地无 Supabase 时走签名游客令牌。 */
export async function ensureAuthSession(preferredName?: string): Promise<AuthSession> {
  if (hasSupabaseConfig()) {
    return ensureSupabaseSession(preferredName);
  }

  const cached = loadStoredSession();
  if (cached && (!preferredName || preferredName.trim() === cached.user.username)) {
    try {
      const { httpBase } = gameServerUrls();
      const check = await fetch(`${httpBase}/api/auth/me`, {
        headers: { Authorization: `Bearer ${cached.token}` },
      });
      if (check.ok) return cached;
      if (check.status !== 401) return cached;
    } catch {
      // 网络抖动时保留本地缓存，避免静默换号丢失进行中牌局
      return cached;
    }
  }
  return issueGuestSession(preferredName);
}

export async function createRoomViaGateway(rulePack: RulePack, preferredName?: string): Promise<{
  code: string;
  roomId: string;
  session: AuthSession;
}> {
  const session = await ensureAuthSession(preferredName);
  const { httpBase } = gameServerUrls();
  const res = await safeFetch(`${httpBase}/api/rooms`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session.token}`,
    },
    body: JSON.stringify({ rulePack }),
  });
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

/** 分页拉取更早的房间行动记录（服务端按当前座位脱敏投影）。 */
export async function fetchOlderRoomEvents(
  code: string,
  beforeSeq?: number,
  limit = 30,
): Promise<{ events: ClientEvent[]; hasMore: boolean }> {
  const session = await ensureAuthSession();
  const { httpBase } = gameServerUrls();
  const params = new URLSearchParams({ limit: String(limit) });
  if (typeof beforeSeq === "number") params.set("beforeSeq", String(beforeSeq));
  const res = await safeFetch(
    `${httpBase}/api/rooms/${encodeURIComponent(code.toUpperCase())}/events?${params.toString()}`,
    {
      headers: { Authorization: `Bearer ${session.token}` },
    },
  );
  if (!res.ok) return { events: [], hasMore: false };
  return (await res.json()) as { events: ClientEvent[]; hasMore: boolean };
}

/**
 * 订阅房间实时状态的 React Hook：
 * 底层完全由 `@roft/client-core` 的 `GameStore` 驱动，Web 与未来 Taro 4 小程序逻辑 100% 一致。
 */
export function useRoomGameStore(roomCode: string): {
  store: GameStore | null;
  state: GameStoreState | null;
  authError: string | null;
} {
  const storeRef = useRef<GameStore | null>(null);
  const [state, setState] = useState<GameStoreState | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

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

    const unsub = store.subscribe(() => {
      if (disposed) return;
      const next = store.getState();
      setState(next);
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
        if (!disposed) {
          setAuthError(err instanceof Error ? err.message : "连接游戏服务器失败");
        }
      });

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisible);
      unsub();
      store.destroy();
      storeRef.current = null;
    };
  }, [roomCode]);

  return { store: storeRef.current, state, authError };
}
