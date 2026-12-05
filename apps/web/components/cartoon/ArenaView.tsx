"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  STATUS_REGISTRY,
  type Action,
  type Card,
  type ClientSnapshot,
  type Color,
  type Face,
  type ShuffleChoice,
  type SkillBehavior,
} from "@roft/engine";
import type { ClientEvent, EmoteId, RoomMember } from "@roft/protocol";
import {
  buildLogLines,
  buttonLabel,
  costActionsOf,
  dockSlots,
  globalPicks,
  handOverContextOf,
  handPickActionsOf,
  inFlightPlayCardIds,
  isAssaultPlay,
  isSkillBoostPlay,
  planCueAudio,
  planEmoteAudio,
  planExtraEventAudio,
  playableIds,
  requiresManualDismiss,
  sayFor,
  selectPresentationFrame,
  skillById,
  sortHand,
  type ChannelError,
  type EventCue,
  type HandDelta,
  type PendingInput,
  type SeatEmote,
} from "@roft/client-core";
import {
  ARENA_ORBIT_SVG_URI,
  EMOTE_CONFIG,
  skillArtBackgroundStyle,
  skillVisualOf,
  UNO_COLORS,
} from "@roft/design-tokens";
import { useAudio } from "@/lib/audio";
import { AudioControl } from "./AudioControl";
import { BurstOverlay } from "./BurstOverlay";
import { DraftModal } from "./DraftModal";
import { EmoteControl } from "./EmoteControl";
import { EnvBackdrop } from "./EnvBackdrop";
import { HandRail } from "./HandRail";
import { NakedSkillPopup, type StatusBadgeItem } from "./NakedSkillPopup";
import { extractPlayerStatuses, OpponentPlate, type SeatPlacement } from "./OpponentPlate";
import { SelfProfileDock } from "./SelfProfileDock";
import { UnoCard } from "./UnoCard";

function opponentPlacements(count: number): SeatPlacement[] {
  if (count <= 1) return ["north"];
  if (count === 2) return ["nw", "ne"];
  return ["west", "north", "east"];
}

export interface ArenaViewProps {
  roomCode: string;
  snapshot: ClientSnapshot;
  members: RoomMember[];
  events: ClientEvent[];
  hasMoreLogsOnServer?: boolean;
  loadingMoreLogs?: boolean;
  onLoadOlderLogs?: () => void;
  pending: PendingInput | null;
  inFlightAction?: Action | null;
  cues: EventCue[];
  handDelta?: HandDelta;
  lastEmote?: SeatEmote | null;
  error: ChannelError | null;
  connectionText?: string;
  onExit: () => void;
  onSendEmote?: (emoteId: EmoteId) => void;
  onDispatch: (action: Action) => void;
  onPlayCards: (cards: Card[], opts?: { mode?: ShuffleChoice; modifiers?: SkillBehavior[] }) => void;
  onStartPickMany: () => void;
  onTogglePendingCard: (cardId: string) => void;
  onConfirmPickMany: () => void;
  onPickColor: (color: Color) => void;
  onPickShuffleMode: (mode: ShuffleChoice) => void;
  onPickDeclaration: (color: Color, face: Face) => void;
  onCancelPending: () => void;
  onAckCue?: (cueId: string) => void;
  onClearError: () => void;
}

type SlamDirection = "self" | SeatPlacement;

/**
 * 诸神降临 4.1 牌桌核心视图（纯数据进、回调出，Web 与测试均零耦合直驱）。
 */
export function ArenaView({
  roomCode,
  snapshot,
  members,
  events,
  hasMoreLogsOnServer = false,
  loadingMoreLogs = false,
  onLoadOlderLogs,
  pending,
  inFlightAction = null,
  cues,
  handDelta,
  lastEmote = null,
  error,
  connectionText,
  onExit,
  onSendEmote,
  onDispatch,
  onPlayCards,
  onStartPickMany,
  onTogglePendingCard,
  onConfirmPickMany,
  onPickColor,
  onPickShuffleMode,
  onPickDeclaration,
  onCancelPending,
  onAckCue,
  onClearError,
}: ArenaViewProps) {
  const { playSfx, playBatch } = useAudio();
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [inspectSeat, setInspectSeat] = useState<number | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const [logLimit, setLogLimit] = useState(10);
  const [discardPileOpen, setDiscardPileOpen] = useState(false);
  const [skillOptionsOpen, setSkillOptionsOpen] = useState(false);
  const [reversing, setReversing] = useState(false);
  const [freshCardIds, setFreshCardIds] = useState<Set<string>>(() => new Set());
  const [slamDir, setSlamDir] = useState<SlamDirection>("self");
  const [drawFly, setDrawFly] = useState<{ key: string; dir: SlamDirection; count: number } | null>(null);
  const [discardSlam, setDiscardSlam] = useState<{ key: string; dir: SlamDirection; count: number } | null>(null);
  const [shaking, setShaking] = useState(false);
  const [hintText, setHintText] = useState<string | null>(null);
  const [localAckedIds, setLocalAckedIds] = useState<Set<string>>(() => new Set());
  const [activeEmotes, setActiveEmotes] = useState<Record<number, SeatEmote>>({});
  const [emotesMuted, setEmotesMuted] = useState(false);
  const [emoteTrayOpen, setEmoteTrayOpen] = useState(false);
  const prevDirRef = useRef(snapshot.direction);
  const seenSpotlightRef = useRef<string | null>(null);
  const seenBannerRef = useRef<string | null>(null);
  const seenAmbientRef = useRef<Set<string>>(new Set());
  const seenEmoteSeqRef = useRef<number>(lastEmote?.seq ?? 0);
  const emoteTimersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());
  const lastSeenEventSeqRef = useRef<number>(events.length > 0 ? events[events.length - 1].seq : 0);
  const prevIsMyTurnRef = useRef<boolean>(snapshot.currentSeat === snapshot.youSeat && !snapshot.activeWindow);
  const ambientTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const onAckCueRef = useRef(onAckCue);
  onAckCueRef.current = onAckCue;
  const freshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const discardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showHint = useCallback((text: string) => {
    setHintText(text);
    if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
    hintTimerRef.current = setTimeout(() => {
      setHintText(null);
      hintTimerRef.current = null;
    }, 2800);
  }, []);

  useEffect(() => {
    if (prevDirRef.current !== snapshot.direction) {
      prevDirRef.current = snapshot.direction;
      setReversing(true);
      const t = setTimeout(() => setReversing(false), 900);
      return () => clearTimeout(t);
    }
  }, [snapshot.direction]);

  useEffect(() => {
    if (selectedCardId && !snapshot.yourHand.some((c) => c.id === selectedCardId)) {
      setSelectedCardId(null);
    }
  }, [snapshot.yourHand, selectedCardId]);

  const nameOf = useMemo(() => {
    const map = new Map(members.map((m) => [m.seat, m.username]));
    return (seat: number) => map.get(seat) ?? `座位 ${seat + 1}`;
  }, [members]);

  const sortedHand = useMemo(() => sortHand(snapshot.yourHand), [snapshot.yourHand]);
  const slots = useMemo(() => dockSlots(snapshot, nameOf), [snapshot, nameOf]);
  const auras = useMemo(() => globalPicks(snapshot), [snapshot]);
  const launchingIds = useMemo(() => inFlightPlayCardIds(inFlightAction), [inFlightAction]);
  const allLogs = useMemo(() => buildLogLines(events, nameOf), [events, nameOf]);
  const visibleLogs = useMemo(() => allLogs.slice(0, logLimit), [allLogs, logLimit]);
  const hasMoreLogs = logLimit < allLogs.length || hasMoreLogsOnServer;

  // 每次打开记录弹窗优先呈现最近 10 条；按 Escape 可关闭
  useEffect(() => {
    if (!logOpen) return;
    setLogLimit(10);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLogOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [logOpen]);

  // 弃牌堆公开弹窗：按 Escape 关闭
  useEffect(() => {
    if (!discardPileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDiscardPileOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [discardPileOpen]);

  // 多选项技能发动弹窗：选项消失时自动关闭；按 Escape 关闭
  useEffect(() => {
    if (slots.skill.disabled || slots.skill.actions.length <= 1) {
      setSkillOptionsOpen(false);
    }
  }, [slots.skill.disabled, slots.skill.actions.length]);

  useEffect(() => {
    if (!skillOptionsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSkillOptionsOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [skillOptionsOpen]);

  const handleLoadMoreLogs = () => {
    const nextLimit = logLimit + 10;
    setLogLimit(nextLimit);
    if (nextLimit >= allLogs.length && hasMoreLogsOnServer && !loadingMoreLogs) {
      onLoadOlderLogs?.();
    }
  };

  const youPlayer =
    snapshot.players.find((p) => p.seat === snapshot.youSeat) ?? snapshot.players[0];

  const orderedOpponents = useMemo(() => {
    const n = snapshot.players.length;
    const list = [];
    for (let offset = 1; offset < n; offset++) {
      const seat = (snapshot.youSeat + offset) % n;
      const p = snapshot.players.find((x) => x.seat === seat);
      if (p) list.push(p);
    }
    return list;
  }, [snapshot.players, snapshot.youSeat]);

  const placements = useMemo(
    () => opponentPlacements(orderedOpponents.length),
    [orderedOpponents.length],
  );

  const seatDirectionMap = useMemo(() => {
    const map = new Map<number, SlamDirection>();
    map.set(snapshot.youSeat, "self");
    orderedOpponents.forEach((opp, idx) => {
      map.set(opp.seat, placements[idx] ?? "north");
    });
    return map;
  }, [snapshot.youSeat, orderedOpponents, placements]);

  // 刚摸入的新手牌播 3D 翻面入位动效（独立定时器，避免被 cues 变更 cleanup 误取消）
  useEffect(() => {
    const added = handDelta?.addedIds ?? [];
    if (added.length === 0) return;
    setFreshCardIds(new Set(added));
    if (freshTimerRef.current) clearTimeout(freshTimerRef.current);
    freshTimerRef.current = setTimeout(() => {
      setFreshCardIds(new Set());
      freshTimerRef.current = null;
    }, 440);
  }, [handDelta]);

  // 裁剪已从父队列移除的本地 ack 记录，防止集合无限增长
  useEffect(() => {
    setLocalAckedIds((prev) => {
      if (prev.size === 0) return prev;
      const liveIds = new Set(cues.map((c) => c.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (liveIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [cues]);

  const acknowledgeCue = (cueId: string) => {
    setLocalAckedIds((prev) => {
      if (prev.has(cueId)) return prev;
      const next = new Set(prev);
      next.add(cueId);
      return next;
    });
    onAckCueRef.current?.(cueId);
  };

  const pendingCues = useMemo(
    () => cues.filter((c) => !localAckedIds.has(c.id)),
    [cues, localAckedIds],
  );

  // 严格按 `@roft/client-core::selectPresentationFrame` 串行演出调度器驱动舞台与横幅，零互相覆盖
  const frame = useMemo(
    () => selectPresentationFrame(pendingCues, snapshot),
    [pendingCues, snapshot],
  );

  // 自动消费已被交互式窗口（如本人的 diceTakeover）承接的冗余 Cue
  useEffect(() => {
    for (const id of frame.supersededIds) {
      acknowledgeCue(id);
    }
  }, [frame.supersededIds]);

  const isOwnDiceTakeover = Boolean(
    snapshot.activeWindow?.type === "diceTakeover" &&
      snapshot.activeWindow.actors.includes(snapshot.youSeat) &&
      snapshot.dice &&
      snapshot.dice.values.length > 0 &&
      snapshot.legalActions.some((a) => a.type === "respond"),
  );

  // 严格 FIFO 消费中心阻断演出队头：
  // - 掷骰（requiresManualDismiss）交由 BurstOverlay 统一弹窗呈现与确认关闭，此处仅在真正登台时播音；
  // - 其余非交互演出（技能亮牌、全员洗牌）播完自动推进下一条。
  useEffect(() => {
    const spotlight = frame.spotlight;
    if (!spotlight) return;
    if (requiresManualDismiss(spotlight)) {
      if (isOwnDiceTakeover) return;
      if (seenSpotlightRef.current !== spotlight.id) {
        seenSpotlightRef.current = spotlight.id;
        playBatch(planCueAudio(spotlight, snapshot.youSeat));
      }
      return;
    }
    if (seenSpotlightRef.current !== spotlight.id) {
      seenSpotlightRef.current = spotlight.id;
      playBatch(planCueAudio(spotlight, snapshot.youSeat));
    }
    const t = setTimeout(() => {
      acknowledgeCue(spotlight.id);
    }, Math.max(120, spotlight.durationMs));
    return () => clearTimeout(t);
  }, [frame.spotlight, isOwnDiceTakeover, snapshot.youSeat, playBatch]);

  // 严格 FIFO 消费非阻断横幅队头（UNO 爆字 / 技能发动 / 状态变更）
  useEffect(() => {
    const banner = frame.banner;
    if (!banner) return;
    if (seenBannerRef.current !== banner.id) {
      seenBannerRef.current = banner.id;
      playBatch(planCueAudio(banner, snapshot.youSeat));
    }
    if (banner.kind === "uno_alert") {
      setShaking(true);
      if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
      shakeTimerRef.current = setTimeout(() => setShaking(false), 280);
    }
    const t = setTimeout(() => {
      acknowledgeCue(banner.id);
    }, Math.max(120, banner.durationMs));
    return () => clearTimeout(t);
  }, [frame.banner?.id, frame.banner?.durationMs, snapshot.youSeat, playBatch]);

  // 即时环境通道（飞牌方向 / 摸牌入位 / 对手摸牌飞背 / 惩罚桌震）不阻塞中心舞台
  useEffect(() => {
    if (frame.ambient.length === 0) return;

    for (const cue of frame.ambient) {
      if (seenAmbientRef.current.has(cue.id)) continue;
      seenAmbientRef.current.add(cue.id);
      if (seenAmbientRef.current.size > 160) {
        const first = seenAmbientRef.current.values().next().value;
        if (first) seenAmbientRef.current.delete(first);
      }
      playBatch(planCueAudio(cue, snapshot.youSeat));

      if (cue.kind === "card_play") {
        setSlamDir(seatDirectionMap.get(cue.seat) ?? "self");
      } else if (cue.kind === "card_draw") {
        // 无论己方还是对手摸牌，都从摸牌堆向对应座位方向飞出卡背
        const dir = seatDirectionMap.get(cue.seat) ?? "self";
        setDrawFly({ key: cue.id, dir, count: cue.count });
        if (flyTimerRef.current) clearTimeout(flyTimerRef.current);
        flyTimerRef.current = setTimeout(() => {
          setDrawFly(null);
          flyTimerRef.current = null;
        }, 380);
        if (cue.seat === snapshot.youSeat && cue.cards && cue.cards.length > 0) {
          setFreshCardIds(new Set(cue.cards.map((c) => c.id)));
          if (freshTimerRef.current) clearTimeout(freshTimerRef.current);
          freshTimerRef.current = setTimeout(() => {
            setFreshCardIds(new Set());
            freshTimerRef.current = null;
          }, 440);
        }
      } else if (cue.kind === "card_discard") {
        // 统一消费所有来源的 cardsDiscarded（恒心/八门/洗牌②等）：从弃牌者方向飞入弃牌堆
        const dir = seatDirectionMap.get(cue.seat) ?? "self";
        setDiscardSlam({ key: cue.id, dir, count: cue.cards.length });
        if (discardTimerRef.current) clearTimeout(discardTimerRef.current);
        discardTimerRef.current = setTimeout(() => {
          setDiscardSlam(null);
          discardTimerRef.current = null;
        }, 620);
      } else if (cue.kind === "punish_pulse") {
        setShaking(true);
        if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
        shakeTimerRef.current = setTimeout(() => setShaking(false), 280);
      }

      const t = setTimeout(() => {
        ambientTimersRef.current.delete(t);
        acknowledgeCue(cue.id);
      }, Math.max(120, cue.durationMs));
      ambientTimersRef.current.add(t);
    }
  }, [frame.ambient, seatDirectionMap, snapshot.youSeat, playBatch]);

  // 补充事件流音效（严禁补播 room.sync 历史全量，仅对 seq 严格递增的新增量事件发声）
  useEffect(() => {
    if (events.length === 0) return;
    const prevMax = lastSeenEventSeqRef.current;
    const fresh = events.filter((ev) => ev.seq > prevMax);
    if (fresh.length === 0) return;
    lastSeenEventSeqRef.current = fresh[fresh.length - 1].seq;
    const cmds = planExtraEventAudio(fresh, snapshot.youSeat);
    if (cmds.length > 0) playBatch(cmds);
  }, [events, snapshot.youSeat, playBatch]);

  // 读取本地表情静音偏好（客户端 mount 后同步，避免 SSR 水合不一致）
  useEffect(() => {
    try {
      if (window.localStorage.getItem("roft:emotesMuted") === "1") {
        setEmotesMuted(true);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleEmotesMuted = useCallback(() => {
    setEmotesMuted((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("roft:emotesMuted", next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      if (next) {
        setActiveEmotes((curr) => {
          const own = curr[snapshot.youSeat];
          return own ? { [snapshot.youSeat]: own } : {};
        });
      }
      showHint(next ? "已屏蔽对手表情" : "已开启对手表情");
      return next;
    });
  }, [snapshot.youSeat, showHint]);

  // 消费服务端广播的瞬态表情：按 seat 单槽替换 2.4s，并播放对应短音效
  useEffect(() => {
    if (!lastEmote || lastEmote.seq === seenEmoteSeqRef.current) return;
    seenEmoteSeqRef.current = lastEmote.seq;
    if (emotesMuted && lastEmote.seat !== snapshot.youSeat) return;

    const prevTimer = emoteTimersRef.current.get(lastEmote.seat);
    if (prevTimer) clearTimeout(prevTimer);

    setActiveEmotes((curr) => ({ ...curr, [lastEmote.seat]: lastEmote }));
    playSfx(planEmoteAudio(lastEmote.emoteId, lastEmote.seat, snapshot.youSeat));

    const timer = setTimeout(() => {
      emoteTimersRef.current.delete(lastEmote.seat);
      setActiveEmotes((curr) => {
        if (curr[lastEmote.seat]?.seq !== lastEmote.seq) return curr;
        const copy = { ...curr };
        delete copy[lastEmote.seat];
        return copy;
      });
    }, EMOTE_CONFIG.displayDurationMs);
    emoteTimersRef.current.set(lastEmote.seat, timer);
  }, [lastEmote, emotesMuted, snapshot.youSeat, playSfx]);

  useEffect(() => {
    const ambientTimers = ambientTimersRef.current;
    const emoteTimers = emoteTimersRef.current;
    return () => {
      for (const t of ambientTimers) clearTimeout(t);
      ambientTimers.clear();
      for (const t of emoteTimers.values()) clearTimeout(t);
      emoteTimers.clear();
      if (freshTimerRef.current) clearTimeout(freshTimerRef.current);
      if (flyTimerRef.current) clearTimeout(flyTimerRef.current);
      if (discardTimerRef.current) clearTimeout(discardTimerRef.current);
      if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
    };
  }, []);

  const isMultiPending = pending?.kind === "pickMany" || pending?.kind === "pickDiscardCost";
  const multiPickedIds = isMultiPending ? pending.picked : [];

  const handPlayableSet = useMemo(() => {
    if (isMultiPending) {
      return new Set(snapshot.yourHand.map((c) => c.id));
    }
    return playableIds(snapshot);
  }, [snapshot, isMultiPending]);

  const activeW = snapshot.activeWindow;
  const isHandWindow = Boolean(
    activeW &&
      (activeW.type === "drawDiscard" || activeW.type === "handOver") &&
      activeW.actors.includes(snapshot.youSeat),
  );
  useEffect(() => {
    if (isHandWindow && !pending) {
      onStartPickMany();
    }
  }, [isHandWindow, pending, onStartPickMany]);

  const selectedCard = selectedCardId
    ? sortedHand.find((c) => c.id === selectedCardId) ?? null
    : null;

  const selectedPlayVariants = useMemo(() => {
    if (!selectedCard) return { normal: false, assault: false, boost: false };
    const acts = snapshot.legalActions.filter(
      (a): a is Extract<Action, { type: "playCards" }> =>
        a.type === "playCards" && a.cardIds.length === 1 && a.cardIds[0] === selectedCard.id,
    );
    return {
      normal: acts.some((a) => !isAssaultPlay(a) && !isSkillBoostPlay(a)),
      assault: acts.some(isAssaultPlay),
      boost: acts.some(isSkillBoostPlay),
    };
  }, [snapshot.legalActions, selectedCard]);

  const selectedRespondAction = useMemo(() => {
    if (!selectedCard) return null;
    return (
      costActionsOf(snapshot).get(selectedCard.id) ??
      handPickActionsOf(snapshot).get(selectedCard.id) ??
      null
    );
  }, [snapshot, selectedCard]);

  const handleCardClick = (card: Card) => {
    if (isMultiPending) {
      playSfx(multiPickedIds.includes(card.id) ? "card_deselect" : "card_select");
      onTogglePendingCard(card.id);
      return;
    }
    if (selectedCardId === card.id) {
      setSelectedCardId(null);
      if (selectedPlayVariants.normal) {
        onPlayCards([card]);
      } else if (selectedPlayVariants.boost) {
        onPlayCards([card], { modifiers: ["card_value_boost"] });
      } else if (selectedPlayVariants.assault) {
        onPlayCards([card], { modifiers: ["assault_dice"] });
      } else if (selectedRespondAction) {
        onDispatch(selectedRespondAction);
      } else {
        onPlayCards([card]);
      }
      return;
    }
    playSfx("card_select");
    setSelectedCardId(card.id);
  };

  // 点击牌桌空白处收回已抬起的待选牌
  const handleShellClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!selectedCardId) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (
      target.closest(".hand-card:not(:disabled)") ||
      target.closest(".float-cta") ||
      target.closest(".modal-layer") ||
      target.closest(".naked-layer")
    ) {
      return;
    }
    playSfx("card_deselect");
    setSelectedCardId(null);
  };

  const unoAction = snapshot.legalActions.find((a) => a.type === "callUno");
  const drawAction = snapshot.legalActions.find((a) => a.type === "drawCard");
  const endTurnAction = snapshot.legalActions.find((a) => a.type === "endTurn");
  const catchBySeat = useMemo(() => {
    const map = new Map<number, Action>();
    for (const a of snapshot.legalActions) {
      if (a.type === "catchUno") map.set(a.target, a);
    }
    return map;
  }, [snapshot.legalActions]);

  const activeColorKey = snapshot.activeColor ?? "R";
  const activeToken = UNO_COLORS[activeColorKey];

  const isColorPicking = pending?.kind === "color" || pending?.kind === "cancelColor";
  const isSwapReturn = Boolean(
    activeW?.type === "swapReturn" && activeW.actors.includes(snapshot.youSeat),
  );
  const isPenaltyStage = Boolean(
    activeW?.type === "punishStack" && activeW.actors.includes(snapshot.youSeat),
  );
  const isMyTurn = snapshot.currentSeat === snapshot.youSeat && !activeW;
  const isWaitingSelf = isMyTurn || isPenaltyStage || isSwapReturn || isHandWindow;
  const canDraw = Boolean(drawAction);
  const mustDraw = Boolean(
    isMyTurn && drawAction && handPlayableSet.size === 0 && !endTurnAction && !isMultiPending && !pending,
  );
  const keepHandOverAction =
    pending?.kind === "pickMany" && pending.purpose === "handOver"
      ? snapshot.legalActions.find((a) => a.type === "respond" && a.choice === "keep")
      : undefined;
  const handOverTarget =
    pending?.kind === "pickMany" && pending.purpose === "handOver"
      ? handOverContextOf(snapshot)?.target
      : undefined;

  // 选中的牌一旦不再可出（回合切换或窗口变更），立刻清除选中态防止提交非法动作
  useEffect(() => {
    if (selectedCardId && !handPlayableSet.has(selectedCardId)) {
      setSelectedCardId(null);
    }
  }, [selectedCardId, handPlayableSet]);

  // 轮到自己回合的清脆提示音（仅在 false -> true 跃迁时触发）
  useEffect(() => {
    if (isMyTurn && !prevIsMyTurnRef.current) {
      playSfx("turn_yours");
    }
    prevIsMyTurnRef.current = isMyTurn;
  }, [isMyTurn, playSfx]);

  // 错误提示 3.5 秒后自动消散
  useEffect(() => {
    if (!error) return;
    playSfx("ui_error");
    const t = setTimeout(() => onClearError(), 3500);
    return () => clearTimeout(t);
  }, [error, onClearError, playSfx]);

  const inspectedPlayer =
    inspectSeat !== null ? snapshot.players.find((p) => p.seat === inspectSeat) ?? null : null;
  const inspectedSkillId =
    inspectedPlayer && (inspectedPlayer.seat === snapshot.youSeat || inspectedPlayer.revealed)
      ? inspectedPlayer.skillId
      : null;
  const inspectedStatuses: StatusBadgeItem[] = inspectedPlayer
    ? extractPlayerStatuses(inspectedPlayer, nameOf, snapshot)
    : [];
  const discardPile = snapshot.discardPile ?? [];
  const discardTop = discardPile.length > 0 ? discardPile[discardPile.length - 1] : null;
  const selfSkillDef = youPlayer.skillId ? skillById(youPlayer.skillId) : undefined;
  const manualDiceSpotlight =
    frame.spotlight && requiresManualDismiss(frame.spotlight) && frame.spotlight.kind === "dice_roll"
      ? frame.spotlight
      : null;
  const hasDiceOverlay = Boolean(isOwnDiceTakeover || manualDiceSpotlight);
  const showPenaltyDock = isPenaltyStage && !hasDiceOverlay;
  const passiveSpotlight = manualDiceSpotlight ? null : frame.spotlight;

  return (
    <div
      className={`arena-shell${shaking ? " is-shaking" : ""}`}
      onClick={handleShellClick}
      style={
        {
          "--active-suit": activeToken.base,
          "--active-suit-glow": activeToken.glow,
        } as React.CSSProperties
      }
    >
      <EnvBackdrop withTableDeck />

      <header className="hud-bar">
        <div className="hud-group">
          <button
            type="button"
            className="icon-btn icon-btn--square"
            aria-label="返回大厅"
            onClick={onExit}
          >
            ‹
          </button>
          <button
            type="button"
            className="icon-btn icon-btn--square"
            aria-label="行动记录"
            onClick={() => {
              playSfx("ui_modal");
              setLogOpen(true);
            }}
          >
            ☰
          </button>
          <AudioControl />
          {connectionText ? <span className="room-pill">{connectionText}</span> : null}
        </div>

        <span className="room-pill" aria-label={`房间码 ${roomCode}`}>
          <i className="pack-dot" />
          {roomCode}
        </span>
      </header>

      <main className="stage">
        {auras.length > 0 ? (
          <div className="global-aura-bar" data-testid="global-aura-bar">
            {auras.map((a) => (
              <span key={`${a.skillId}-${a.key}`} className="aura-pill">
                ♪ {a.key}
              </span>
            ))}
          </div>
        ) : null}

        <div
          className={`arena-ring${snapshot.direction === -1 ? " arena-ring--ccw" : ""}${reversing ? " is-reversing" : ""}`}
          data-direction={snapshot.direction}
          aria-hidden="true"
        >
          <div
            className="arena-orbit-img"
            style={{ backgroundImage: `url("${ARENA_ORBIT_SVG_URI}")` }}
          />
        </div>

        {orderedOpponents.map((opp, idx) => {
          const catchAct = catchBySeat.get(opp.seat);
          const oppActing = activeW
            ? activeW.actors.includes(opp.seat)
            : snapshot.currentSeat === opp.seat;
          return (
            <OpponentPlate
              key={opp.seat}
              player={opp}
              snapshot={snapshot}
              name={nameOf(opp.seat)}
              placement={placements[idx] ?? "north"}
              isActing={oppActing}
              isDimmed={!oppActing && !isMyTurn && !isPenaltyStage}
              canCatchUno={Boolean(catchAct)}
              activeEmote={activeEmotes[opp.seat] ?? null}
              onInspect={() => setInspectSeat(opp.seat)}
              onCatchUno={() => catchAct && onDispatch(catchAct)}
            />
          );
        })}

        <div className="center-arena">
          <button
            type="button"
            className={`draw-pile-btn${canDraw ? " is-drawable" : ""}${mustDraw ? " is-urgent" : ""}`}
            disabled={!drawAction}
            onClick={() => drawAction && onDispatch(drawAction)}
            aria-label={
              mustDraw
                ? `无牌可出，点击摸牌堆（剩余 ${snapshot.drawPileCount} 张）`
                : `摸牌堆 剩余 ${snapshot.drawPileCount} 张`
            }
            data-testid="draw-pile-btn"
          >
            {mustDraw ? (
              <>
                <span className="draw-ring" aria-hidden="true" />
                <span className="draw-ring draw-ring--delay" aria-hidden="true" />
              </>
            ) : canDraw ? (
              <span className="draw-ring draw-ring--soft" aria-hidden="true" />
            ) : null}
            <span className="draw-pile-tag" aria-hidden="true">
              摸牌
            </span>
            <UnoCard back />
            <span className="pile-badge">{snapshot.drawPileCount}</span>
            {drawFly ? (
              <span
                key={drawFly.key}
                className={`draw-fly draw-fly--${drawFly.dir}`}
                data-testid="draw-fly"
                data-dir={drawFly.dir}
                aria-hidden="true"
              >
                {drawFly.count > 1 ? <span className="draw-fly-count">+{drawFly.count}</span> : null}
              </span>
            ) : null}
          </button>

          <div
            key={snapshot.playedTop?.id ?? "empty"}
            className={`top-pile-btn is-slam is-slam--${slamDir}`}
            aria-label="出牌堆顶牌"
          >
            {snapshot.playedTop ? <UnoCard card={snapshot.playedTop} /> : <UnoCard back />}
            <span
              className="color-beacon"
              style={{ background: activeToken.base }}
              title={`当前颜色：${activeToken.label}`}
            />
          </div>

          <button
            type="button"
            key={discardSlam?.key ?? discardTop?.id ?? "discard-empty"}
            className={`discard-pile-btn${!discardTop ? " is-empty" : ""}${discardSlam ? ` is-discard-slam is-discard-slam--${discardSlam.dir}` : ""}`}
            disabled={discardPile.length === 0}
            onClick={() => {
              if (discardPile.length === 0) return;
              playSfx("ui_modal");
              setDiscardPileOpen(true);
            }}
            aria-label={
              discardTop
                ? `弃牌堆 共 ${discardPile.length} 张，点击查看`
                : "弃牌堆 暂无弃牌"
            }
            data-testid="discard-pile-btn"
            data-discard-dir={discardSlam?.dir ?? ""}
          >
            <span className="discard-pile-tag" aria-hidden="true">
              弃牌
            </span>
            {discardTop ? (
              <UnoCard card={discardTop} />
            ) : (
              <span className="discard-pile-empty" aria-hidden="true">
                空
              </span>
            )}
            <span className="pile-badge">{discardPile.length}</span>
            {discardSlam ? (
              <span className="discard-delta-pop" aria-hidden="true">
                +{discardSlam.count}
              </span>
            ) : null}
          </button>
        </div>
      </main>

      {isWaitingSelf && !hasDiceOverlay ? (
        <div className="turn-bottom-glow" data-testid="turn-bottom-glow" aria-hidden="true" />
      ) : null}

      <section
        className={`dock${showPenaltyDock ? " dock--penalty" : ""}${!hasDiceOverlay && (isColorPicking || isSwapReturn) ? " dock--above-scrim" : ""}${emoteTrayOpen || Boolean(activeEmotes[snapshot.youSeat]) ? " has-emote-ui" : ""}${hasDiceOverlay || (!isMyTurn && !isPenaltyStage && !isMultiPending && !isColorPicking && !isSwapReturn) ? " dock--dim" : ""}`}
        aria-label="操作区"
      >
        <div className="float-cta">
          {pending?.kind === "pickMany" ? (
            <>
              <button
                type="button"
                className="btn btn--gold btn--cta"
                disabled={pending.picked.length < pending.min}
                onClick={onConfirmPickMany}
              >
                {pending.purpose === "parallel"
                  ? `并列出 ${pending.picked.length} 张`
                  : pending.purpose === "drawDiscard"
                    ? `弃置 ${pending.picked.length}/${pending.max} 张`
                    : `交出 ${pending.picked.length}/${pending.max} 张${handOverTarget !== undefined ? `给 ${nameOf(handOverTarget)}` : ""}`}
              </button>
              {keepHandOverAction ? (
                <button
                  type="button"
                  className="btn btn--ghost btn--cta-sub"
                  onClick={() => {
                    onCancelPending();
                    onDispatch(keepHandOverAction);
                  }}
                >
                  不交牌
                </button>
              ) : null}
              {pending.purpose === "parallel" ? (
                <button
                  type="button"
                  className="btn btn--ghost btn--cta-sub"
                  onClick={onCancelPending}
                >
                  取消
                </button>
              ) : null}
            </>
          ) : pending?.kind === "pickDiscardCost" ? (
            <>
              <span className="room-pill">
                选择 {pending.required} 张牌作为技能弃牌代价
              </span>
              <button type="button" className="btn btn--ghost btn--cta-sub" onClick={onCancelPending}>
                取消
              </button>
            </>
          ) : selectedCard ? (
            <>
              {selectedPlayVariants.normal ? (
                <button
                  type="button"
                  className="btn btn--gold btn--cta"
                  onClick={() => {
                    setSelectedCardId(null);
                    onPlayCards([selectedCard]);
                  }}
                >
                  {isPenaltyStage ? "叠加此牌!" : "出牌"}
                </button>
              ) : null}
              {selectedPlayVariants.assault ? (
                <button
                  type="button"
                  className="btn btn--danger btn--cta-sub"
                  onClick={() => {
                    setSelectedCardId(null);
                    onPlayCards([selectedCard], { modifiers: ["assault_dice"] });
                  }}
                >
                  强袭掷骰打
                </button>
              ) : null}
              {selectedPlayVariants.boost ? (
                <button
                  type="button"
                  className="btn btn--indigo btn--cta-sub"
                  onClick={() => {
                    setSelectedCardId(null);
                    onPlayCards([selectedCard], { modifiers: ["card_value_boost"] });
                  }}
                >
                  升 1 点打出
                </button>
              ) : null}
              {!selectedPlayVariants.normal &&
              !selectedPlayVariants.assault &&
              !selectedPlayVariants.boost &&
              selectedRespondAction ? (
                <button
                  type="button"
                  className="btn btn--gold btn--cta"
                  onClick={() => {
                    setSelectedCardId(null);
                    onDispatch(selectedRespondAction);
                  }}
                >
                  {buttonLabel(selectedRespondAction, snapshot, nameOf)}
                </button>
              ) : null}
            </>
          ) : (
            <>
              {isSwapReturn ? (
                <span className="room-pill">{sayFor(snapshot, nameOf)}</span>
              ) : null}
              {isMyTurn &&
              !isSwapReturn &&
              !isPenaltyStage &&
              youPlayer.statuses.some((st) => STATUS_REGISTRY[st.id]?.suppressesSkills) ? (
                <span className="room-pill" data-testid="turn-status-hint">
                  {sayFor(snapshot, nameOf)}
                </span>
              ) : null}
              {mustDraw && drawAction ? (
                <button
                  type="button"
                  className="btn btn--gold btn--cta"
                  onClick={() => onDispatch(drawAction)}
                  data-testid="draw-cta-btn"
                >
                  摸一张牌
                </button>
              ) : null}
              {snapshot.canPlayMultiple && isMyTurn && !isPenaltyStage ? (
                <button
                  type="button"
                  className="btn btn--indigo btn--cta-sub"
                  onClick={() => {
                    setSelectedCardId(null);
                    onStartPickMany();
                  }}
                >
                  并列多选
                </button>
              ) : null}
              {endTurnAction ? (
                <button
                  type="button"
                  className="btn btn--indigo btn--cta"
                  onClick={() => onDispatch(endTurnAction)}
                >
                  过回合
                </button>
              ) : null}
            </>
          )}
        </div>

        <div className="dock-trio" data-testid="dock-trio">
          <SelfProfileDock
            player={youPlayer}
            snapshot={snapshot}
            name={nameOf(youPlayer.seat)}
            skillSlot={slots.skill}
            isMyTurn={isWaitingSelf}
            activeEmote={activeEmotes[youPlayer.seat] ?? null}
            onInspectSelf={() => setInspectSeat(youPlayer.seat)}
            onDispatchSkill={onDispatch}
            onOpenSkillOptions={() => {
              playSfx("ui_modal");
              setSkillOptionsOpen(true);
            }}
            onDisabledHint={showHint}
          />

          <HandRail
            cards={sortedHand}
            playableIds={handPlayableSet}
            pickedIds={isMultiPending ? multiPickedIds : selectedCardId ? [selectedCardId] : []}
            freshIds={freshCardIds}
            launchingIds={launchingIds}
            multiMode={isMultiPending}
            peekOnly={isColorPicking}
            onCardClick={handleCardClick}
          />

          <div className="uno-col">
            <EmoteControl
              muted={emotesMuted}
              onToggleMute={toggleEmotesMuted}
              onSendEmote={(id) => onSendEmote?.(id)}
              onOpenChange={setEmoteTrayOpen}
            />
            <button
              type="button"
              className="action-orb-red uno-btn"
              disabled={!unoAction}
              onClick={() => unoAction && onDispatch(unoAction)}
              aria-label="喊 UNO"
              data-testid="uno-btn"
            >
              UNO!
            </button>
          </div>
        </div>
      </section>

      <BurstOverlay
        snapshot={snapshot}
        pending={pending}
        diceCue={manualDiceSpotlight}
        nameOf={nameOf}
        onDispatch={onDispatch}
        onAckDiceCue={acknowledgeCue}
        onPickColor={onPickColor}
        onPickShuffleMode={onPickShuffleMode}
        onPickDeclare={onPickDeclaration}
        onCancelPending={onCancelPending}
      />

      <DraftModal snapshot={snapshot} onDispatch={onDispatch} />

      <NakedSkillPopup
        open={inspectSeat !== null}
        skillId={inspectedSkillId}
        owner={
          inspectedPlayer
            ? {
                name: nameOf(inspectedPlayer.seat),
                seat: inspectedPlayer.seat,
                skillId: inspectedSkillId,
              }
            : null
        }
        statuses={inspectedStatuses}
        onClose={() => setInspectSeat(null)}
      />

      {logOpen ? (
        <div
          className="modal-layer"
          role="dialog"
          aria-modal="true"
          aria-label="行动记录"
          onClick={() => setLogOpen(false)}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>
                行动记录
                {allLogs.length > 0 ? (
                  <small style={{ marginLeft: 8, fontSize: 12, color: "var(--ink-soft)", fontWeight: 700 }}>
                    最近 {visibleLogs.length} 条
                  </small>
                ) : null}
              </h2>
              <button
                type="button"
                className="icon-btn icon-btn--square"
                aria-label="关闭"
                onClick={() => setLogOpen(false)}
              >
                ×
              </button>
            </div>
            {visibleLogs.length === 0 ? (
              <p style={{ color: "var(--ink-soft)", textAlign: "center" }}>暂无记录</p>
            ) : (
              <>
                <ul
                  className="log-list"
                  data-testid="log-list"
                  onScroll={(e) => {
                    const el = e.currentTarget;
                    if (
                      hasMoreLogs &&
                      !loadingMoreLogs &&
                      el.scrollHeight - el.scrollTop - el.clientHeight < 48
                    ) {
                      handleLoadMoreLogs();
                    }
                  }}
                >
                  {visibleLogs.map((line) => (
                    <li key={line.seq}>
                      <strong>{line.who}</strong>
                      <span>{line.what}</span>
                    </li>
                  ))}
                </ul>
                {hasMoreLogs ? (
                  <div style={{ display: "flex", justifyContent: "center", marginTop: 12 }}>
                    <button
                      type="button"
                      className="btn btn--ghost btn--cta-sub"
                      disabled={loadingMoreLogs}
                      onClick={handleLoadMoreLogs}
                      data-testid="load-more-logs-btn"
                    >
                      {loadingMoreLogs ? "加载中…" : "加载更早 10 条"}
                    </button>
                  </div>
                ) : null}
              </>
            )}
          </div>
        </div>
      ) : null}

      {skillOptionsOpen && !slots.skill.disabled && slots.skill.actions.length > 1 ? (
        <>
          <div
            className="focus-scrim is-open"
            onClick={() => setSkillOptionsOpen(false)}
            aria-hidden="true"
          />
          <div
            className="burst-stage burst-stage--panel"
            role="dialog"
            aria-modal="true"
            aria-label="选择技能选项"
            data-testid="skill-options-modal"
          >
            <strong style={{ fontSize: 17, color: "var(--gold-hi)", textAlign: "center" }}>
              {selfSkillDef ? `${selfSkillDef.sigil} ${selfSkillDef.name} · 选择发动项` : "选择技能选项"}
            </strong>
            <div className="skill-option-grid">
              {slots.skill.actions.map((act, idx) => (
                <button
                  key={idx}
                  type="button"
                  className="btn btn--gold btn--cta-sub"
                  onClick={() => {
                    playSfx("ui_click");
                    setSkillOptionsOpen(false);
                    onDispatch(act);
                  }}
                >
                  {slots.skill.itemLabels?.[idx] ?? slots.skill.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => {
                playSfx("ui_click");
                setSkillOptionsOpen(false);
              }}
            >
              取消
            </button>
          </div>
        </>
      ) : null}

      {discardPileOpen ? (
        <div
          className="modal-layer"
          role="dialog"
          aria-modal="true"
          aria-label="弃牌堆"
          data-testid="discard-pile-modal"
          onClick={() => setDiscardPileOpen(false)}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>
                弃牌堆
                <small style={{ marginLeft: 8, fontSize: 12, color: "var(--ink-soft)", fontWeight: 700 }}>
                  共 {discardPile.length} 张（最新在前）
                </small>
              </h2>
              <button
                type="button"
                className="icon-btn icon-btn--square"
                aria-label="关闭"
                onClick={() => setDiscardPileOpen(false)}
              >
                ×
              </button>
            </div>
            {discardPile.length === 0 ? (
              <p style={{ color: "var(--ink-soft)", textAlign: "center" }}>暂无弃牌</p>
            ) : (
              <div className="discard-pile-grid">
                {[...discardPile].reverse().map((card) => (
                  <UnoCard key={card.id} card={card} />
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}

      {passiveSpotlight || frame.banner ? (
        <div className="cue-stage" data-testid="cue-stage" aria-live="polite">
          {passiveSpotlight?.kind === "skill_reveal" ? (
            (() => {
              const cue = passiveSpotlight;
              const def = skillById(cue.skillId);
              const vis = skillVisualOf(cue.skillId);
              const art = skillArtBackgroundStyle(cue.skillId, "avatar");
              return (
                <div key={cue.id} className="cue-banner">
                  <span
                    className="cue-banner-avatar"
                    style={
                      art ?? {
                        background: `linear-gradient(150deg, ${vis.bgFrom}, ${vis.bgTo})`,
                      }
                    }
                    aria-hidden="true"
                  >
                    {!art ? vis.emblem : null}
                  </span>
                  <div className="cue-banner-body">
                    <strong>{def?.name ?? "技能"}</strong>
                    <span>{nameOf(cue.seat)} · 亮出技能</span>
                  </div>
                </div>
              );
            })()
          ) : passiveSpotlight?.kind === "hands_shuffle" ? (
            <div key={passiveSpotlight.id} className="cue-shuffle-ring">
              ✦ {nameOf(passiveSpotlight.seat)} 发动全员洗牌!
            </div>
          ) : null}

          {frame.banner?.kind === "uno_alert" ? (
            <div key={frame.banner.id} className="cue-uno-burst">
              {frame.banner.variant === "called"
                ? `${nameOf(frame.banner.seat)} UNO!`
                : frame.banner.variant === "caught"
                  ? `抓到 ${frame.banner.target !== undefined ? nameOf(frame.banner.target) : ""} 漏喊!`
                  : `${nameOf(frame.banner.seat)} 误喊罚牌!`}
            </div>
          ) : frame.banner?.kind === "skill_activate" ? (
            (() => {
              const cue = frame.banner;
              const def = skillById(cue.skillId);
              const vis = skillVisualOf(cue.skillId);
              const art = skillArtBackgroundStyle(cue.skillId, "avatar");
              return (
                <div key={cue.id} className="cue-banner">
                  <span
                    className="cue-banner-avatar"
                    style={
                      art ?? {
                        background: `linear-gradient(150deg, ${vis.bgFrom}, ${vis.bgTo})`,
                      }
                    }
                    aria-hidden="true"
                  >
                    {!art ? vis.emblem : null}
                  </span>
                  <div className="cue-banner-body">
                    <strong>{def?.name ?? "技能"}</strong>
                    <span>{nameOf(cue.seat)} · 发动技能</span>
                  </div>
                </div>
              );
            })()
          ) : frame.banner?.kind === "status_change" ? (
            <div key={frame.banner.id} className="cue-status-pop">
              {nameOf(frame.banner.seat)}{" "}
              {frame.banner.action === "grant" ? `获得「${frame.banner.status}」` : `解除「${frame.banner.status}」`}
            </div>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <div
          className="turn-toast"
          role="alert"
          onClick={onClearError}
          style={{ pointerEvents: "auto" }}
        >
          {error.text}
        </div>
      ) : hintText ? (
        <div
          className="turn-toast"
          role="status"
          data-testid="hint-toast"
          onClick={() => setHintText(null)}
          style={{ pointerEvents: "auto" }}
        >
          {hintText}
        </div>
      ) : null}
    </div>
  );
}
