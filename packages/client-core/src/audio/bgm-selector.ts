import type { ClientSnapshot } from "@roft/engine";
import { globalPicks } from "../view-model/skills.ts";
import { hasPlayerStatus } from "../view-model/status.ts";
import type { BgmSelection, BgmTrackId } from "./types.ts";

/**
 * 吟游四支歌声各自的曲目映射。
 * 键逐字等于 `Board.chosen` 里的选项名（04 ♣5 卡面原文），文件名全部使用 ASCII 拼音以防 APFS NFD/NFC 404。
 */
export const BGM_TRACKS: Readonly<Record<string, { readonly trackId: BgmTrackId; readonly src: string }>> = {
  活泼板: { trackId: "huopoban", src: "/bgm/huopoban.mp3" },
  战争序: { trackId: "zhanzhengxu", src: "/bgm/zhanzhengxu.mp3" },
  樱时雨: { trackId: "yingshiyu", src: "/bgm/yingshiyu.mp3" },
  行进曲: { trackId: "xingjinqu", src: "/bgm/xingjinqu.mp3" },
};

/** 没有全局歌声时的常态牌桌曲。 */
export const LOBBY_BGM: BgmSelection = {
  trackId: "lobby",
  src: "/bgm/lobby.mp3",
  paused: false,
  name: null,
};

/** 判断一个选项 key 是否为吟游四支歌声之一（第二道白名单闸门）。 */
export function isBardSongKey(key: unknown): key is keyof typeof BGM_TRACKS {
  return typeof key === "string" && Object.prototype.hasOwnProperty.call(BGM_TRACKS, key);
}

/**
 * 纯函数：快照 → 此刻该放哪一支 BGM、是否暂停。
 *
 * 双闸门守卫（与 `<GlobalPick>` 同一真相源，不硬编码 `club-5` 技能 ID）：
 * 1. `globalPicks(snapshot)`：过滤掉座位级选项（如专精♥9 的定色）；
 * 2. `isBardSongKey(pick.key)`：拦截其它 `targeting: "global"` 条目（如吟游①自身、强袭♦1②）。
 *
 * 封印语义（06-Q65 只压制不清值）：
 * - 唱歌者被「封印」时返回 `paused: true` 且 `src` 不变 → 解封后从原处无缝续播；
 * - 别人被封印不受影响。
 */
export function selectBgmTrack(snapshot: ClientSnapshot | null | undefined): BgmSelection {
  if (!snapshot) return LOBBY_BGM;
  const pick = globalPicks(snapshot).find((p) => isBardSongKey(p.key));
  if (!pick) return LOBBY_BGM;
  const entry = BGM_TRACKS[pick.key];
  const singer = snapshot.players.find((p) => p.seat === pick.seat);
  const sealed = hasPlayerStatus(singer, "封印");
  return {
    trackId: entry.trackId,
    src: entry.src,
    paused: sealed,
    name: pick.key,
  };
}
