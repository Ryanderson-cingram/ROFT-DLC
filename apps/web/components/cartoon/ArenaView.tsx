"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Action, Card, ClientSnapshot, Color, Face, ShuffleChoice, SkillBehavior } from "@roft/engine";
import type { ClientEvent, RoomMember } from "@roft/protocol";
import {
  buildLogLines,
  buttonLabel,
  costActionsOf,
  dockSlots,
  globalPicks,
  handOverContextOf,
  handPickActionsOf,
  isAssaultPlay,
  isSkillBoostPlay,
  playableIds,
  sayFor,
  skillById,
  sortHand,
  type ChannelError,
  type EventCue,
  type HandDelta,
  type PendingInput,
} from "@roft/client-core";
import { ARENA_ORBIT_SVG_URI, skillArtBackgroundStyle, skillVisualOf, UNO_COLORS } from "@roft/design-tokens";
import { BurstOverlay } from "./BurstOverlay";
import { diceReasonLabel, DiceStage } from "./DiceStage";
import { DraftModal } from "./DraftModal";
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
  cues: EventCue[];
  handDelta?: HandDelta;
  error: ChannelError | null;
  connectionText?: string;
  onExit: () => void;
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
  cues,
  handDelta,
  error,
  connectionText,
  onExit,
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
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [inspectSeat, setInspectSeat] = useState<number | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const [logLimit, setLogLimit] = useState(10);
  const [reversing, setReversing] = useState(false);
  const [freshCardIds, setFreshCardIds] = useState<Set<string>>(() => new Set());
  const [launchingIds, setLaunchingIds] = useState<Set<string>>(() => new Set());
  const [slamDir, setSlamDir] = useState<SlamDirection>("self");
  const [drawFly, setDrawFly] = useState<{ key: string; dir: SeatPlacement } | null>(null);
  const [shaking, setShaking] = useState(false);
  const [activeBanner, setActiveBanner] = useState<EventCue | null>(null);
  const [activeDiceCue, setActiveDiceCue] = useState<Extract<EventCue, { kind: "dice_roll" }> | null>(null);
  const prevDirRef = useRef(snapshot.direction);
  const seenCuesRef = useRef<Set<string>>(new Set());
  const ackTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const onAckCueRef = useRef(onAckCue);
  onAckCueRef.current = onAckCue;
  const freshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const diceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
  const allLogs = useMemo(() => buildLogLines(events, nameOf).reverse(), [events, nameOf]);
  const visibleLogs = useMemo(() => allLogs.slice(0, logLimit), [allLogs, logLimit]);
  const hasMoreLogs = logLimit < allLogs.length || hasMoreLogsOnServer;

  // 状态推进、报错或打开客户端选色/洗牌模态时清除乐观飞出态
  useEffect(() => {
    setLaunchingIds((prev) => (prev.size > 0 ? new Set() : prev));
  }, [snapshot.version, error, pending]);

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

  // 消费跨端 EventCue 队列：驱动分方向飞牌、对手摸牌飞背、技能/UNO/状态非阻塞演出与桌震
  useEffect(() => {
    if (cues.length === 0) return;

    for (const cue of cues) {
      if (seenCuesRef.current.has(cue.id)) continue;
      seenCuesRef.current.add(cue.id);
      if (seenCuesRef.current.size > 160) {
        const first = seenCuesRef.current.values().next().value;
        if (first) seenCuesRef.current.delete(first);
      }

      if (cue.kind === "card_play") {
        setSlamDir(seatDirectionMap.get(cue.seat) ?? "self");
      } else if (cue.kind === "card_draw") {
        if (cue.seat === snapshot.youSeat && cue.cards && cue.cards.length > 0) {
          setFreshCardIds(new Set(cue.cards.map((c) => c.id)));
          if (freshTimerRef.current) clearTimeout(freshTimerRef.current);
          freshTimerRef.current = setTimeout(() => {
            setFreshCardIds(new Set());
            freshTimerRef.current = null;
          }, 440);
        } else if (cue.seat !== snapshot.youSeat) {
          const dir = seatDirectionMap.get(cue.seat);
          if (dir && dir !== "self") {
            setDrawFly({ key: cue.id, dir });
            if (flyTimerRef.current) clearTimeout(flyTimerRef.current);
            flyTimerRef.current = setTimeout(() => setDrawFly(null), 360);
          }
        }
      } else if (cue.kind === "dice_roll") {
        // 自己正在处理 diceTakeover 窗口时由 BurstOverlay 承接，其余全场景（血棘/伤逝/司夜/强袭/他人重掷）由桌心演出
        const ownTakeover =
          snapshot.activeWindow?.type === "diceTakeover" &&
          snapshot.activeWindow.actors.includes(snapshot.youSeat);
        if (!ownTakeover && cue.values.length > 0) {
          setActiveDiceCue(cue);
          if (diceTimerRef.current) clearTimeout(diceTimerRef.current);
          diceTimerRef.current = setTimeout(
            () => setActiveDiceCue((cur) => (cur?.id === cue.id ? null : cur)),
            1550,
          );
        }
      } else if (cue.kind === "punish_pulse") {
        setShaking(true);
        if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
        shakeTimerRef.current = setTimeout(() => setShaking(false), 280);
      } else if (
        cue.kind === "skill_reveal" ||
        cue.kind === "skill_activate" ||
        cue.kind === "uno_alert" ||
        cue.kind === "status_change" ||
        cue.kind === "hands_shuffle"
      ) {
        setActiveBanner(cue);
        if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
        bannerTimerRef.current = setTimeout(
          () => setActiveBanner((cur) => (cur?.id === cue.id ? null : cur)),
          Math.max(cue.durationMs + 420, 950),
        );
        if (cue.kind === "uno_alert") {
          setShaking(true);
          if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
          shakeTimerRef.current = setTimeout(() => setShaking(false), 280);
        }
      }

      if (onAckCueRef.current) {
        const t = setTimeout(() => {
          ackTimersRef.current.delete(t);
          onAckCueRef.current?.(cue.id);
        }, Math.max(120, cue.durationMs));
        ackTimersRef.current.add(t);
      }
    }
  }, [cues, seatDirectionMap, snapshot.youSeat]);

  useEffect(() => {
    const ackTimers = ackTimersRef.current;
    return () => {
      for (const t of ackTimers) clearTimeout(t);
      ackTimers.clear();
      if (freshTimerRef.current) clearTimeout(freshTimerRef.current);
      if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
      if (diceTimerRef.current) clearTimeout(diceTimerRef.current);
      if (flyTimerRef.current) clearTimeout(flyTimerRef.current);
      if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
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

  const playWithFeedback = (
    cards: Card[],
    opts?: { mode?: ShuffleChoice; modifiers?: SkillBehavior[] },
  ) => {
    // 非无色/洗牌直接飞牌：先给瞬时上浮反馈，避免等待跨网回包时的滞涩感
    const needsModal =
      cards.length === 4 ||
      (cards.length === 1 && (cards[0].color === null || (cards[0].face === "shuffle" && !opts?.mode)));
    if (!needsModal && cards.length > 0) {
      setLaunchingIds(new Set(cards.map((c) => c.id)));
    }
    if (opts) {
      onPlayCards(cards, opts);
    } else {
      onPlayCards(cards);
    }
  };

  const handleCardClick = (card: Card) => {
    if (isMultiPending) {
      onTogglePendingCard(card.id);
      return;
    }
    if (selectedCardId === card.id) {
      setSelectedCardId(null);
      if (selectedPlayVariants.normal) {
        playWithFeedback([card]);
      } else if (selectedPlayVariants.boost) {
        playWithFeedback([card], { modifiers: ["card_value_boost"] });
      } else if (selectedPlayVariants.assault) {
        playWithFeedback([card], { modifiers: ["assault_dice"] });
      } else if (selectedRespondAction) {
        onDispatch(selectedRespondAction);
      } else {
        playWithFeedback([card]);
      }
      return;
    }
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

  // 错误提示 3.5 秒后自动消散
  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => onClearError(), 3500);
    return () => clearTimeout(t);
  }, [error, onClearError]);

  const inspectedPlayer =
    inspectSeat !== null ? snapshot.players.find((p) => p.seat === inspectSeat) ?? null : null;
  const inspectedSkillId =
    inspectedPlayer && (inspectedPlayer.seat === snapshot.youSeat || inspectedPlayer.revealed)
      ? inspectedPlayer.skillId
      : null;
  const inspectedStatuses: StatusBadgeItem[] = inspectedPlayer
    ? extractPlayerStatuses(inspectedPlayer, nameOf)
    : [];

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
            onClick={() => setLogOpen(true)}
          >
            ☰
          </button>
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
              name={nameOf(opp.seat)}
              placement={placements[idx] ?? "north"}
              isActing={oppActing}
              isDimmed={!oppActing && !isMyTurn && !isPenaltyStage}
              canCatchUno={Boolean(catchAct)}
              onInspect={() => setInspectSeat(opp.seat)}
              onCatchUno={() => catchAct && onDispatch(catchAct)}
            />
          );
        })}

        <div className="center-arena">
          <button
            type="button"
            className={`draw-pile-btn${mustDraw ? " is-urgent" : ""}`}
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
            ) : null}
            <UnoCard back />
            <span className="pile-badge">{snapshot.drawPileCount}</span>
            {drawFly ? (
              <span
                key={drawFly.key}
                className={`draw-fly draw-fly--${drawFly.dir}`}
                aria-hidden="true"
              />
            ) : null}
          </button>

          <div
            key={snapshot.playedTop?.id ?? "empty"}
            className={`top-pile-btn is-slam is-slam--${slamDir}`}
            aria-label="弃牌堆顶牌"
          >
            {snapshot.playedTop ? <UnoCard card={snapshot.playedTop} /> : <UnoCard back />}
            <span
              className="color-beacon"
              style={{ background: activeToken.base }}
              title={`当前颜色：${activeToken.label}`}
            />
          </div>
        </div>
      </main>

      <section
        className={`dock${isPenaltyStage ? " dock--penalty" : ""}${isColorPicking || isSwapReturn ? " dock--above-scrim" : ""}${!isMyTurn && !isPenaltyStage && !isMultiPending && !isColorPicking && !isSwapReturn ? " dock--dim" : ""}`}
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
                    playWithFeedback([selectedCard]);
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
                    playWithFeedback([selectedCard], { modifiers: ["assault_dice"] });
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
                    playWithFeedback([selectedCard], { modifiers: ["card_value_boost"] });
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
            name={nameOf(youPlayer.seat)}
            skillSlot={slots.skill}
            onInspectSelf={() => setInspectSeat(youPlayer.seat)}
            onDispatchSkill={onDispatch}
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
        nameOf={nameOf}
        onDispatch={onDispatch}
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

      {activeBanner || activeDiceCue ? (
        <div className="cue-stage" data-testid="cue-stage" aria-live="polite">
          {activeDiceCue ? (
            <DiceStage
              rollKey={activeDiceCue.id}
              values={activeDiceCue.values}
              caption={`${diceReasonLabel(activeDiceCue.reason)} · ${nameOf(activeDiceCue.seat)}`}
            />
          ) : null}
          {activeBanner?.kind === "uno_alert" ? (
            <div key={activeBanner.id} className="cue-uno-burst">
              {activeBanner.variant === "called"
                ? `${nameOf(activeBanner.seat)} UNO!`
                : activeBanner.variant === "caught"
                  ? `抓到 ${activeBanner.target !== undefined ? nameOf(activeBanner.target) : ""} 漏喊!`
                  : `${nameOf(activeBanner.seat)} 误喊罚牌!`}
            </div>
          ) : activeBanner?.kind === "skill_reveal" || activeBanner?.kind === "skill_activate" ? (
            (() => {
              const def = skillById(activeBanner.skillId);
              const vis = skillVisualOf(activeBanner.skillId);
              const art = skillArtBackgroundStyle(activeBanner.skillId, "avatar");
              return (
                <div key={activeBanner.id} className="cue-banner">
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
                    <span>
                      {nameOf(activeBanner.seat)} ·{" "}
                      {activeBanner.kind === "skill_reveal" ? "亮出技能" : "发动技能"}
                    </span>
                  </div>
                </div>
              );
            })()
          ) : activeBanner?.kind === "status_change" ? (
            <div key={activeBanner.id} className="cue-status-pop">
              {nameOf(activeBanner.seat)}{" "}
              {activeBanner.action === "grant" ? `获得「${activeBanner.status}」` : `解除「${activeBanner.status}」`}
            </div>
          ) : activeBanner?.kind === "hands_shuffle" ? (
            <div key={activeBanner.id} className="cue-shuffle-ring">
              ✦ {nameOf(activeBanner.seat)} 发动全员洗牌!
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
      ) : null}
    </div>
  );
}
