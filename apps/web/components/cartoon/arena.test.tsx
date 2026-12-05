import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyAction,
  projectView,
  type Action,
  type Card,
  type ClientSnapshot,
  type GameState,
  type SnapshotPlayer,
} from "@roft/engine";
import type { RoomMember } from "@roft/protocol";
import { ArenaView } from "./ArenaView";

afterEach(() => {
  cleanup();
});

const MEMBERS: RoomMember[] = [
  { seat: 0, userId: "u0", username: "凛", ready: true, isBot: false, online: true },
  { seat: 1, userId: "u1", username: "阿柴", ready: true, isBot: true, online: true },
  { seat: 2, userId: "u2", username: "小满", ready: true, isBot: true, online: true },
  { seat: 3, userId: "u3", username: "老白", ready: true, isBot: true, online: true },
];

function makePlayer(
  overrides: Partial<SnapshotPlayer> & { seat: number; userId: string },
): SnapshotPlayer {
  return {
    handCount: 5,
    saidUno: false,
    skillId: "spade-1",
    revealed: true,
    marks: {},
    marksSpent: {},
    statuses: [],
    activatedThisTurn: false,
    ascensions: 0,
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<ClientSnapshot> = {}): ClientSnapshot {
  const hand: Card[] = [
    { id: "c1", color: "R", face: "3" },
    { id: "c2", color: null, face: "+4" },
    { id: "c3", color: "B", face: "7" },
  ];
  const top: Card = { id: "top", color: "R", face: "5" };
  return {
    version: 5,
    phase: "turnStart",
    youSeat: 0,
    yourHand: hand,
    players: [
      makePlayer({ seat: 0, userId: "u0", handCount: 3, skillId: "spade-1", marks: { 盗: 2 } }),
      makePlayer({ seat: 1, userId: "u1", handCount: 4, skillId: "heart-1" }),
      makePlayer({
        seat: 2,
        userId: "u2",
        handCount: 1,
        skillId: "diamond-3",
        marks: { 魂: 3 },
        statuses: [{ id: "封印", bySeat: 3 }],
      }),
      makePlayer({ seat: 3, userId: "u3", handCount: 5, skillId: "diamond-2" }),
    ],
    currentSeat: 0,
    direction: 1,
    activeColor: "R",
    playedTop: top,
    followFace: "5",
    canPlayMultiple: false,
    wildColorLock: null,
    discardPile: [],
    playedPile: [top],
    marksCap: { 魂: 6, 盗: 5, 异: 6 },
    drawPileCount: 92,
    chosen: {},
    legalActions: [
      { type: "playCards", seat: 0, cardIds: ["c1"] },
      { type: "playCards", seat: 0, cardIds: ["c2"] },
      { type: "drawCard", seat: 0 },
      { type: "catchUno", seat: 0, target: 2 },
      { type: "activateSkill", seat: 0, effectKey: "1" },
    ],
    disabledReasons: {},
    ...overrides,
  };
}

function renderArena(
  snapshot: ClientSnapshot,
  overrides: Partial<Parameters<typeof ArenaView>[0]> = {},
) {
  const handlers = {
    onExit: vi.fn(),
    onDispatch: vi.fn(),
    onPlayCards: vi.fn(),
    onStartPickMany: vi.fn(),
    onTogglePendingCard: vi.fn(),
    onConfirmPickMany: vi.fn(),
    onPickColor: vi.fn(),
    onPickShuffleMode: vi.fn(),
    onPickDeclaration: vi.fn(),
    onCancelPending: vi.fn(),
    onClearError: vi.fn(),
    ...overrides,
  };
  const view = render(
    <ArenaView
      roomCode="KX7Q2M"
      snapshot={snapshot}
      members={MEMBERS}
      events={[]}
      pending={null}
      cues={[]}
      error={null}
      {...handlers}
    />,
  );
  return { ...view, ...handlers };
}

describe("ArenaView v4 卡通规范与真引擎交互", () => {
  it("底部三栏（左 Profile+外露发动 ｜ 中手牌滚轮横滑 ｜ 右 UNO!）+ 抓按钮同款红金样式", () => {
    const snap = makeSnapshot();
    const { onDispatch } = renderArena(snap);

    const trio = screen.getByTestId("dock-trio");
    expect(trio.children.length).toBe(3);
    expect(screen.getByTestId("self-profile-dock")).toBeTruthy();
    expect(screen.getByTestId("hand-rail")).toBeTruthy();
    expect(screen.getByTestId("uno-btn").className).toContain("action-orb-red");

    const catchBtn = screen.getByRole("button", { name: "抓 小满 漏喊 UNO" });
    expect(catchBtn.textContent).toBe("抓");
    expect(catchBtn.className).toContain("action-orb-red");
    fireEvent.click(catchBtn);
    expect(onDispatch).toHaveBeenCalledWith({ type: "catchUno", seat: 0, target: 2 });

    const castBtn = screen.getByTestId("self-cast-btn");
    fireEvent.click(castBtn);
    expect(onDispatch).toHaveBeenCalledWith({ type: "activateSkill", seat: 0, effectKey: "1" });

    const vp = screen.getByTestId("hand-viewport");
    Object.defineProperty(vp, "scrollWidth", { value: 900, configurable: true });
    Object.defineProperty(vp, "clientWidth", { value: 300, configurable: true });
    vp.scrollLeft = 0;
    fireEvent.wheel(vp, { deltaY: 120 });
    expect(vp.scrollLeft).toBe(120);
  });

  it("正统 UNO 变色牌采用炭黑底且无扑克花色，且手牌为单层卡面（杜绝卡套卡）；点击对手名牌裸出技能卡", () => {
    const snap = makeSnapshot();
    const { container } = renderArena(snap);

    // 守门：每张手牌按钮本身就是 .play-card，内部严禁再嵌套 .play-card（零卡套卡）
    const handCards = container.querySelectorAll(".hand-arc .play-card");
    expect(handCards.length).toBe(3);
    handCards.forEach((el) => {
      expect(el.querySelector(".play-card")).toBeNull();
    });

    const wildCard = container.querySelector('.hand-arc [data-color="W"]');
    expect(wildCard).not.toBeNull();
    expect(wildCard?.textContent ?? "").not.toMatch(/[♠♥♦♣]/);

    expect(screen.getByText("魂 3")).toBeTruthy();
    expect(screen.getByText("⛓ 封印")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "查看 小满 的技能与状态" }));
    const dialog = screen.getByRole("dialog", { name: "小满 的技能详情" });
    expect(dialog.textContent).toContain("影歌");
    expect(dialog.textContent).toContain("♦");
    expect(dialog.textContent).toContain("3");
    expect(dialog.textContent).toContain("魂 3");
    expect(dialog.textContent).toContain("⛓ 封印(老白)");
  });

  it("多选项主动技能（吟游 ♣5 四曲）点击外露发动钮弹出居中统一 Popup 弹窗，且显示全场光环徽章", () => {
    const actions: Action[] = [
      { type: "activateSkill", seat: 0, effectKey: "战争序" },
      { type: "activateSkill", seat: 0, effectKey: "樱时雨" },
      { type: "activateSkill", seat: 0, effectKey: "活泼板" },
      { type: "activateSkill", seat: 0, effectKey: "行进曲" },
    ];
    const snap = makeSnapshot({
      players: [
        makePlayer({ seat: 0, userId: "u0", skillId: "club-5" }),
        makePlayer({ seat: 1, userId: "u1" }),
        makePlayer({ seat: 2, userId: "u2" }),
      ],
      chosen: { "club-5": { key: "战争序", seat: 0 } },
      legalActions: actions,
    });

    const { onDispatch } = renderArena(snap);
    expect(screen.getByTestId("global-aura-bar").textContent).toContain("战争序");

    fireEvent.click(screen.getByTestId("self-cast-btn"));
    const dialog = screen.getByTestId("skill-options-modal");
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.querySelectorAll(".skill-option-grid button").length).toBe(4);

    fireEvent.click(screen.getByRole("button", { name: /樱时雨/ }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: "activateSkill",
      seat: 0,
      effectKey: "樱时雨",
    });
    expect(screen.queryByTestId("skill-options-modal")).toBeNull();
  });

  it("+8 惩罚链弹窗展示脉冲总数、分段链、吃下按钮并允许叠加", () => {
    const snap = makeSnapshot({
      punish: {
        total: 8,
        initiator: 3,
        segments: [
          { seat: 3, face: "+4", draw: 4, color: "R" },
          { seat: 1, face: "+4", draw: 4, color: "R" },
        ],
      },
      activeWindow: {
        id: "w-punish",
        type: "punishStack",
        actors: [0],
        deadline: new Date(Date.now() + 10_000).toISOString(),
        defaultChoice: "accept",
        resume: "afterPlay",
        context: {},
      },
      legalActions: [
        { type: "playCards", seat: 0, cardIds: ["c2"] },
        { type: "respond", seat: 0, windowId: "w-punish", choice: "accept" },
      ],
    });

    const { onDispatch } = renderArena(snap);
    expect(screen.getByTestId("penalty-total").textContent).toBe("+8");
    const chain = screen.getByTestId("punish-chain").textContent ?? "";
    expect(chain).toContain("老白 +4");
    expect(chain).toContain("阿柴 +4");

    fireEvent.click(screen.getByRole("button", { name: /吃/ }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: "respond",
      seat: 0,
      windowId: "w-punish",
      choice: "accept",
    });
  });

  it("直连真实 @roft/engine 开局 -> 选技能 -> 进入牌桌零报错", () => {
    let seed = 42;
    const rng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    let state: GameState = {
      version: 0,
      phase: "lobby",
      seats: [{ userId: "u0" }, { userId: "u1" }, { userId: "u2" }],
      config: { rulePack: "gods", skillDraft: "draft3" },
    };
    const r0 = applyAction(
      state,
      { type: "startGame", seat: 0 },
      { rng, now: "2026-11-30T00:00:00.000Z" },
    );
    expect(r0.rejected).toBeUndefined();
    state = r0.state;

    const draftSnap = projectView(state, 0);
    const { rerender } = renderArena(draftSnap);
    expect(screen.getByRole("dialog", { name: "选择你的技能" })).toBeTruthy();

    for (const seat of [0, 1, 2]) {
      const snap = projectView(state, seat);
      const pick = snap.legalActions.find((a) => a.type === "respond");
      expect(pick).toBeDefined();
      const res = applyAction(state, pick!, {
        rng,
        now: `2026-11-30T00:00:0${seat + 1}.000Z`,
      });
      expect(res.rejected).toBeUndefined();
      state = res.state;
    }

    const liveSnap = projectView(state, 0);
    expect(liveSnap.phase).toBe("turnStart");
    expect(liveSnap.yourHand).toHaveLength(7);

    rerender(
      <ArenaView
        roomCode="LIVE01"
        snapshot={liveSnap}
        members={MEMBERS.slice(0, 3)}
        events={[]}
        pending={null}
        cues={[]}
        error={null}
        onExit={vi.fn()}
        onDispatch={vi.fn()}
        onPlayCards={vi.fn()}
        onStartPickMany={vi.fn()}
        onTogglePendingCard={vi.fn()}
        onConfirmPickMany={vi.fn()}
        onPickColor={vi.fn()}
        onPickShuffleMode={vi.fn()}
        onPickDeclaration={vi.fn()}
        onCancelPending={vi.fn()}
        onClearError={vi.fn()}
      />,
    );
    expect(screen.getAllByRole("button", { name: /查看 .* 的技能与状态/ })).toHaveLength(2);
    expect(screen.getByRole("group", { name: "你的手牌" }).querySelectorAll("button").length).toBe(
      7,
    );
  });

  it("单击抬起待选、点空白区域收回、双击同一张牌直接出牌，且出牌按钮为大号 CTA", () => {
    const snap = makeSnapshot();
    const { container, onPlayCards } = renderArena(snap);

    const red3 = screen.getByRole("button", { name: "红 3" });
    // 第一下：抬起待选，并显示大号「出牌」按钮
    fireEvent.click(red3);
    expect(red3.className).toContain("is-picked");
    const playBtn = screen.getByRole("button", { name: "出牌" });
    expect(playBtn.className).toContain("btn--cta");

    // 点击空白桌布区域：待选牌收回，「出牌」按钮消失
    const stage = container.querySelector(".stage")!;
    fireEvent.click(stage);
    expect(red3.className).not.toContain("is-picked");
    expect(screen.queryByRole("button", { name: "出牌" })).toBeNull();
    expect(onPlayCards).not.toHaveBeenCalled();

    // 再点两下同一张牌：直接出牌
    fireEvent.click(red3);
    expect(red3.className).toContain("is-picked");
    fireEvent.click(red3);
    expect(onPlayCards).toHaveBeenCalledTimes(1);
    expect(onPlayCards).toHaveBeenCalledWith([{ id: "c1", color: "R", face: "3" }]);
  });

  it("无牌可出必摸态：摸牌堆出现强引导脉冲动画（无浮字气泡），底部同步出现大号「摸一张牌」按钮", () => {
    const snap = makeSnapshot({
      legalActions: [{ type: "drawCard", seat: 0 }],
    });
    const { onDispatch } = renderArena(snap);

    const pileBtn = screen.getByTestId("draw-pile-btn");
    expect(pileBtn.className).toContain("is-urgent");
    expect(screen.queryByTestId("draw-callout")).toBeNull();

    const drawCta = screen.getByTestId("draw-cta-btn");
    expect(drawCta.className).toContain("btn--cta");
    fireEvent.click(drawCta);
    expect(onDispatch).toHaveBeenCalledWith({ type: "drawCard", seat: 0 });
  });

  it("消费 EventCue 队列呈现非阻塞演出，新摸到的不可出牌在动效结束后自动卸掉 is-new-draw 且保持 disabled", () => {
    vi.useFakeTimers();
    try {
      const onAckCue = vi.fn();
      const snap = makeSnapshot();
      const { rerender } = renderArena(snap, {
        cues: [
          {
            id: "cue:5:1:cardDraw",
            seq: 1,
            kind: "card_draw",
            seat: 0,
            count: 1,
            cards: [{ id: "c3", color: "B", face: "7" }],
            durationMs: 200,
            blocking: false,
          },
          {
            id: "cue:5:2:unoCalled",
            seq: 2,
            kind: "uno_alert",
            seat: 1,
            variant: "called",
            durationMs: 200,
            blocking: false,
          },
        ],
        onAckCue,
      });

      expect(screen.getByTestId("cue-stage").textContent).toContain("阿柴 UNO!");
      const blue7 = screen.getByRole("button", { name: "蓝 7" }) as HTMLButtonElement;
      expect(blue7.disabled).toBe(true);
      expect(blue7.className).toContain("is-new-draw");

      // 模拟 200ms 时 ackCue 清空 cues（验证独立定时器不会被误取消）
      act(() => {
        vi.advanceTimersByTime(220);
      });
      expect(onAckCue).toHaveBeenCalledWith("cue:5:1:cardDraw");
      rerender(
        <ArenaView
          roomCode="KX7Q2M"
          snapshot={snap}
          members={MEMBERS}
          events={[]}
          pending={null}
          cues={[]}
          error={null}
          onExit={vi.fn()}
          onDispatch={vi.fn()}
          onPlayCards={vi.fn()}
          onStartPickMany={vi.fn()}
          onTogglePendingCard={vi.fn()}
          onConfirmPickMany={vi.fn()}
          onPickColor={vi.fn()}
          onPickShuffleMode={vi.fn()}
          onPickDeclaration={vi.fn()}
          onCancelPending={vi.fn()}
          onAckCue={onAckCue}
          onClearError={vi.fn()}
        />,
      );

      // 满 440ms 后 is-new-draw 必须清除，且牌保持 disabled
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(blue7.className).not.toContain("is-new-draw");
      expect(blue7.disabled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("定色弹窗保持手牌在遮罩之上清晰可见（dock--above-scrim + hand-rail--peek），且主色锁生效", () => {
    const snap = makeSnapshot({ wildColorLock: "G" });
    const { container } = renderArena(snap, {
      pending: { kind: "color", cards: [{ id: "c2", color: null, face: "+4" }] },
    });

    const dock = container.querySelector(".dock")!;
    expect(dock.className).toContain("dock--above-scrim");
    expect(dock.className).not.toContain("dock--dim");
    expect(screen.getByTestId("hand-rail").className).toContain("hand-rail--peek");

    // 锁定绿色时，四色位置不变，红/蓝/黄花瓣禁用置灰，仅绿高亮可选
    const redPetal = screen.getByRole("button", { name: "红" }) as HTMLButtonElement;
    const bluePetal = screen.getByRole("button", { name: "蓝" }) as HTMLButtonElement;
    const yellowPetal = screen.getByRole("button", { name: "黄" }) as HTMLButtonElement;
    const greenPetal = screen.getByRole("button", { name: "绿" }) as HTMLButtonElement;
    expect(redPetal.disabled).toBe(true);
    expect(bluePetal.disabled).toBe(true);
    expect(yellowPetal.disabled).toBe(true);
    expect(greenPetal.disabled).toBe(false);
    expect(greenPetal.className).toContain("is-only-allowed");
    expect(redPetal.className).not.toContain("is-only-allowed");
  });

  it("近卫 handOver 窗口提供「不交牌」按钮且技能裸卡弹窗无「轻触关闭」按钮", () => {
    const snap = makeSnapshot({
      activeWindow: {
        id: "w-ho",
        type: "handOver",
        actors: [0],
        deadline: new Date(Date.now() + 20_000).toISOString(),
        defaultChoice: "keep",
        resume: "turnStart",
        context: { max: 2, target: 1 },
      },
      legalActions: [
        { type: "respond", seat: 0, windowId: "w-ho", choice: "give", cardIds: [] },
        { type: "respond", seat: 0, windowId: "w-ho", choice: "keep" },
      ],
    });
    const { onDispatch } = renderArena(snap, {
      pending: { kind: "pickMany", purpose: "handOver", picked: [], min: 1, max: 2 },
    });

    const keepBtn = screen.getByRole("button", { name: "不交牌" });
    fireEvent.click(keepBtn);
    expect(onDispatch).toHaveBeenCalledWith({
      type: "respond",
      seat: 0,
      windowId: "w-ho",
      choice: "keep",
    });

    fireEvent.click(screen.getByRole("button", { name: "查看 小满 的技能与状态" }));
    expect(screen.queryByRole("button", { name: "轻触关闭" })).toBeNull();
  });

  it("非接管掷骰复用强袭同款弹窗舞台：不自动一闪而过，点「确认」零网络请求并按 FIFO 推进下一条", () => {
    vi.useFakeTimers();
    try {
      const onAckCue = vi.fn();
      const snap = makeSnapshot();
      const { onDispatch } = renderArena(snap, {
        onAckCue,
        cues: [
          {
            id: "cue:6:1:diceRolled",
            seq: 1,
            roomVersion: 6,
            kind: "dice_roll",
            seat: 1,
            values: [2, 1],
            reason: "bloodthorn",
            isTakeover: false,
            durationMs: 1450,
            blocking: true,
          },
          {
            id: "cue:7:2:diceRolled",
            seq: 2,
            roomVersion: 7,
            kind: "dice_roll",
            seat: 2,
            values: [0],
            reason: "assault-takeover",
            isTakeover: true,
            durationMs: 1450,
            blocking: true,
          },
        ],
      });

      // 第一条先播（双骰血棘），第二条排队等待不覆盖
      expect(screen.getByTestId("dice-confirm-modal")).toBeTruthy();
      const stage1 = screen.getByTestId("dice-stage");
      expect(stage1.getAttribute("data-rolling")).toBe("true");
      expect(stage1.textContent).toContain("血棘掷骰");
      expect(stage1.querySelectorAll(".die-cube").length).toBe(2);

      act(() => {
        vi.advanceTimersByTime(420);
      });
      expect(stage1.getAttribute("data-rolling")).toBe("false");
      expect(stage1.textContent).toContain("掷出 2 / 1 点");

      // 超过 2 秒也不会自动消失，必须由玩家点「确认」关闭
      act(() => {
        vi.advanceTimersByTime(2500);
      });
      expect(onAckCue).not.toHaveBeenCalled();
      expect(screen.getByTestId("dice-confirm-modal")).toBeTruthy();

      // 点「确认」仅推进本地队列，不派发任何网络动作，并立即展示第二条（单骰强袭重掷）
      fireEvent.click(screen.getByTestId("dice-confirm-btn"));
      expect(onDispatch).not.toHaveBeenCalled();
      expect(onAckCue).toHaveBeenCalledWith("cue:6:1:diceRolled");

      const stage2 = screen.getByTestId("dice-stage");
      expect(stage2.textContent).toContain("强袭重掷");
      expect(stage2.querySelectorAll(".die-cube").length).toBe(1);

      act(() => {
        vi.advanceTimersByTime(420);
      });
      expect(stage2.textContent).toContain("掷出 0 点");

      fireEvent.click(screen.getByTestId("dice-confirm-btn"));
      expect(onAckCue).toHaveBeenCalledWith("cue:7:2:diceRolled");
      expect(onDispatch).not.toHaveBeenCalled();
      expect(screen.queryByTestId("dice-confirm-modal")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("由 inFlightAction 单一事实源驱动乐观飞牌态（UI 零规则重复）", () => {
    const snap = makeSnapshot();
    const targetCardId = snap.yourHand[0].id;
    const { container } = renderArena(snap, {
      inFlightAction: { type: "playCards", seat: 0, cardIds: [targetCardId] },
    });
    const launching = container.querySelectorAll(".hand-card.is-launching");
    expect(launching.length).toBe(1);
  });

  it("行动记录首屏按最新在前展示最近 10 条，支持渐进加载更早记录并向服务端拉页", () => {
    const onLoadOlderLogs = vi.fn();
    const events = Array.from({ length: 15 }, (_, idx) => ({
      seq: idx + 1,
      roomVersion: idx + 1,
      type: "cardsDrawn",
      public: { seat: 0, count: idx + 1 },
    }));
    renderArena(makeSnapshot(), {
      events,
      hasMoreLogsOnServer: true,
      onLoadOlderLogs,
    });

    fireEvent.click(screen.getByRole("button", { name: "行动记录" }));
    const initialItems = screen.getByTestId("log-list").querySelectorAll("li");
    expect(initialItems.length).toBe(10);
    // 验证最新在前：首条是 seq 15（摸了 15 张），第 10 条是 seq 6（摸了 6 张）
    expect(initialItems[0].textContent).toContain("摸了 15 张");
    expect(initialItems[9].textContent).toContain("摸了 6 张");

    fireEvent.click(screen.getByTestId("load-more-logs-btn"));
    const expandedItems = screen.getByTestId("log-list").querySelectorAll("li");
    expect(expandedItems.length).toBe(15);
    expect(expandedItems[14].textContent).toContain("摸了 1 张");
    expect(onLoadOlderLogs).toHaveBeenCalledTimes(1);
  });

  it("通用不可用轻提示（#15-2）：点击置灰技能按钮弹原因 Toast，技能受状态抑制时展示当前回合轻提示", () => {
    const sealedSnap = makeSnapshot({
      players: [
        makePlayer({
          seat: 0,
          userId: "u0",
          handCount: 3,
          skillId: "heart-5",
          revealed: true,
          statuses: [{ id: "封印", bySeat: 3, sourceSkill: "diamond-2" }],
        }),
        makePlayer({ seat: 1, userId: "u1", handCount: 4, skillId: "heart-1" }),
        makePlayer({ seat: 2, userId: "u2", handCount: 4, skillId: "diamond-3" }),
        makePlayer({ seat: 3, userId: "u3", handCount: 5, skillId: "diamond-2" }),
      ],
      legalActions: [{ type: "drawCard", seat: 0 }],
    });
    const { onDispatch } = renderArena(sealedSnap);

    // 处于抑制技能状态时，操作区展示通用 sayFor 轻提示
    expect(screen.getByTestId("turn-status-hint").textContent).toContain("技能封印中");

    // 移动端点击置灰的技能按钮弹出原因 Toast，且不派发任何动作
    const castBtn = screen.getByTestId("self-cast-btn");
    expect(castBtn.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(castBtn);
    expect(screen.getByTestId("hint-toast").textContent).toContain("技能封印中");
    expect(onDispatch).not.toHaveBeenCalled();
  });

  it("06-Q72 / 06-Q73：chooseColor 弹窗复用四色转盘派发选色；座位永久摸牌属性展示徽章", () => {
    const snap = makeSnapshot({
      players: [
        makePlayer({
          seat: 0,
          userId: "u0",
          skillId: "heart-9",
          revealed: true,
        }),
        makePlayer({
          seat: 1,
          userId: "u1",
          skillId: "spade-8",
          revealed: true,
          seatModifiers: [{ layer: "L2", value: 1, source: "八门", sourceSkill: "spade-8" }],
        }),
        makePlayer({ seat: 2, userId: "u2" }),
      ],
      activeWindow: {
        id: "w-color",
        type: "chooseColor",
        actors: [0],
        deadline: new Date(Date.now() + 10_000).toISOString(),
        defaultChoice: "R",
        resume: "turnStart",
        context: {
          seat: 0,
          skillId: "heart-9",
          revealedCard: { color: null, face: "wild" },
        },
      },
      legalActions: [
        { type: "respond", seat: 0, windowId: "w-color", choice: "R" },
        { type: "respond", seat: 0, windowId: "w-color", choice: "G" },
        { type: "respond", seat: 0, windowId: "w-color", choice: "B" },
        { type: "respond", seat: 0, windowId: "w-color", choice: "Y" },
      ],
    });

    const { onDispatch } = renderArena(snap);
    // 座位 1 的永久属性徽章可见
    expect(screen.getByText(/摸牌 \+1/)).toBeTruthy();

    // chooseColor 弹窗四色转盘点击绿瓣派发 respond(G)
    const colorDialog = screen.getByRole("dialog", { name: "选择颜色" });
    fireEvent.click(colorDialog.querySelector(".petal--G")!);
    expect(onDispatch).toHaveBeenCalledWith({
      type: "respond",
      seat: 0,
      windowId: "w-color",
      choice: "G",
    });
  });

  it("专精色常驻徽章（己方/对手/技能详情）+ 主牌桌弃牌堆、公开查看弹窗与弃牌/己方摸牌动画", () => {
    const d1 = { id: "disc-1", color: "B" as const, face: "4" as const };
    const d2 = { id: "disc-2", color: "Y" as const, face: "9" as const };
    const snap = makeSnapshot({
      players: [
        makePlayer({ seat: 0, userId: "u0", skillId: "heart-9", revealed: true }),
        makePlayer({ seat: 1, userId: "u1", skillId: "heart-9", revealed: true }),
        makePlayer({ seat: 2, userId: "u2" }),
      ],
      chosen: {
        "heart-9": { key: "G", seat: 0 },
      },
      discardPile: [d1, d2],
    });

    renderArena(snap, {
      cues: [
        {
          id: "cue:9:1:cardsDiscarded",
          seq: 1,
          kind: "card_discard",
          seat: 0,
          cards: [d2],
          durationMs: 360,
          blocking: false,
        },
        {
          id: "cue:9:2:cardsDrawn",
          seq: 2,
          kind: "card_draw",
          seat: 0,
          count: 1,
          cards: [{ id: "c1", color: "R", face: "7" }],
          durationMs: 280,
          blocking: false,
        },
      ],
    });

    // 1. 己方底座常驻展示带色点的专精徽章，且点开技能详情也包含该徽章
    const selfDock = screen.getByTestId("self-profile-dock");
    expect(selfDock.textContent).toContain("专精·绿");
    expect(selfDock.querySelector(".status-dot")).not.toBeNull();

    // 2. 弃牌堆展示最新弃牌与张数，触发己方方向飞入，且点击展开公开弃牌堆弹窗
    const discardBtn = screen.getByTestId("discard-pile-btn");
    expect(discardBtn.textContent).toContain("2");
    expect(discardBtn.getAttribute("data-discard-dir")).toBe("self");

    // 3. 己方摸牌同样触发从摸牌堆向下的 draw-fly--self 动画
    const drawFly = screen.getByTestId("draw-fly");
    expect(drawFly.getAttribute("data-dir")).toBe("self");

    fireEvent.click(discardBtn);
    const modal = screen.getByTestId("discard-pile-modal");
    expect(modal.textContent).toContain("共 2 张");
    expect(modal.querySelectorAll(".play-card").length).toBe(2);
  });

  it("强袭重掷与普通掷骰确认共用同一居中弹窗，且与惩罚窗口并发时仅渲染单层遮罩并依次切换", () => {
    const onAckCue = vi.fn();
    const punishSnap = makeSnapshot({
      activeWindow: {
        id: "w-punish",
        type: "punishStack",
        actors: [0],
        deadline: new Date(Date.now() + 20_000).toISOString(),
        defaultChoice: "accept",
        resume: "play",
        context: {},
      },
      punish: {
        total: 4,
        segments: [{ seat: 1, draw: 4, color: "R" }],
      },
      legalActions: [
        { type: "respond", seat: 0, windowId: "w-punish", choice: "accept" },
      ],
    });

    const { container, onDispatch } = renderArena(punishSnap, {
      onAckCue,
      cues: [
        {
          id: "cue:12:1:diceRolled",
          seq: 1,
          roomVersion: 12,
          kind: "dice_roll",
          seat: 1,
          values: [2],
          reason: "assault-multiplier",
          skillId: "diamond-1",
          isTakeover: false,
          durationMs: 1450,
          blocking: true,
        },
      ],
    });

    // 1. 先展示统一屏幕中心骰子确认弹窗，仅 1 层遮罩，惩罚球与抬高手牌暂不透出
    expect(container.querySelectorAll(".focus-scrim").length).toBe(1);
    const confirmModal = screen.getByTestId("dice-confirm-modal");
    expect(confirmModal.className).toContain("burst-stage");
    expect(confirmModal.className).toContain("burst-stage--dice");
    expect(screen.queryByTestId("penalty-total")).toBeNull();
    expect(container.querySelector(".dock--penalty")).toBeNull();

    // 2. 按 Enter 确认后（零网络请求），无缝切到惩罚叠链弹窗与抬高手牌区
    fireEvent.keyDown(window, { key: "Enter" });
    expect(onAckCue).toHaveBeenCalledWith("cue:12:1:diceRolled");
    expect(onDispatch).not.toHaveBeenCalled();
    expect(screen.queryByTestId("dice-confirm-modal")).toBeNull();
    expect(screen.getByTestId("penalty-total").textContent).toBe("+4");
    expect(container.querySelector(".dock--penalty")).not.toBeNull();
  });

  it("强袭 diceTakeover 交互窗口使用同一 burst-stage--dice 居中弹窗并支持重掷/放过", () => {
    const takeoverSnap = makeSnapshot({
      version: 15,
      activeWindow: {
        id: "w-dice",
        type: "diceTakeover",
        actors: [0],
        deadline: new Date(Date.now() + 20_000).toISOString(),
        defaultChoice: "pass",
        resume: "play",
        context: {},
      },
      dice: {
        seat: 1,
        values: [2, 1],
        reason: "bloodthorn",
        skillId: "diamond-2",
        sides: [0, 1, 2],
        rolledAt: 15,
      },
      legalActions: [
        { type: "respond", seat: 0, windowId: "w-dice", choice: "takeover" },
        { type: "respond", seat: 0, windowId: "w-dice", choice: "pass" },
      ],
    });

    const { container, onDispatch } = renderArena(takeoverSnap);
    expect(container.querySelectorAll(".focus-scrim").length).toBe(1);
    const modal = screen.getByTestId("dice-takeover-modal");
    expect(modal.className).toContain("burst-stage");
    expect(modal.className).toContain("burst-stage--dice");
    expect(screen.getByTestId("dice-stage").querySelectorAll(".die-cube").length).toBe(2);

    fireEvent.click(screen.getByRole("button", { name: /重掷/ }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: "respond",
      seat: 0,
      windowId: "w-dice",
      choice: "takeover",
    });
  });

  it("表情发射器包含 4 预设（含嘘！）与纯图标静音开关，支持冒泡展示/屏蔽，且轮到己方具备呼吸提示与可复用摸牌动效", () => {
    const onSendEmote = vi.fn();
    const myTurnSnap = makeSnapshot({
      currentSeat: 0,
      legalActions: [
        { type: "playCards", seat: 0, cardIds: ["c1"] },
        { type: "drawCard", seat: 0 },
      ],
    });
    const { rerender } = renderArena(myTurnSnap, { onSendEmote });

    // 轮到己方时：底部渐变呼吸光晕 + 己方铭牌激活呼吸态（无文字标签）+ 摸牌堆启用可复用 is-drawable 动效
    expect(screen.getByTestId("turn-bottom-glow")).toBeTruthy();
    expect(screen.getByTestId("self-profile-dock").className).toContain("is-my-turn");
    expect(screen.queryByText("你的回合")).toBeNull();
    expect(screen.getByTestId("draw-pile-btn").className).toContain("is-drawable");

    // 展开 4 格表情面板：含 nice / smug / shock / boo，静音开关为纯 SVG 图标无 emoji
    fireEvent.click(screen.getByTestId("emote-toggle-btn"));
    expect(screen.getByTestId("emote-slot-nice")).toBeTruthy();
    expect(screen.getByTestId("emote-slot-smug")).toBeTruthy();
    expect(screen.getByTestId("emote-slot-shock")).toBeTruthy();
    expect(screen.getByTestId("emote-slot-boo").textContent).toContain("嘘！");
    const muteBtn = screen.getByTestId("emote-mute-btn");
    expect(muteBtn.querySelector("svg")).toBeTruthy();
    expect(muteBtn.textContent?.trim()).toBe("");

    // 发送喝倒彩表情，回调 onSendEmote 并进入冷却态
    fireEvent.click(screen.getByTestId("emote-slot-boo"));
    expect(onSendEmote).toHaveBeenCalledWith("boo");
    expect(screen.getByTestId("emote-cd-badge")).toBeTruthy();

    // 收到对手广播表情：对应座位渲染气泡
    rerender(
      <ArenaView
        roomCode="KX7Q2M"
        snapshot={myTurnSnap}
        members={[
          { seat: 0, userId: "u0", username: "凛", ready: true, isBot: false, online: true },
          { seat: 1, userId: "u1", username: "小满", ready: true, isBot: false, online: true },
          { seat: 2, userId: "u2", username: "阿柴", ready: true, isBot: false, online: true },
          { seat: 3, userId: "u3", username: "老白", ready: true, isBot: false, online: true },
        ]}
        events={[]}
        pending={null}
        cues={[]}
        lastEmote={{ seat: 1, emoteId: "boo", seq: 1, sentAt: Date.now() }}
        error={null}
        onExit={vi.fn()}
        onSendEmote={onSendEmote}
        onDispatch={vi.fn()}
        onPlayCards={vi.fn()}
        onStartPickMany={vi.fn()}
        onTogglePendingCard={vi.fn()}
        onConfirmPickMany={vi.fn()}
        onPickColor={vi.fn()}
        onPickShuffleMode={vi.fn()}
        onPickDeclaration={vi.fn()}
        onCancelPending={vi.fn()}
        onClearError={vi.fn()}
      />,
    );
    expect(screen.getByTestId("emote-bubble-1").textContent).toContain("嘘！");
  });
});
