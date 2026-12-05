// Transport
export { createBrowserSocketFactory } from "./transport/browser.ts";
export { createWechatSocketFactory } from "./transport/wechat.ts";
export type { WechatConnectSocket, WechatSocketTask } from "./transport/wechat.ts";
export { GameTransport, newIdempotencyKey } from "./transport/ws-client.ts";
export type { ActionSendResult, EventsPageResult, MetaSendResult } from "./transport/ws-client.ts";
export type {
  ConnectionState,
  SocketFactory,
  SocketLike,
  TransportListener,
  TransportOptions,
} from "./transport/types.ts";

// Store & Pending Input State Machine
export { GameStore } from "./store/game-store.ts";
export type { StoreListener } from "./store/game-store.ts";
export {
  confirmPickMany,
  createPickManyPending,
  prepareActionIntent,
  preparePlayCards,
  resolvePendingColor,
  resolvePendingDeclare,
  resolvePendingShuffleMode,
  togglePendingCard,
} from "./store/pending.ts";
export type { IntentResolution } from "./store/pending.ts";
export type { ChannelError, GameStoreState, PendingInput, SeatEmote } from "./store/types.ts";

// Motion Cues & Presentation Sequencer
export { CUE_DURATIONS, planEventCues } from "./motion/event-cues.ts";
export type { EventCue } from "./motion/event-cues.ts";
export { inFlightPlayCardIds, requiresManualDismiss, selectPresentationFrame } from "./motion/cue-sequencer.ts";
export type { AmbientEffectCue, BannerCue, PresentationFrame, SpotlightCue } from "./motion/cue-sequencer.ts";

// Audio Planning & BGM Selection
export { BGM_TRACKS, isBardSongKey, LOBBY_BGM, selectBgmTrack } from "./audio/bgm-selector.ts";
export {
  DICE_LAND_DELAY_MS,
  MAX_STAGGER_HITS,
  PERSPECTIVE_GAIN,
  planCueAudio,
  planEmoteAudio,
  planExtraEventAudio,
  punishPitchForTotal,
  sfxIdForCard,
  STAGGER_MS,
} from "./audio/sfx-planner.ts";
export { DEFAULT_AUDIO_PREFS } from "./audio/types.ts";
export type { AudioDriver, AudioPrefs, BgmSelection, BgmTrackId, SfxId, SfxPlayCommand } from "./audio/types.ts";

// View-Model
export { DEFAULT_DICE_SIDES, diceCaption, diceLabel, diceSidesOf } from "./view-model/dice.ts";
export type { DiceMetaLike } from "./view-model/dice.ts";
export {
  asColor,
  cardColorClass,
  cardFaceLabel,
  cardLabel,
  colorLabel,
  COLORS,
  colorSwatch,
  DECLARABLE_CARDS,
  diffHand,
  faceLabel,
  isWildCard,
  sortHand,
} from "./view-model/cards.ts";
export type { HandDelta } from "./view-model/cards.ts";
export { dockSlots } from "./view-model/dock-slots.ts";
export type { DockSlots, Slot, SlotName, SlotTone } from "./view-model/dock-slots.ts";
export { buttonLabel, CHOICE_LABEL, eatLabel, handHint, sayFor, sealNote } from "./view-model/hud-copy.ts";
export type { NameOf } from "./view-model/hud-copy.ts";
export {
  costActionsOf,
  draftOptionsOf,
  drawDiscardPicksOf,
  drawOfferPicksOf,
  eatDiceOf,
  handOverContextOf,
  handPickActionsOf,
  isAssaultPlay,
  isSkillBoostPlay,
  playableIds,
  playActionsOf,
  wildColorLockFor,
} from "./view-model/legal.ts";
export type { ActivateSkillAction, PlayCardsAction, RespondAction } from "./view-model/legal.ts";
export { humanReason, knownReasons } from "./view-model/reasons.ts";
export { buildLogLines, humanizeEvent } from "./view-model/room-log.ts";
export type { LogKind, LogLine } from "./view-model/room-log.ts";
export {
  allSkills,
  CREED,
  CREED_FOOTNOTE,
  discardCostOf,
  effectDefOf,
  effectLabel,
  formatSeatPick,
  globalPicks,
  isStealSwapEffect,
  needsDeclaration,
  seatPicks,
  skillById,
  SKILLS,
  SUITS,
} from "./view-model/skills.ts";
export type { ChosenPick, Skill, SkillCopy, Suit } from "./view-model/skills.ts";
export {
  findPlayerStatus,
  hasPlayerStatus,
  sealedBySeat,
  statusIdsOfPlayer,
} from "./view-model/status.ts";
