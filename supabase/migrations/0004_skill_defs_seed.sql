-- 由 scripts/gen-skill-defs.ts 生成，勿手改。内嵌的 JSON 与 packages/engine/src/skills/skill-defs.json 逐字节相同。
-- skill_defs 表建于 0001_init.sql；这里只灌数据，按 (ruleset_version, id) 幂等 upsert。
with doc as (select $skill_defs${
  "rulesetVersion": "4.1",
  "source": "docs/knowledge-base/04-skills-catalog.md",
  "generator": "scripts/gen-skill-defs.ts",
  "skills": [
    {
      "id": "star-grandeur",
      "name": "宏伟",
      "suit_rank": "★",
      "status": "✅/❓",
      "summary": "摸 1，扣置 1。他人打出相同（色+牌面）时：其摸 1，你亮出弃置扣置。之后**每个**你的回合开始掷 1 骰，直到为 2：翻开判定并替换为宝藏★。",
      "caveats": "惩罚回合开始是否仍掷（无主动技能但仍有回合开始？）；与「挑战/技能二选一」是否并行。",
      "notes": "类型：一次性 + 持续监控 + 升级检定",
      "upgrade_to": "star-treasure",
      "structured": false
    },
    {
      "id": "star-treasure",
      "name": "宝藏",
      "suit_rank": "★",
      "status": "✅",
      "summary": "翻开判定锁定一支——变色/功能/数字均为**常驻**；毒→替换为古神。变色：跳过并视为 +4 进叠链（你定色）。功能：可反复弃不同色功能→摸等量并指定一人摸等量。数字：可持续双出同色同数，0 当任意数字。",
      "caveats": null,
      "upgrade_to": "god-ricin",
      "structured": false
    },
    {
      "id": "star-disaster",
      "name": "灾难",
      "suit_rank": "★",
      "status": "✅",
      "summary": "摸 1，扣置 1。他人打出相同牌时亮出弃置扣置；其回合结束：该玩家掷 2、你掷 4，**双方各按自己骰子的总和**查狂欢表获得 buff（各算各的，不相加，2026-07-30 更正）；对方技能不变；**你的灾难技能移除**（若你的 4 骰总和 ≥5 则获得时神技能）。",
      "caveats": null,
      "upgrade_to": "god-fade",
      "structured": false
    },
    {
      "id": "star-carnival",
      "name": "狂欢",
      "suit_rank": "★",
      "category": "buff（非技能牌）",
      "status": "✅",
      "summary": "按 S9 **各自骰子的总和**（对方 2 骰 0–4，灾难方 4 骰 0–8）查表：0 五彩 / 1 恋战 / 2 所有摸牌+1 / 3 惩罚摸牌+1 / 4 被惩罚不摸+单体不能以你为目标 / ≥5 时神（仅灾难方可达）。**双方各按自己总和获得**（2026-07-30 更正）。",
      "caveats": null,
      "notes": "注：不占技能栏（时神除外，时神是技能替换）。",
      "upgrade_to": "god-fade",
      "effects": [
        {
          "key": "和2",
          "kind": "passive",
          "modifies": [
            "draw_count"
          ],
          "layer": [
            "L2"
          ]
        },
        {
          "key": "和3",
          "kind": "passive",
          "modifies": [
            "draw_count"
          ],
          "layer": [
            "L2"
          ]
        },
        {
          "key": "和4",
          "kind": "passive",
          "window": "on_punish_resolve",
          "modifies": [
            "draw_count"
          ],
          "layer": [
            "L4"
          ]
        }
      ],
      "structured": false
    },
    {
      "id": "heart-1",
      "name": "恩惠",
      "suit_rank": "♥1",
      "status": "✅",
      "summary": "被动：因惩罚或他人技能的摸牌数 -2（至少 1）；叠链时作用在贡献总和上",
      "caveats": null,
      "effects": [
        {
          "key": "passive",
          "kind": "passive",
          "window": "on_draw",
          "values": {
            "L2": -2,
            "L5": 1
          },
          "applies_to": [
            "punish",
            "skill_others"
          ],
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "modifies": [
            "draw_count"
          ],
          "duration": "while_revealed",
          "layer": [
            "L2",
            "L5"
          ]
        }
      ],
      "structured": true
    },
    {
      "id": "heart-2",
      "name": "迫近",
      "suit_rank": "♥2",
      "status": "❓",
      "summary": "依次明置数字 0→9（**不限颜色**）；每明置一张 9：翻牌堆顶直到翻出与数字串同色的牌（保留最后一张），这些牌任意发给任意玩家，最后弃置明置的 0–9（2026-08-23 改文，#16；原「接管」删除）",
      "caveats": "混色数字串算什么色（06-Q75）；「保留最后一张」（Q76）；翻牌与分发的边界（Q77）；明置的时机与次数（Q78）",
      "structured": false
    },
    {
      "id": "heart-3",
      "name": "精英",
      "suit_rank": "♥3",
      "status": "✅",
      "summary": "**主动**：出牌时可选择把一张数字牌当作大 1 点打出（仅 1 张手牌时失效）；最大 9；下家按牌面数字继续；占 V7 的每回合一条主动",
      "caveats": null,
      "notes": "Q&A 已补",
      "effects": [
        {
          "key": "1",
          "kind": "meta_rule",
          "behavior": "card_value_boost",
          "window": "play_phase",
          "values": {
            "card_value": 1,
            "max": 9
          },
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": true,
          "modifies": [
            "card_value"
          ],
          "duration": "while_revealed"
        }
      ],
      "structured": true
    },
    {
      "id": "heart-4",
      "name": "并列",
      "suit_rank": "♥4",
      "status": "✅",
      "summary": "主动规则：2 同色同数 / 4 同数 / 6 同色；与神化按「轮」互动已定",
      "caveats": "与劫营响应「任意一张」的牌顶",
      "effects": [
        {
          "key": "1",
          "kind": "meta_rule",
          "behavior": "multi_play",
          "window": "play_phase",
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "modifies": [
            "play_count"
          ],
          "duration": "while_revealed"
        }
      ],
      "structured": true
    },
    {
      "id": "heart-5",
      "name": "神授",
      "suit_rank": "♥5",
      "status": "✅",
      "summary": "仅列情形必摸；否则无牌可出可不摸结束；优先于恋战；己方回合且手牌**≥10** 才可亮出",
      "caveats": null,
      "reveal_window": "own_turn",
      "reveal_when": {
        "hand_at_least": 10
      },
      "effects": [
        {
          "key": "passive",
          "kind": "passive",
          "behavior": "waive_draw_obligation",
          "window": "play_phase",
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "modifies": [
            "draw_obligation"
          ],
          "duration": "while_revealed"
        }
      ],
      "structured": true
    },
    {
      "id": "heart-6",
      "name": "近卫",
      "suit_rank": "♥6",
      "status": "✅",
      "summary": "受 ≥4 惩罚时，每张 +2/+4 可交 1 张手牌给**链首**",
      "caveats": null,
      "notes": "门槛按链上贡献总和（P11 的那个数）；交给链首（P12）；链首是自己时不触发",
      "effects": [
        {
          "key": "passive",
          "kind": "passive",
          "window": "on_punish_resolve",
          "values": {
            "L6": 4,
            "give": 1
          },
          "applies_to": [
            "punish"
          ],
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "modifies": [
            "draw_procedure"
          ],
          "procedure": "hand_over",
          "duration": "while_revealed",
          "layer": [
            "L6"
          ]
        }
      ],
      "structured": true
    },
    {
      "id": "heart-7",
      "name": "极运",
      "suit_rank": "♥7",
      "status": "⚠️",
      "summary": "拼点默认 +4；亮出牌可口述；掷骰可口述；他人≤3 摸N弃N 你可同时；**可任意时刻亮出**",
      "caveats": null,
      "reveal_window": "any_time",
      "structured": false
    },
    {
      "id": "heart-8",
      "name": "异议",
      "suit_rank": "♥8",
      "status": "✅",
      "summary": "① 上家 +2/+4 时反转并跳过（整局一次，链**反弹给上家**）；② 打出转获异，受罚**可选**弃异每枚少摸 1；不可强制使用",
      "caveats": null,
      "force_activate_ok": false,
      "effects": [
        {
          "key": "1",
          "kind": "response",
          "behavior": "dissent_bounce",
          "window": "on_punish_resolve",
          "targeting": "self",
          "once": "once",
          "stacks_with_turn_limit": false,
          "modifies": [
            "turn_flow"
          ],
          "duration": "instant"
        },
        {
          "key": "2a",
          "kind": "on_play",
          "behavior": "dissent_gain",
          "window": "after_play",
          "cost": "异",
          "values": {
            "marks": 1
          },
          "mark": "异",
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "duration": "while_revealed"
        },
        {
          "key": "2b",
          "kind": "passive",
          "behavior": "dissent_spend",
          "window": "on_punish_resolve",
          "cost": "异",
          "values": {
            "L2": -1,
            "marks": 1
          },
          "mark": "异",
          "applies_to": [
            "punish"
          ],
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "modifies": [
            "draw_count"
          ],
          "duration": "while_revealed",
          "layer": [
            "L2"
          ]
        }
      ],
      "structured": true
    },
    {
      "id": "heart-9",
      "name": "专精",
      "suit_rank": "♥9",
      "status": "✅/❓",
      "summary": "亮出时翻摸牌堆底牌定色（底牌为无色牌则自选任意色，2026-12-02 06-Q72 方案 A）；该色 +2 **打得出但你不摸**（2026-08-02，原 06-Q67；混色链的边界见 Q68）；当前色为你的色可打任意数字；变色只能选你的色；免疫五彩",
      "caveats": "与古神「变色皆毒」",
      "effects": [
        {
          "key": "on_reveal",
          "kind": "on_reveal",
          "behavior": "specialty_color",
          "targeting": "self",
          "once": "once",
          "stacks_with_turn_limit": false,
          "modifies": [
            "color_rule"
          ],
          "duration": "while_revealed"
        },
        {
          "key": "1",
          "kind": "passive",
          "window": "on_punish_resolve",
          "applies_to": [
            "punish"
          ],
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "modifies": [
            "punish_amount"
          ],
          "duration": "while_revealed"
        },
        {
          "key": "2",
          "kind": "meta_rule",
          "window": "play_phase",
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "modifies": [
            "play_legality"
          ],
          "duration": "while_revealed"
        },
        {
          "key": "3",
          "kind": "meta_rule",
          "window": "play_phase",
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "modifies": [
            "color_rule"
          ],
          "duration": "while_revealed"
        },
        {
          "key": "4",
          "kind": "passive",
          "window": "any",
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "immune": [
            "五彩"
          ],
          "duration": "while_revealed"
        }
      ],
      "structured": true
    },
    {
      "id": "heart-10",
      "name": "伤逝",
      "suit_rank": "♥10",
      "status": "✅",
      "summary": "受罚时按链上牌面掷骰摸牌（**+2 掷 1 颗、+4 掷 2 颗**，点数求和）；忽略贡献总和与吟游等改摸数",
      "caveats": null,
      "effects": [
        {
          "key": "passive",
          "kind": "replacement",
          "behavior": "damnation_roll",
          "window": "on_punish_resolve",
          "values": {
            "dice": 1,
            "dice_plus4": 2
          },
          "applies_to": [
            "punish"
          ],
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "modifies": [
            "draw_count",
            "dice"
          ],
          "duration": "while_revealed",
          "layer": [
            "L1"
          ]
        }
      ],
      "structured": true
    },
    {
      "id": "heart-j",
      "name": "回溯",
      "suit_rank": "♥J",
      "status": "❓",
      "summary": "他人变色牌结算完掷 2 骰：0 回收 / 2 你获得 / 4 交任意人 / 1或3 无事",
      "caveats": "Q&A 已有限制；与毒/洗牌",
      "structured": false
    },
    {
      "id": "heart-q",
      "name": "偏折",
      "suit_rank": "♥Q",
      "status": "⚠️",
      "summary": "即使未亮出也不用喊 UNO（质疑时可亮出）；亮出后不能被问手牌数等",
      "caveats": "与 V1 例外；「抽取你手牌」类技能列表",
      "reveal_window": "when_challenged_uno",
      "structured": false
    },
    {
      "id": "heart-k",
      "name": "阳谋",
      "suit_rank": "♥K",
      "status": "❓",
      "summary": "在任意玩家前横向扣置 +2/停/转，你摸 1；其回合开始翻开，可弃相同牌面否则结算",
      "caveats": "「任意玩家」是否非己方回合放置=响应",
      "structured": false
    },
    {
      "id": "diamond-1",
      "name": "强袭",
      "suit_rank": "♦1",
      "status": "✅/❓",
      "summary": "打出 +2/+4 后可掷骰改该张倍率；**任意玩家**（不限回合）掷骰后可重掷同数量一次并采用你的结果，只替掉掷骰这一步、回合照常流转；①②均不占主动额度",
      "caveats": "与邪神联动",
      "effects": [
        {
          "key": "1",
          "kind": "on_play",
          "behavior": "assault_dice",
          "window": "on_stack_contribute",
          "values": {
            "dice": 1
          },
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "modifies": [
            "punish_amount",
            "dice"
          ],
          "duration": "instant"
        },
        {
          "key": "2",
          "kind": "response",
          "behavior": "dice_takeover",
          "window": "on_dice_roll",
          "targeting": "global",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "modifies": [
            "dice"
          ],
          "duration": "instant"
        }
      ],
      "structured": true
    },
    {
      "id": "diamond-2",
      "name": "血棘",
      "suit_rank": "♦2",
      "status": "✅",
      "summary": "你**发起**的惩罚使目标封印技能（**含被动**，至你另封新目标或其链首发起惩罚，01-P14）；回合开始可掷骰令被血棘者摸等量；优先；未亮出也被封则不能亮出；合纵连横双封",
      "caveats": null,
      "notes": "链首已定",
      "effects": [
        {
          "key": "passive",
          "kind": "status_grant",
          "behavior": "seal_on_punish",
          "window": "on_punish_resolve",
          "targeting": "single",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "priority": true,
          "duration": "until_event"
        },
        {
          "key": "1",
          "kind": "active",
          "behavior": "bloodthorn_drain",
          "window": "turn_start",
          "values": {
            "dice": 1
          },
          "targeting": "all_others",
          "once": "unlimited",
          "stacks_with_turn_limit": true,
          "modifies": [
            "dice"
          ],
          "duration": "instant"
        }
      ],
      "structured": true
    },
    {
      "id": "diamond-3",
      "name": "影歌",
      "suit_rank": "♦3",
      "status": "✅",
      "summary": "① 一次性阶段1攒魂（**上限 6**）；② 花2魂跳过（可惩罚回合），占主动条",
      "caveats": null,
      "effects": [
        {
          "key": "1",
          "kind": "active",
          "behavior": "soul_harvest",
          "window": "turn_start",
          "values": {
            "draws": 3,
            "draws_partial": 1
          },
          "mark": "魂",
          "mark_cap": {
            "魂": 6
          },
          "targeting": "all_others",
          "once": "once",
          "stacks_with_turn_limit": true,
          "duration": "instant"
        },
        {
          "key": "2",
          "kind": "active",
          "behavior": "soul_skip",
          "window": "turn_start",
          "cost": "2 魂",
          "values": {
            "marks": 2
          },
          "mark": "魂",
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": true,
          "suppression_exempt": [
            "punish_turn"
          ],
          "modifies": [
            "turn_flow"
          ],
          "duration": "instant"
        }
      ],
      "structured": true
    },
    {
      "id": "diamond-4",
      "name": "攻心",
      "suit_rank": "♦4",
      "status": "❓",
      "summary": "每名玩家限一次展示比牌摸 1/2/3；累计摸满人数获神化",
      "caveats": "「首次累计」计数跨谁",
      "structured": false
    },
    {
      "id": "diamond-5",
      "name": "毒池",
      "suit_rank": "♦5",
      "status": "❓",
      "summary": "他人打毒额外摸你已明置毒数；你打毒不摸且他人各摸 3；实体毒明置",
      "caveats": "与古神、同命序",
      "structured": false
    },
    {
      "id": "diamond-6",
      "name": "夜魇",
      "suit_rank": "♦6",
      "status": "❓",
      "summary": "① 一次性明置数字（非最后一张）；② 每回合开始翻牌与明置判定；不可强制使用",
      "caveats": "判定 ⑶ 摸牌上下限",
      "force_activate_ok": false,
      "structured": false
    },
    {
      "id": "diamond-7",
      "name": "天堂",
      "suit_rank": "♦7",
      "status": "❓",
      "summary": "无恋战时与人拼点：胜则对方摸牌+1并恋战直到打出 +4；负则你恋战直到打出 +2/+4",
      "caveats": "状态互斥时拼点结果",
      "structured": false
    },
    {
      "id": "diamond-8",
      "name": "日月",
      "suit_rank": "♦8",
      "status": "❓",
      "summary": "限制人数次：交手牌给他人，其分成两叠你取一叠",
      "caveats": "空手/1 张边界",
      "structured": false
    },
    {
      "id": "diamond-9",
      "name": "寄生",
      "suit_rank": "♦9",
      "status": "⚠️",
      "summary": "人数次：他人喊 UNO 时令其五彩或心盲+摸牌+1；你回合开始掷 2 骰和 0/1 则清除；**可任意时刻亮出**",
      "caveats": "与状态互斥",
      "reveal_window": "any_time",
      "effects": [
        {
          "key": "1",
          "kind": "status_grant",
          "targeting": "single",
          "once": "per_player_count",
          "modifies": [
            "draw_count"
          ],
          "layer": [
            "L2"
          ]
        }
      ],
      "structured": false
    },
    {
      "id": "diamond-10",
      "name": "劫营",
      "suit_rank": "♦10",
      "status": "✅",
      "summary": "同色同数同时打出；对方摸 1；你下家继续；可打断**任何人打出的任何一张牌**（并列按**整组**算一次、神化仍是每一张，2026-08-02）；剩余神化轮作废",
      "caveats": null,
      "notes": "已定",
      "effects": [
        {
          "key": "1",
          "kind": "response",
          "behavior": "raid_interrupt",
          "window": "interrupt",
          "values": {
            "draws": 1
          },
          "targeting": "single",
          "once": "unlimited",
          "stacks_with_turn_limit": true,
          "modifies": [
            "turn_flow"
          ],
          "duration": "instant"
        }
      ],
      "structured": true
    },
    {
      "id": "diamond-j",
      "name": "远星",
      "suit_rank": "♦J",
      "status": "✅",
      "summary": "上家 +2 时弃同色停/转、上家 +4 时弃 +2，各摸 2 视为叠链 +2/+4；**视为的 +4 用所弃 +2 的颜色**（非任选定色）",
      "caveats": null,
      "notes": "已定",
      "effects": [
        {
          "key": "1",
          "kind": "response",
          "behavior": "farstar_stack",
          "window": "interrupt",
          "cost": "弃 1 张 + 摸 2",
          "values": {
            "discard": 1,
            "draws": 2
          },
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "modifies": [
            "play_legality",
            "color_rule"
          ],
          "duration": "instant"
        }
      ],
      "structured": true
    },
    {
      "id": "diamond-q",
      "name": "不意",
      "suit_rank": "♦Q",
      "status": "❓",
      "summary": "一次性与所有人拼点，弃置所有手牌再重发；负方掷骰摸牌；额外摸≥人数则你再获一次使用",
      "caveats": "「再获一次」存哪里",
      "structured": false
    },
    {
      "id": "diamond-k",
      "name": "觐见",
      "suit_rank": "♦K",
      "status": "❓",
      "summary": "明示一张不合法牌，选无明示者令其明示一半（下取整最多 4）",
      "caveats": "与偏折「不能明示」冲突时",
      "structured": false
    },
    {
      "id": "spade-1",
      "name": "恒心",
      "suit_rank": "♠1",
      "status": "✅",
      "summary": "主动：弃 1 摸 1",
      "caveats": null,
      "effects": [
        {
          "key": "1",
          "kind": "active",
          "behavior": "steadfast_cycle",
          "window": "turn_start",
          "cost": "弃 1 张手牌",
          "values": {
            "discard": 1,
            "draws": 1
          },
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": true,
          "duration": "instant"
        }
      ],
      "structured": true
    },
    {
      "id": "spade-2",
      "name": "先哲",
      "suit_rank": "♠2",
      "status": "✅/❓",
      "summary": "① 摸 2 弃 2 并强制他人亮出+可用则强制发动；② 洗牌时指定一人不参与",
      "caveats": "强制规则已定；① 是否 on_reveal",
      "structured": false
    },
    {
      "id": "spade-3",
      "name": "福赐",
      "suit_rank": "♠3",
      "status": "❓",
      "summary": "每名玩家限一次：摸 3 交 2，其定色数；一次性：对所有人都发动过且手牌>人数则每人交 1 但本回合不能出牌",
      "caveats": "「不能出牌」与阶段",
      "structured": false
    },
    {
      "id": "spade-4",
      "name": "契约",
      "suit_rank": "♠4",
      "status": "⚠️",
      "summary": "被停时可摸 3 弃 3；可在被跳过时亮出",
      "caveats": null,
      "notes": "例外亮出已收白名单",
      "reveal_window": "when_skipped",
      "structured": false
    },
    {
      "id": "spade-5",
      "name": "合纵",
      "suit_rank": "♠5",
      "status": "✅",
      "summary": "亮出时连横须立刻响应；相应则换牌+之后回合开始可换+结盟双方同胜（受血棘双封压制）；无响应则**每张**功能牌后摸2弃2",
      "caveats": null,
      "pairs_with": "spade-6",
      "effects": [
        {
          "key": "1a",
          "kind": "on_reveal",
          "behavior": "alliance_pair",
          "window": "any",
          "targeting": "single",
          "once": "once",
          "stacks_with_turn_limit": false,
          "duration": "while_revealed"
        },
        {
          "key": "1b",
          "kind": "active",
          "behavior": "alliance_swap",
          "window": "turn_start",
          "targeting": "single",
          "once": "unlimited",
          "stacks_with_turn_limit": true,
          "duration": "instant"
        },
        {
          "key": "1c",
          "kind": "meta_rule",
          "behavior": "alliance_co_win",
          "window": "any",
          "targeting": "single",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "modifies": [
            "victory_rule"
          ],
          "duration": "while_revealed"
        },
        {
          "key": "2",
          "kind": "passive",
          "behavior": "alliance_draw_offer",
          "window": "after_play",
          "values": {
            "draws": 2
          },
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "duration": "while_revealed"
        }
      ],
      "structured": true
    },
    {
      "id": "spade-6",
      "name": "连横",
      "suit_rank": "♠6",
      "status": "✅",
      "summary": "对称（相应则结盟双方同胜）；无响应则每张功能后摸1弃1，若上回合也打出功能则该次摸3弃3",
      "caveats": null,
      "notes": "②的连击档见 01-S14b（上一个自己的回合也打出过功能牌）",
      "pairs_with": "spade-5",
      "effects": [
        {
          "key": "1a",
          "kind": "on_reveal",
          "behavior": "alliance_pair",
          "window": "any",
          "targeting": "single",
          "once": "once",
          "stacks_with_turn_limit": false,
          "duration": "while_revealed"
        },
        {
          "key": "1b",
          "kind": "active",
          "behavior": "alliance_swap",
          "window": "turn_start",
          "targeting": "single",
          "once": "unlimited",
          "stacks_with_turn_limit": true,
          "duration": "instant"
        },
        {
          "key": "1c",
          "kind": "meta_rule",
          "behavior": "alliance_co_win",
          "window": "any",
          "targeting": "single",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "modifies": [
            "victory_rule"
          ],
          "duration": "while_revealed"
        },
        {
          "key": "2",
          "kind": "passive",
          "behavior": "alliance_draw_offer",
          "window": "after_play",
          "values": {
            "draws": 1,
            "draws_combo": 3
          },
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "duration": "while_revealed"
        }
      ],
      "structured": true
    },
    {
      "id": "spade-7",
      "name": "窃贼",
      "suit_rank": "♠7",
      "status": "❓",
      "summary": "拼点：胜则取对方半数手牌（上取整最多 5）再还同数；负摸 1",
      "caveats": null,
      "structured": false
    },
    {
      "id": "spade-8",
      "name": "八门",
      "suit_rank": "♠8",
      "status": "✅",
      "summary": "一次性摸 8 弃 8（不受其他技能），**发动后**该回合结束时永久获五彩且所有摸牌+1（座位级属性，封印不停、不随技能消失，2026-12-02 06-Q73）；只亮出不发动什么都不给",
      "caveats": null,
      "effects": [
        {
          "key": "1",
          "kind": "active",
          "behavior": "eight_gates_draw",
          "window": "turn_start",
          "values": {
            "L1": 8
          },
          "targeting": "self",
          "once": "once",
          "stacks_with_turn_limit": true,
          "modifies": [
            "draw_count"
          ],
          "duration": "instant",
          "layer": [
            "L1"
          ]
        },
        {
          "key": "2a",
          "kind": "status_grant",
          "behavior": "turn_end_status_grant",
          "window": "turn_end",
          "targeting": "self",
          "once": "once",
          "stacks_with_turn_limit": false,
          "after_used": "1",
          "grants": [
            "五彩"
          ],
          "duration": "permanent"
        },
        {
          "key": "2b",
          "kind": "passive",
          "window": "turn_end",
          "values": {
            "L2": 1
          },
          "targeting": "self",
          "once": "once",
          "stacks_with_turn_limit": false,
          "after_used": "1",
          "modifies": [
            "draw_count"
          ],
          "duration": "permanent",
          "layer": [
            "L2"
          ]
        }
      ],
      "structured": true
    },
    {
      "id": "spade-9",
      "name": "黑白",
      "suit_rank": "♠9",
      "status": "❓",
      "summary": "① 摸 3 扣 3；② 用扣置换判定/拼点；③ 与所有人拼点，负方亮手牌并掷骰解除",
      "caveats": null,
      "structured": false
    },
    {
      "id": "spade-10",
      "name": "毒师",
      "suit_rank": "♠10",
      "status": "❓",
      "summary": "打毒选两人同命；打毒不摸；可摸 2 弃当前色功能视为毒；最多两名同命",
      "caveats": "与毒池/古神",
      "structured": false
    },
    {
      "id": "spade-j",
      "name": "忍戒",
      "suit_rank": "♠J",
      "status": "✅",
      "summary": "受罚时多摸一倍再弃多摸数（最多多摸 6）；结算层级属 L6 后置程序（02 §7）",
      "caveats": null,
      "notes": "✅ 与伤逝无冲突：S2 一人一技能，二者不可能同在一名受罚者身上",
      "effects": [
        {
          "key": "passive",
          "kind": "passive",
          "window": "on_punish_resolve",
          "values": {
            "L6": 6
          },
          "applies_to": [
            "punish"
          ],
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "modifies": [
            "draw_procedure"
          ],
          "procedure": "draw_then_discard",
          "duration": "while_revealed",
          "layer": [
            "L6"
          ]
        }
      ],
      "structured": true
    },
    {
      "id": "spade-q",
      "name": "心火",
      "suit_rank": "♠Q",
      "status": "❓",
      "summary": "回合开始三选一：明示全部 / 弃明示最多人数张并摸等量 / 强制亮出并强制使用某人技能后移除心火",
      "caveats": "强制规则已定",
      "structured": false
    },
    {
      "id": "spade-k",
      "name": "染手",
      "suit_rank": "♠K",
      "status": "❓",
      "summary": "无牌摸时多摸 2 弃 2；受罚可从弃牌堆选但惩罚+1；一次性打乱弃牌堆正面放旁边优先抽",
      "caveats": "Q&A 牌河洗牌",
      "structured": false
    },
    {
      "id": "club-1",
      "name": "统御",
      "suit_rank": "♣1",
      "status": "❓",
      "summary": "打出变色牌扣置；可弃一张扣置视为当前色转或停",
      "caveats": "窗口=阶段1还是 after_play",
      "structured": false
    },
    {
      "id": "club-2",
      "name": "明暗",
      "suit_rank": "♣2",
      "status": "❓",
      "summary": "① 摸手牌倍数量并扣置人数张（至少留 1）；② 回合开始可用扣置换手牌（仅 1 张手牌不能）",
      "caveats": null,
      "structured": false
    },
    {
      "id": "club-3",
      "name": "司夜",
      "suit_rank": "♣3",
      "status": "✅",
      "summary": "打出变色后**掷骰一次获点数个盗（0/1/2）**；阶段1花盗换牌；3/5盗放宽末牌为功能/变色，仍须合法打出；**②③被动触发不占主动**（06-Q57）",
      "caveats": null,
      "effects": [
        {
          "key": "1",
          "kind": "on_play",
          "behavior": "steal_dice",
          "window": "after_play",
          "values": {
            "dice": 1
          },
          "mark": "盗",
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "modifies": [
            "dice"
          ],
          "duration": "instant"
        },
        {
          "key": "2",
          "kind": "meta_rule",
          "behavior": "steal_swap",
          "window": "turn_start",
          "cost": "盗",
          "values": {
            "marks": 1
          },
          "mark": "盗",
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "duration": "instant"
        },
        {
          "key": "3",
          "kind": "meta_rule",
          "behavior": "final_card_relax",
          "window": "play_phase",
          "cost": "3 或 5 盗",
          "values": {
            "marks": 3,
            "marks_wild": 5
          },
          "mark": "盗",
          "targeting": "self",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "modifies": [
            "play_legality"
          ],
          "duration": "instant"
        }
      ],
      "structured": true
    },
    {
      "id": "club-4",
      "name": "辉耀",
      "suit_rank": "♣4",
      "status": "❓",
      "summary": "限制人数次：亮出人数张顶牌，他人按序各取 1；已亮出则洗牌时你可不参与",
      "caveats": null,
      "structured": false
    },
    {
      "id": "club-5",
      "name": "吟游",
      "suit_rank": "♣5",
      "status": "✅",
      "summary": "回合开始自由态（未被血棘封印、未处于惩罚回合）可选/切换歌声；占主动条；亮出时无歌声",
      "caveats": null,
      "effects": [
        {
          "key": "1",
          "kind": "active",
          "behavior": "bard_sing",
          "window": "turn_start",
          "targeting": "global",
          "once": "unlimited",
          "stacks_with_turn_limit": true,
          "duration": "instant"
        },
        {
          "key": "活泼板",
          "kind": "passive",
          "window": "on_draw",
          "values": {
            "L2": 1
          },
          "targeting": "global",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "option_of": "1",
          "modifies": [
            "draw_count"
          ],
          "duration": "while_revealed",
          "layer": [
            "L2"
          ]
        },
        {
          "key": "战争序",
          "kind": "passive",
          "window": "on_draw",
          "values": {
            "L3": 2
          },
          "applies_to": [
            "punish"
          ],
          "targeting": "global",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "option_of": "1",
          "modifies": [
            "draw_count"
          ],
          "duration": "while_revealed",
          "layer": [
            "L3"
          ]
        },
        {
          "key": "樱时雨",
          "kind": "passive",
          "window": "on_draw",
          "values": {
            "L4": 1
          },
          "applies_to": [
            "punish"
          ],
          "targeting": "global",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "option_of": "1",
          "modifies": [
            "draw_count"
          ],
          "duration": "while_revealed",
          "layer": [
            "L4"
          ]
        },
        {
          "key": "行进曲",
          "kind": "passive",
          "behavior": "global_color_lock",
          "window": "play_phase",
          "targeting": "global",
          "once": "unlimited",
          "stacks_with_turn_limit": false,
          "option_of": "1",
          "modifies": [
            "color_rule"
          ],
          "duration": "while_revealed"
        }
      ],
      "structured": true
    },
    {
      "id": "club-6",
      "name": "伪神",
      "suit_rank": "♣6",
      "status": "✅/❓",
      "summary": "摸 1 明置；明置中出现重复色则全部弃置；**每有 1 张明置，你的摸牌数 +1**；明置满 5 张永久获 1 枚神化并弃置（2026-08-23 改文，#16；原「弃置时按张数奖励」删除）；算神（黄昏/互挑）；陨满不算神但效果保留",
      "caveats": "摸牌数 +1 的范围与发动那一张（06-Q79）；第 5 张撞色的先后与无色牌（Q80）；「永久」神化（Q81）",
      "structured": false
    },
    {
      "id": "club-7",
      "name": "通牌",
      "suit_rank": "♣7",
      "status": "❓",
      "summary": "所有人扣置 1，你选择交给各自上家或下家",
      "caveats": "时机与次数、含不含自己、方向逐人还是统一、交出去进哪（06-Q87）",
      "structured": false
    },
    {
      "id": "club-8",
      "name": "万变",
      "suit_rank": "♣8",
      "status": "✅",
      "summary": "掷2骰获形=占主动；达10强制换技能并归零；排除宏伟/灾难/宝藏/狂欢/预兆/飞升及四神；♣8",
      "caveats": null,
      "structured": false
    },
    {
      "id": "club-9",
      "name": "预兆",
      "suit_rank": "♣9",
      "status": "❓",
      "summary": "开局亮出掷 2 定预兆；之后匹配两次：开预兆 / 化身邪神",
      "caveats": "与开局发技能顺序；「第一次/第二次」、强袭接管、预兆持续时间（06-Q88）",
      "upgrade_to": "god-omorph",
      "structured": false
    },
    {
      "id": "club-10",
      "name": "终结",
      "suit_rank": "♣10",
      "status": "❓",
      "summary": "获领域；仅 1 张手牌时失去领域，下次摸牌获扣置牌+明示+神化；无明示手牌则失去该神化",
      "caveats": "领域与摸牌定义",
      "structured": false
    },
    {
      "id": "club-j",
      "name": "无念",
      "suit_rank": "♣J",
      "status": "❓",
      "summary": "回合开始掷 2 记总和（0 清空）；一次性摸**两倍**总和，每 5 张一神化（2026-08-23 改文，#16：原为摸总和）",
      "caveats": "两倍与摸牌层级、「每摸五张」数哪个数（06-Q84）；「掷出了 0」（Q85）",
      "structured": false
    },
    {
      "id": "club-q",
      "name": "降临",
      "suit_rank": "♣Q",
      "status": "❓",
      "summary": "摸 2 展示，同色则视为洗牌且人人神化；每成功一次，**之后发动时展示的牌多摸 1 张**（2026-08-23 改文，#16：不是成功当场补摸）",
      "caveats": "张数累加与判同色（06-Q82）；「视为打出洗牌」的形状（Q83）",
      "structured": false
    },
    {
      "id": "club-k",
      "name": "飞升",
      "suit_rank": "♣K",
      "status": "✅",
      "summary": "每回合开始获神化；出完续玩→主神；神官优先级+下家方向最近；神官胜主神同胜",
      "caveats": null,
      "upgrade_to": "god-tindra",
      "structured": false
    },
    {
      "id": "god-ricin",
      "name": "※古神 Ricin",
      "suit_rank": "神",
      "status": "✅",
      "summary": "1. 所有玩家的变色牌皆视为「毒」。2. 你打出「毒」时改为其他所有玩家分别打出此「毒」。3. 若有毒池♦5：你每次打出毒时将此毒明置在其明置区；毒池胜利时你同时胜利。",
      "caveats": "专精♥9 / 毒池♦5 / 毒师♠10 的疑点栏均挂着与古神的互动。",
      "structured": false
    },
    {
      "id": "god-omorph",
      "name": "✣邪神 Omorph",
      "suit_rank": "神",
      "status": "✅/❓",
      "summary": "1. 回合开始可掷骰一次，获点数枚「颠」（可当作异/盗/魂/形；**当作魂最多 3 次**，2026-08-23 改文 #16）。2. 获得任意标记时额外 +1（陨除外）。3. 若有强袭♦1：可控制其是否帮你改掷骰；强袭改为可重掷两次并任选结果；强袭胜利时你同时胜利。",
      "caveats": "「魂（最多3次）」管哪几种、「次」怎么数、颠当魂的前提（06-Q86）；本币与颠谁先扣（06-Q48）。",
      "structured": false
    },
    {
      "id": "god-fade",
      "name": "❂时神 Fade",
      "suit_rank": "神",
      "status": "✅",
      "summary": "成神时按掷骰点数解锁能力（阈值累进，掷高点同时满足低档；2026-07-30 补齐，原 06-Q42）：**≥5** 永久樱时雨（**惩罚**摸牌数恒定为 1，02 §7 L4，`scope: self`；规则摸牌与技能摸牌不受影响，基数 0 的惩罚也抬回 1，见 06-Q63）+ 不需要喊「UNO」；**≥6** 其他玩家摸 N 弃 N（N ≤ 5）时你可以同时摸 N 弃 N；**≥7** 免疫「五彩」「心盲」「恋战」；**=8** 其他非神玩家亮出手牌。失去神技能时获得灾难★（01-S6）。",
      "caveats": null,
      "notes": "注：≥5 那支樱时雨是**永久且只作用于时神本人**，不占场上那个全局歌声槽，与吟游♣5 的歌声并存（06-Q66）。",
      "structured": false
    },
    {
      "id": "god-tindra",
      "name": "⌘主神 Tindra",
      "suit_rank": "神",
      "status": "✅",
      "summary": "1. 所有玩家最多 3 枚神化（**仅主神在场时**，见 01-G4）。2. 你回合开始：神官将一张牌放牌堆顶；你观看玩家人数张顶牌，排序并交一张给神官。3. 可将观看的全部交给神官；每如此做两次，神官获一枚神化。4. 神官指定：降临 > 无念 > 终结 > 手牌最多，取**行动顺序下家方向最近**者；神官达成胜利条件时主神同时胜利。",
      "caveats": null,
      "notes": "注：Q&A 写「θ主神」，表内为「⌘主神」——文档统一用 ⌘主神（06-Q19）。",
      "structured": false
    }
  ]
}
$skill_defs$::jsonb as d)
insert into public.skill_defs (ruleset_version, id, def)
select d->>'rulesetVersion', s->>'id', s
from doc, jsonb_array_elements(d->'skills') as s
on conflict (ruleset_version, id) do update set def = excluded.def;
