import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

/** 未登录可公开访问的路径前缀（登录、密码重置、技能图鉴）。 */
const PUBLIC_PATH_PREFIXES = ["/login", "/auth/reset", "/encyclopedia"] as const;

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

/**
 * Next 16 proxy：
 * - 纯本地无 Supabase 环境变量时自动放行，保留离线开发模式；
 * - 配置 Supabase 时刷新会话 cookie，并对非公开路由实施服务端登录拦截（同时拒绝历史残留的匿名会话），
 *   保留 `?next=` 以便登录后直达原房间/命盘链接。
 */
export async function proxy(request: NextRequest) {
  const response = NextResponse.next({ request });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return response;

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        for (const { name, value, options } of list) response.cookies.set(name, value, options);
      },
    },
  });

  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims as { sub?: string; is_anonymous?: boolean } | undefined;
  const hasRealAccount = Boolean(claims?.sub && !claims.is_anonymous);

  const { pathname, search } = request.nextUrl;
  if (!hasRealAccount && !isPublicPath(pathname)) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.search = "";
    if (pathname !== "/" || search) {
      loginUrl.searchParams.set("next", `${pathname}${search}`);
    }
    return NextResponse.redirect(loginUrl);
  }

  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js)$).*)"],
};
