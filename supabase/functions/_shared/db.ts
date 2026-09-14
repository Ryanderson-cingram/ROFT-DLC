import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

// 客户端类型从这里再出去一次：谁要它就 import 这里，npm 那个说明符只写在这一处
export type { SupabaseClient };

const url = Deno.env.get("SUPABASE_URL")!;

/** Client acting as the caller — RLS applies. */
export function userClient(req: Request): SupabaseClient {
  return createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    auth: { persistSession: false },
  });
}

/** Service-role client — bypasses RLS. Never expose its key to clients. */
export function serviceClient(): SupabaseClient {
  return createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
}
