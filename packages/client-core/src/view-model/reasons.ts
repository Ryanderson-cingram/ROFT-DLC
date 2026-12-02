/**
 * 服务端/引擎拒因 → 玩家可读中文人话（L2 错误提示唯一真相源）。
 * Web 与 Taro 4 小程序共用，覆盖引擎全量 `reject(...)`、`malformed(...)`、协议层与网关错误。
 */
const SAYINGS: Record<string, string> = {
  // —— 编排层 / 长连接网关 / 大厅 ——
  room_not_found: "没找到这个房间，房间码再核对一下。",
  room_full: "这一桌已经满 4 人了。",
  already_started: "这一桌已经开局了，进不去。",
  not_a_member: "你不在这一桌。",
  not_in_room: "你还没加入任何房间。",
  not_the_host: "这件事只有房主能做。",
  not_a_bot: "只能请 AI 离座——真人要他自己退。",
  bad_seat_count: "3–4 人才能开桌。",
  no_bot_available: "没有空闲的 AI 了。",
  not_in_lobby: "这一桌已经开过局了。",
  game_in_progress: "对局还没结束，现在不能退出房间。",
  game_not_finished: "这一局还没打完，不能重新开局。",
  version_conflict: "桌面刚变过，重新看一眼再操作。",
  bad_idempotency_key: "这次请求格式不对，刷新后重试。",
  bad_action: "动作格式不对，刷新后再试。",
  bad_request: "请求格式不对。",
  invalid_message: "收到了无法识别的通信帧。",
  protocol_version_mismatch: "客户端版本过旧，请更新后重新进入。",
  apply_failed: "服务暂时繁忙，请稍后再试。",
  internal_error: "服务开了个小差，请稍后再试。",
  network: "网络连接中断，正在尝试重连。",
  disconnected: "长连接已断开，请稍候重连。",
  timeout: "请求超时，请检查网络后重试。",
  meta_in_flight: "上一条房间操作还在处理中，请稍候。",
  unauthenticated: "登录状态已失效，请重新登录。",

  // —— 轮次与阶段 ——
  not_started: "这一桌还没开局。",
  not_your_turn: "还没轮到你。",
  wrong_phase: "这个阶段不能做这件事。",
  not_turn_start: "这个技能只能在回合开始阶段发动。",
  pending_window: "有人正在响应窗口里，等一下。",

  // —— 出牌 ——
  illegal_card: "这张牌接不上牌顶。",
  not_in_hand: "你手里没有这张牌。",
  single_card_only: "一次只能打一张——多张要靠并列，而且得先亮出来。",
  bad_shape: "这几张凑不成并列：2 张同色同数 / 4 张同数 / 6 张同色，且都得是数字牌。",
  color_required: "打变色牌要先选颜色。",
  color_not_allowed: "这一手不用选颜色（有色牌自带颜色）。",
  color_locked: "这张牌的颜色被锁住了，只能定成高亮的那个色。",
  shuffle_choice_required: "打洗牌牌要先挑卡面上的那一项。",
  shuffle_choice_not_allowed: "只有洗牌牌才挑卡面选项。",
  assault_unavailable: "现在用不了强袭的掷骰打法。",
  modifier_unavailable: "当前的出牌技能加成现在用不了。",
  bad_modifiers: "附带的出牌加成参数不对。",

  // —— 惩罚链 ——
  must_stack: "被叠住了：只能接惩罚牌，或者吃下。",
  cannot_stack: "你手里没有能接的惩罚牌，只能吃下。",
  no_punish: "现在没有惩罚链。",

  // —— 摸牌与结束回合 ——
  must_draw_first: "先摸一张牌才能结束回合。",
  must_play_drawn_or_end: "这一回合只能打刚摸到的那张，或者结束回合。",
  already_drawn: "这一回合已经摸过牌了。",
  deck_empty: "牌堆空了，摸不到牌。",

  // —— UNO（U6/U7）——
  already_said: "你已经喊过 UNO 了。",
  not_catchable: "抓不了：对方不是 1 张、已经喊过，或者还在他自己的回合里（宽限期）。",
  uno_grace: "还太早：他刚交出回合，有 1 秒补喊时间。",

  // —— 技能 ——
  no_skill: "你还没有技能。",
  reveal_condition_unmet: "还没到亮出条件（手牌要有 10 张）。",
  not_revealed: "技能要先亮出来才能用。",
  already_revealed: "技能已经亮出来了。",
  not_active: "这条是被动，不用发动。",
  already_activated: "这一回合已经发动过主动技能了。",
  already_used: "这条技能是一次性的，已经用过了。",
  suppressed: "技能被封住了，现在用不了。",
  cost_unpayable: "付不起代价，发动不了（发动机会不消耗）。",
  no_target: "现在没有可选的目标。",
  bad_target: "这个目标不对。",
  declaration_required: "要先当众指定一张牌。",
  bad_declaration: "指定的这张牌不合规（限数字牌）。",
  skill_unavailable: "这条技能现在用不了。",
  unknown_effect: "没有这条技能效果。",
  not_implemented: "这条技能还没做完。",

  // —— 响应窗口 ——
  no_window: "这个窗口已经不在了。",
  not_your_window: "这个窗口不等你响应。",
  stale_window: "这个窗口已经结算过了。",
  unknown_window: "窗口对不上，刷新一下再看。",
  unsupported_window: "这条技能不能在这个窗口里用。",
  bad_choice: "这个选项不合法。",
  not_yet_expired: "还没到时间。",

  // —— 形状校验（引擎信任边界）——
  unknown_action: "这个操作服务端不认识。",
  invalid_seat: "座位号不对。",
  bad_card_ids: "牌的编号不对。",
  bad_color: "颜色不对。",
  bad_shuffle_choice: "洗牌选项不对。",
  bad_deck_config: "房间牌库配置不合法，无法翻出有色起始牌。",

  // —— 传输与网关 ——
  all_humans_left: "房间内所有真人玩家已离开，房间已关闭。",
  guest_auth_disabled: "当前服务器未开启游客登录，请先登录账号。",
  unexpected_reply: "服务端响应异常，请稍后重试。",
  unknown: "连接出现未知错误，请重试。",
};

export const humanReason = (reason: string): string => SAYINGS[reason] ?? `操作没成功（${reason}）`;

export const knownReasons = (): readonly string[] => Object.keys(SAYINGS);
