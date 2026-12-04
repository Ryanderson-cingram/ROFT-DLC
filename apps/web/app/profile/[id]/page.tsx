import type { PlayerStats } from "@roft/stats";
import { notFound, redirect } from "next/navigation";
import { ProfileExperience } from "@/components/profile/ProfileExperience";
import { projectProfile, projectRecent, type DefRow, type RecentRow } from "@/lib/profile-view";
import { createClient } from "@/lib/supabase/server";
import "./profile.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "玩家手账 · ROFT-DLC" };

export default async function ProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
    redirect("/profile");
  }

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  const claims = auth?.claims as { sub?: string; is_anonymous?: boolean } | undefined;
  if (!claims?.sub || claims.is_anonymous) {
    redirect(`/login?next=${encodeURIComponent(`/profile/${id}`)}`);
  }

  const [me, statsRow, ownedRows, defRows, recentRows] = await Promise.all([
    supabase.from("profiles").select("id, username, created_at").eq("id", id).maybeSingle(),
    supabase.from("player_stats").select("stats").eq("user_id", id).maybeSingle(),
    supabase.from("player_achievements").select("achievement_id").eq("user_id", id),
    supabase.from("achievement_defs").select("id, tier, mark, name, descr, stat_key, stat_goal, sort, unlock_rate"),
    supabase
      .from("player_recent")
      .select("finished_at, won, skill_id, turns, hand_left")
      .eq("user_id", id)
      .order("finished_at", { ascending: false })
      .limit(20),
  ]);
  if (!me.data) notFound();

  const rawStats = (statsRow.data?.stats ?? null) as Partial<PlayerStats> | null;
  const profile = projectProfile(
    rawStats,
    (ownedRows.data ?? []).map((r) => r.achievement_id as string),
    (defRows.data ?? []) as DefRow[],
  );
  const recent = projectRecent((recentRows.data ?? []) as RecentRow[]);

  const relIds = [profile.nemesis?.userId, profile.ally?.userId].filter((x): x is string => !!x);
  const { data: relRows } = relIds.length
    ? await supabase.from("profiles").select("id, username").in("id", relIds)
    : { data: [] };
  const nameOf = (uid: string | undefined) =>
    uid ? ((relRows ?? []).find((r) => r.id === uid)?.username ?? "某位牌友") : null;

  const collectedGodIds = Object.keys(rawStats?.bySkill ?? {}).filter((sid) => sid.startsWith("god-"));

  return (
    <ProfileExperience
      username={me.data.username}
      createdAt={me.data.created_at}
      isSelf={claims.sub === id}
      profile={profile}
      recent={recent}
      allyName={nameOf(profile.ally?.userId)}
      nemesisName={nameOf(profile.nemesis?.userId)}
      collectedGodIds={collectedGodIds}
    />
  );
}
