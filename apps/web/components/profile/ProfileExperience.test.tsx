// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ACHIEVEMENTS } from "@roft/stats";
import { projectProfile, projectRecent, type DefRow } from "@/lib/profile-view";
import { ProfileExperience } from "./ProfileExperience";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    refresh: vi.fn(),
    replace: vi.fn(),
    push: vi.fn(),
  }),
}));

vi.mock("@/lib/game-client", () => ({
  updateNickname: vi.fn(async () => {}),
  signOutSession: vi.fn(async () => {}),
}));

const DEFS: DefRow[] = ACHIEVEMENTS.map((a, i) => ({
  id: a.id,
  tier: a.tier,
  mark: a.mark,
  name: a.name,
  descr: a.descr,
  stat_key: a.stat?.key ?? null,
  stat_goal: a.stat?.goal ?? null,
  sort: i,
  unlock_rate: 0.42,
}));

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("<ProfileExperience />", () => {
  it("渲染完整战绩并支持切换主题、筛选封泥、打开盖章弹层与互动掷骰", () => {
    const profile = projectProfile(
      {
        games: 42,
        wins: 28,
        draws: 1,
        streakCur: 3,
        streakBest: 5,
        bySkill: {
          "spade-1": { n: 20, w: 14 },
          "heart-1": { n: 12, w: 8 },
          "diamond-2": { n: 10, w: 6 },
          "god-ricin": { n: 2, w: 1 },
        },
        withAlly: { "u-ally": { n: 9, w: 7 } },
        vsPlayer: { "u-foe": { n: 10, w: 3 } },
        diceHist: [10, 12, 18],
        fastestWinTurns: 9,
        mostCardsOneTurn: 6,
        punishDeflectedMax: 12,
        unoCaught: 22,
      },
      ["first-game", "first-uno", "streak-3"],
      DEFS,
    );
    const recent = projectRecent([
      { finished_at: "2026-12-03T10:00:00Z", won: true, skill_id: "spade-1", turns: 13, hand_left: 0 },
      { finished_at: "2026-12-02T10:00:00Z", won: false, skill_id: "heart-1", turns: 19, hand_left: 2 },
    ]);

    const { container } = render(
      <ProfileExperience
        username="凛"
        createdAt="2026-07-29T00:00:00Z"
        isSelf={true}
        profile={profile}
        recent={recent}
        allyName="阿柴"
        nemesisName="老白"
        collectedGodIds={["god-ricin"]}
      />,
    );

    expect(screen.getByRole("heading", { level: 1, name: "凛" })).toBeTruthy();
    expect(screen.getByText("阿柴")).toBeTruthy();
    expect(screen.getByText("老白")).toBeTruthy();
    expect(screen.getByText("9 回合")).toBeTruthy();
    expect(screen.getByText("+12 张")).toBeTruthy();

    // 切换晨光 / 暮夜主题
    const root = container.querySelector(".pf-root")!;
    expect(root.getAttribute("data-pf-theme")).toBe("day");
    fireEvent.click(screen.getByRole("button", { name: "切换晨光或暮夜主题" }));
    expect(root.getAttribute("data-pf-theme")).toBe("night");
    expect(window.localStorage.getItem("roft.profile.theme")).toBe("night");

    // 互动掷三面骰
    const diceBtn = screen.getByRole("button", { name: "点击掷一颗三面骰试手气" });
    fireEvent.click(diceBtn);
    expect(["0", "1", "2"]).toContain(diceBtn.textContent);

    // 筛选封泥并打开落印弹层
    fireEvent.click(screen.getByRole("tab", { name: /神 \(/ }));
    expect(screen.getByText("万神殿")).toBeTruthy();
    expect(screen.queryByText("初登盘")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /万神殿/ }));
    expect(screen.getByRole("dialog", { name: "万神殿" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "收起手账" }));
    expect(screen.queryByRole("dialog", { name: "万神殿" })).toBeNull();
  });

  it("零对局空状态仍可优雅展示并保留精选展示卡与封泥墙", () => {
    const emptyProfile = projectProfile({}, [], DEFS);

    render(
      <ProfileExperience
        username="新牌友"
        createdAt="2026-12-04T00:00:00Z"
        isSelf={true}
        profile={emptyProfile}
        recent={null}
        allyName={null}
        nemesisName={null}
        collectedGodIds={[]}
      />,
    );

    expect(screen.getByText("打完第一场全真人对局，这里就会亮起来")).toBeTruthy();
    expect(screen.getByRole("link", { name: /回到大厅开一桌/ })).toBeTruthy();
    // 零局时右侧展示台回退展示精选纯原画技能卡
    expect(screen.getByRole("tab", { name: /恒心/ })).toBeTruthy();
    expect(screen.getByText(/已经盖下的 0 \/ 24 枚印章/)).toBeTruthy();
  });
});
