import { describe, expect, it } from "vitest";
import type { Card, ClientSnapshot } from "@roft/engine";
import type { ClientEvent } from "@roft/protocol";
import {
  BGM_TRACKS,
  DICE_LAND_DELAY_MS,
  LOBBY_BGM,
  MAX_STAGGER_HITS,
  PERSPECTIVE_GAIN,
  planCueAudio,
  planEmoteAudio,
  planEventCues,
  planExtraEventAudio,
  punishPitchForTotal,
  selectBgmTrack,
} from "../src/index.ts";

function makeSnapshot(over: Partial<ClientSnapshot> = {}): ClientSnapshot {
  return {
    version: 1,
    phase: "turnStart",
    youSeat: 0,
    yourHand: [],
    players: [
      {
        seat: 0,
        userId: "u0",
        handCount: 5,
        saidUno: false,
        skillId: "club-5",
        revealed: true,
        marks: {},
        marksSpent: {},
        statuses: [],
        activatedThisTurn: false,
        ascensions: 0,
      },
      {
        seat: 1,
        userId: "u1",
        handCount: 5,
        saidUno: false,
        skillId: "heart-9",
        revealed: true,
        marks: {},
        marksSpent: {},
        statuses: [],
        activatedThisTurn: false,
        ascensions: 0,
      },
    ],
    currentSeat: 0,
    direction: 1,
    activeColor: "R",
    playedTop: { id: "c0", color: "R", face: "7" },
    followFace: "7",
    canPlayMultiple: false,
    wildColorLock: null,
    discardPile: [],
    playedPile: [],
    marksCap: {},
    drawPileCount: 40,
    drawnPlayable: null,
    legalActions: [],
    disabledReasons: {},
    ...over,
  };
}

describe("selectBgmTrack (双闸门白名单 + 封印原处暂停)", () => {
  it("无快照 / 无 chosen / 空 chosen → 返回大厅曲且不暂停", () => {
    expect(selectBgmTrack(null)).toEqual(LOBBY_BGM);
    expect(selectBgmTrack(makeSnapshot())).toEqual(LOBBY_BGM);
    expect(selectBgmTrack(makeSnapshot({ chosen: {} }))).toEqual(LOBBY_BGM);
  });

  it.each([
    ["活泼板", "/bgm/huopoban.mp3", "huopoban"],
    ["战争序", "/bgm/zhanzhengxu.mp3", "zhanzhengxu"],
    ["樱时雨", "/bgm/yingshiyu.mp3", "yingshiyu"],
    ["行进曲", "/bgm/xingjinqu.mp3", "xingjinqu"],
  ] as const)("四支歌声各自映射到对应 ASCII 文件：%s", (song, expectedSrc, expectedId) => {
    const snap = makeSnapshot({ chosen: { "club-5": { key: song, seat: 0 } } });
    expect(selectBgmTrack(snap)).toEqual({
      trackId: expectedId,
      src: expectedSrc,
      paused: false,
      name: song,
    });
  });

  it("四首曲目路径互不相同且都在 /bgm/ 下", () => {
    const entries = Object.values(BGM_TRACKS);
    const srcs = entries.map((e) => e.src);
    expect(new Set(srcs).size).toBe(4);
    expect(srcs.every((s) => s.startsWith("/bgm/") && s.endsWith(".mp3"))).toBe(true);
  });

  it("唱歌者被封印 → paused: true 且 src 保持不变（不回落大厅曲，解封从原处续播）", () => {
    const base = makeSnapshot({ chosen: { "club-5": { key: "战争序", seat: 0 } } });
    base.players[0].statuses = [{ id: "封印", bySeat: 1 }];
    expect(selectBgmTrack(base)).toEqual({
      trackId: "zhanzhengxu",
      src: "/bgm/zhanzhengxu.mp3",
      paused: true,
      name: "战争序",
    });
  });

  it("被封印的是别人 → 歌声照常播放", () => {
    const base = makeSnapshot({ chosen: { "club-5": { key: "樱时雨", seat: 0 } } });
    base.players[1].statuses = [{ id: "封印", bySeat: 0 }];
    expect(selectBgmTrack(base).paused).toBe(false);
  });

  it("第一道闸：专精定色（座位级）与不存在的选项名回落大厅曲", () => {
    expect(selectBgmTrack(makeSnapshot({ chosen: { "heart-9": { key: "R", seat: 1 } } }))).toEqual(LOBBY_BGM);
    expect(selectBgmTrack(makeSnapshot({ chosen: { "club-5": { key: "安魂曲", seat: 0 } } }))).toEqual(LOBBY_BGM);
  });

  it("第二道闸：其它 targeting: global 效果（吟游①自身 / 强袭♦1②）不误播", () => {
    expect(selectBgmTrack(makeSnapshot({ chosen: { "club-5": { key: "1", seat: 0 } } }))).toEqual(LOBBY_BGM);
    expect(selectBgmTrack(makeSnapshot({ chosen: { "diamond-1": { key: "2", seat: 0 } } }))).toEqual(LOBBY_BGM);
  });

  it("歌声与专精定色并存时优先放歌声；座位不存在时不崩溃且不暂停", () => {
    const snap = makeSnapshot({
      chosen: {
        "heart-9": { key: "B", seat: 1 },
        "club-5": { key: "行进曲", seat: 99 },
      },
    });
    expect(selectBgmTrack(snap)).toEqual({
      trackId: "xingjinqu",
      src: "/bgm/xingjinqu.mp3",
      paused: false,
      name: "行进曲",
    });
  });
});

describe("planCueAudio (EventCue → 语义化音效指令)", () => {
  it("区分不同牌面出牌与视角音量权重", () => {
    const makePlay = (seat: number, cards: Card[]) =>
      planCueAudio(
        { id: "c1", seq: 1, kind: "card_play", seat, cards, durationMs: 280, blocking: false },
        0,
      );

    expect(makePlay(0, [{ id: "1", color: "R", face: "7" }])).toEqual([
      { id: "card_play", gain: PERSPECTIVE_GAIN.self },
    ]);
    expect(makePlay(1, [{ id: "2", color: "B", face: "+2" }])).toEqual([
      { id: "card_play_func", gain: PERSPECTIVE_GAIN.opponent },
    ]);
    expect(makePlay(0, [{ id: "3", color: null, face: "+4" }])).toEqual([
      { id: "card_play_wild", gain: PERSPECTIVE_GAIN.self },
    ]);
    expect(makePlay(0, [{ id: "4", color: "G", face: "rev" }])).toEqual([
      { id: "card_reverse", gain: PERSPECTIVE_GAIN.self },
    ]);
    expect(makePlay(0, [{ id: "5", color: null, face: "poison" }])).toEqual([
      { id: "card_play_poison", gain: PERSPECTIVE_GAIN.self },
    ]);
    expect(makePlay(0, [{ id: "6", color: null, face: "shuffle" }])).toEqual([
      { id: "card_play_shuffle", gain: PERSPECTIVE_GAIN.self },
    ]);
  });

  it("并列多张与吃大惩罚摸牌：交错延迟并严格封顶 MAX_STAGGER_HITS", () => {
    const cards: Card[] = Array.from({ length: 6 }, (_, i) => ({
      id: `p${i}`,
      color: "R",
      face: String(i + 1) as Card["face"],
    }));
    const playCmds = planCueAudio(
      { id: "p", seq: 2, kind: "card_play", seat: 0, cards, durationMs: 280, blocking: false },
      0,
    );
    expect(playCmds).toHaveLength(MAX_STAGGER_HITS);
    expect(playCmds.at(-1)?.id).toBe("card_play_func");
    expect(playCmds[0].delayMs).toBe(0);
    expect(playCmds[1].delayMs).toBeGreaterThan(0);

    const drawCmds = planCueAudio(
      { id: "d", seq: 3, kind: "card_draw", seat: 1, count: 12, durationMs: 280, blocking: false },
      0,
    );
    expect(drawCmds).toHaveLength(MAX_STAGGER_HITS);
    expect(drawCmds.every((c) => c.id === "card_draw" && c.gain === PERSPECTIVE_GAIN.opponent)).toBe(true);
  });

  it("惩罚链随累计张数递进升调；掷骰产出翻滚+380ms落地两段音（重掷升调）", () => {
    expect(punishPitchForTotal(2)).toBe(1);
    expect(punishPitchForTotal(8)).toBeGreaterThan(punishPitchForTotal(4));
    expect(punishPitchForTotal(24)).toBe(punishPitchForTotal(16));

    const diceCmds = planCueAudio(
      {
        id: "r1",
        seq: 4,
        roomVersion: 5,
        kind: "dice_roll",
        seat: 1,
        values: [2],
        reason: "bloodthorn-drain-takeover",
        isTakeover: true,
        durationMs: 1450,
        blocking: true,
      },
      0,
    );
    expect(diceCmds).toEqual([
      { id: "dice_roll", pitch: 1.08 },
      { id: "dice_land", pitch: 1.08, delayMs: DICE_LAND_DELAY_MS },
    ]);
  });

  it("状态变更区分封印/解封/负面/正面；高光事件附带 BGM Ducking", () => {
    expect(
      planCueAudio(
        { id: "s1", seq: 1, kind: "status_change", seat: 0, status: "封印", action: "grant", durationMs: 950, blocking: false },
        0,
      )[0].id,
    ).toBe("seal_grant");
    expect(
      planCueAudio(
        { id: "s2", seq: 2, kind: "status_change", seat: 0, status: "封印", action: "lift", durationMs: 950, blocking: false },
        0,
      )[0].id,
    ).toBe("seal_lift");
    expect(
      planCueAudio(
        { id: "s3", seq: 3, kind: "status_change", seat: 0, status: "五彩", action: "grant", durationMs: 950, blocking: false },
        0,
      )[0].id,
    ).toBe("status_debuff");
    expect(
      planCueAudio(
        { id: "s4", seq: 4, kind: "status_change", seat: 0, status: "领域", action: "grant", durationMs: 950, blocking: false },
        0,
      )[0].id,
    ).toBe("status_buff");

    const reveal = planCueAudio(
      { id: "rv", seq: 5, kind: "skill_reveal", seat: 0, skillId: "club-5", durationMs: 1050, blocking: true },
      0,
    );
    expect(reveal[0].duckBgmMs).toBeGreaterThan(0);

    const win = planCueAudio(
      { id: "go1", seq: 6, kind: "game_over", winner: 0, durationMs: 800, blocking: true },
      0,
    );
    const coWin = planCueAudio(
      { id: "go1b", seq: 6, kind: "game_over", winner: 0, winners: [0, 2], durationMs: 800, blocking: true },
      2,
    );
    const lose = planCueAudio(
      { id: "go2", seq: 7, kind: "game_over", winner: 1, durationMs: 800, blocking: true },
      0,
    );
    const draw = planCueAudio(
      { id: "go3", seq: 8, kind: "game_over", durationMs: 800, blocking: true },
      0,
    );
    expect(win[0].id).toBe("result_win");
    expect(coWin[0].id).toBe("result_win");
    expect(lose[0].id).toBe("result_lose");
    expect(draw[0].id).toBe("result_draw");
  });
});

describe("planExtraEventAudio (补充事件流与 EventCue 严格互斥)", () => {
  it("不与 planEventCues 覆盖的事件重复发声", () => {
    const cueCovered: ClientEvent[] = [
      { seq: 1, roomVersion: 2, type: "cardPlayed", public: { seat: 0, card: { id: "c1", color: "R", face: "5" } } },
      { seq: 2, roomVersion: 2, type: "cardsDrawn", public: { seat: 0, count: 1 } },
      { seq: 3, roomVersion: 2, type: "diceRolled", public: { seat: 0, values: [2], reason: "damnation" } },
      { seq: 4, roomVersion: 2, type: "skillRevealed", public: { seat: 0, skillId: "club-5" } },
      { seq: 5, roomVersion: 2, type: "unoCalled", public: { seat: 0 } },
      { seq: 6, roomVersion: 2, type: "handsShuffled", public: { seat: 0 } },
      { seq: 7, roomVersion: 2, type: "gameEnded", public: { winner: 0 } },
    ];
    expect(planEventCues(cueCovered, 0).length).toBe(7);
    expect(planExtraEventAudio(cueCovered, 0)).toEqual([]);
  });

  it("高光补充事件正确映射，且 achievementUnlocked 仅对本人触发、optionChosen 仅对歌声触发", () => {
    const events: ClientEvent[] = [
      { seq: 10, roomVersion: 3, type: "punishAccepted", public: { seat: 0, total: 4 } },
      { seq: 11, roomVersion: 3, type: "dissentUsed", public: { seat: 1 } },
      { seq: 12, roomVersion: 3, type: "raided", public: { by: 1, target: 0 } },
      { seq: 13, roomVersion: 3, type: "shuffleCancelled", public: { by: 0, target: 1 } },
      { seq: 14, roomVersion: 3, type: "allianceFormed", public: { seats: [0, 1] } },
      { seq: 15, roomVersion: 3, type: "optionChosen", public: { seat: 0, key: "战争序" } },
      { seq: 16, roomVersion: 3, type: "optionChosen", public: { seat: 1, key: "R" } },
      { seq: 17, roomVersion: 3, type: "achievementUnlocked", public: { seat: 1, ids: ["a1"] } },
      { seq: 18, roomVersion: 3, type: "achievementUnlocked", public: { seat: 0, ids: ["a2"] } },
    ];
    const cmds = planExtraEventAudio(events, 0);
    expect(cmds.map((c) => c.id)).toEqual([
      "punish_accept",
      "dissent_reflect",
      "raid_interrupt",
      "shuffle_cancel",
      "alliance_form",
      "bard_switch",
      "achievement_unlock",
    ]);
  });

  it("planEmoteAudio 为 4 个预设表情映射专属音效并区分己方/对手音量", () => {
    expect(planEmoteAudio("nice", 0, 0)).toEqual({ id: "emote_nice", gain: 0.92 });
    expect(planEmoteAudio("smug", 1, 0)).toEqual({ id: "emote_smug", gain: PERSPECTIVE_GAIN.opponent });
    expect(planEmoteAudio("shock", 2, 0)).toEqual({ id: "emote_shock", gain: PERSPECTIVE_GAIN.opponent });
    expect(planEmoteAudio("boo", 0, 0)).toEqual({ id: "emote_boo", gain: 0.92 });
  });
});
