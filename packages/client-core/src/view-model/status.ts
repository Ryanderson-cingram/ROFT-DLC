import type { SnapshotPlayer, StatusId, StatusInstance } from "@roft/engine";

/** 判断玩家身上是否存在指定结构化状态（新版引擎 `StatusInstance[]`）。 */
export const hasPlayerStatus = (
  player: Pick<SnapshotPlayer, "statuses"> | null | undefined,
  statusId: StatusId,
): boolean => !!player?.statuses.some((s) => s.id === statusId);

/** 查找玩家身上指定状态的实例详情（含 `bySeat` / `sourceSkill`）。 */
export const findPlayerStatus = (
  player: Pick<SnapshotPlayer, "statuses"> | null | undefined,
  statusId: StatusId,
): StatusInstance | undefined => player?.statuses.find((s) => s.id === statusId);

/** 获取封印该玩家的施加者座位号（取代旧版冗余字段 `player.sealedBy`）。 */
export const sealedBySeat = (
  player: Pick<SnapshotPlayer, "statuses"> | null | undefined,
): number | null => {
  const inst = findPlayerStatus(player, "封印");
  return inst?.bySeat ?? null;
};

/** 列出玩家当前全部状态 ID（供状态徽章渲染）。 */
export const statusIdsOfPlayer = (
  player: Pick<SnapshotPlayer, "statuses"> | null | undefined,
): StatusId[] => (player?.statuses ?? []).map((s) => s.id);
