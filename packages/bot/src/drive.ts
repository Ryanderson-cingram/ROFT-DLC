import type { Action, ClientSnapshot, GameState } from "../../engine/src/index.ts";
import { projectView } from "../../engine/src/index.ts";
import { fallback, nextBotSeat, reflex, thinkBudgetMs } from "./policy.ts";
import { buildOptions, isUno, type BotOption } from "./table.ts";

/**
 * AI 玩家的驱动循环。**一次调用把当下欠着的 AI 动作跑完**，然后返回。
 *
 * 纯 TS、依赖全部注入：Edge 函数（`bot-turn`）只负责把库、模型、时钟接进来，
 * 所以并发、认领、拒收这些分支都能在 vitest 里拿真引擎 + 内存库跑。
 *
 * 触发方有好几处（`room-action` 的尾巴、每个真人客户端的看门狗），它们撞上同一步是常态。
 * 收口靠三件事：
 * 1. **按步认领**（`claim`）：同一个 version 只有一条调用去问模型，别的直接收手；
 * 2. **幂等键**（`botKey`）：同一步提交两次，第二次原样收口，状态不会写两次；
 * 3. **撞上幂等就收手**：说明别人已经推进了这一步，接着跑只会让两条链步调一致地重复问模型。
 */

/**
 * 一次调用最多替 AI 走几步（callUno / catchUno 不算——补喊卡在链尾会掉进 `game-channel.ts::BOT_WATCHDOG_MS` 那一枪看门狗，
 * 远过 1 秒宽限）。上限的意义只是「别把 isolate 跑穿」，牌局本身有终局判定；
 * 与单步上限的乘积见 `policy.ts::STEP_CAP_MS`。
 */
export const MAX_CHAIN = 12;

/**
 * bot 的幂等键：同一房间、同一版本、同一座位只落一次账。
 * 服务端保留 `bot:` 前缀（客户端自带的键不许用它），免得在座玩家预占 AI 下一步的键。
 */
export const BOT_KEY_PREFIX = "bot:";
export const botKey = (roomId: string, version: number, seat: number) => `${BOT_KEY_PREFIX}${roomId}:${version}:${seat}`;

export interface CommitOutcome {
  ok: boolean;
  status: number;
  idempotent?: boolean;
  /** 400 时引擎的拒因。 */
  reason?: string;
}

export interface BotTurnDeps {
  /** 当前权威状态；没有房间就给 null。 */
  loadState: () => Promise<GameState | null>;
  isBot: (seat: number) => boolean;
  /** 只进日志；牌桌文本里的名字由 `askModel` 自己带（`askDeepSeek` 的 `nameOf`）。 */
  nameOf: (seat: number) => string;
  /**
   * 认领「为这个 version 问模型」。返回本房间累计的模型调用次数；
   * **null = 别的调用正在想这一步**（认领过期由实现方定，比如 60 秒）。
   */
  claim: (version: number) => Promise<number | null>;
  /** 以 `seat` 的身份、期望版本 `version` 提交。幂等键由实现方用 `botKey` 生成。 */
  commit: (req: { seat: number; version: number; action: Action }) => Promise<CommitOutcome>;
  /** 问模型；答不上来给 null（`askDeepSeek(...).action`）。 */
  askModel: (view: ClientSnapshot, options: BotOption[], budgetMs: number) => Promise<Action | null>;
  nowMs: () => number;
  /** 本房间模型调用的上限，超过之后只走兜底——牌照打，只是打得笨。 */
  maxCallsPerRoom: number;
}

export async function runBotTurn(deps: BotTurnDeps): Promise<{ acted: number }> {
  // 本次调用里被引擎拒过的动作。带上 version：状态一变，同一条动作可能又合法了
  const refused = new Set<string>();
  // 本次调用认领过的那一步，以及认领时拿到的房间累计调用次数
  let claimedVersion = -1;
  let calls = 0;
  let acted = 0;

  // ponytail: 总轮数另封一道 MAX_CHAIN×3——UNO 那两条不占 MAX_CHAIN，成功必改状态、被拒进 refused，
  // 本来就走不成死循环；这道只防「提交说成功、状态却没动」的实现 bug 把 isolate 空转到超时
  for (let chain = 0, round = 0; round < MAX_CHAIN * 3; round++) {
    const state = await deps.loadState();
    if (!state || state.phase === "finished") break;
    const nowMs = deps.nowMs();
    const now = new Date(nowMs).toISOString();
    const key = (a: Action) => `${state.version}:${JSON.stringify(a)}`;
    const skip = (a: Action) => refused.has(key(a));

    const bots = state.seats
      .map((_s, seat) => seat)
      .filter(deps.isBot)
      .map((seat) => ({ seat, view: projectView(state, seat) }));
    const turn = nextBotSeat(bots, now, skip);
    if (!turn) break;
    const { seat, view } = turn;

    let action = reflex(view, now, skip);
    // 链走满之后只剩补喊 / 抓漏喊：不然刚打到 1 张的 AI 要等下一枪看门狗，早过了 1 秒宽限
    if (chain >= MAX_CHAIN && !(action && isUno(action))) break;
    if (!action) {
      const options = buildOptions(view).filter((o) => !skip(o.action));
      // 欠着动作却一条都给不出 = 引擎那边卡住了，这里无能为力
      if (!options.length) break;
      // 同一步被拒后重选时不再认领一次（自己已经握着这一步）——也不再问模型：认领计数只算了第一次，
      // 再问就是预算闸之外的钱；同一步被拒说明清单与引擎对不上，交给确定性兜底（它同样跳过被拒的那条）
      const retry = claimedVersion === state.version;
      if (!retry) {
        const n = await deps.claim(state.version);
        if (n === null) break;
        [claimedVersion, calls] = [state.version, n];
      }
      const budget = retry || calls > deps.maxCallsPerRoom ? 0 : thinkBudgetMs(view, nowMs);
      action = (budget > 0 ? await deps.askModel(view, options, budget) : null) ?? fallback(view, skip);
    }
    if (!action) break;
    if (!isUno(action)) chain++;

    const res = await deps.commit({ seat, version: state.version, action });
    if (res.ok) {
      if (res.idempotent) break;
      acted++;
      continue;
    }
    if (res.status !== 400) break; // 409 = 别人抢先推进了；其余（404/500）留给下一次唤醒
    // ponytail: `stale_window` / `no_window`（真人到点 `claimTimeout` 抢先）不单开分支——这两个拒因
    // 只在服务端版本已经变了时才出（窗口 id 由 version 派生），而 refused 的键带着读到的 version，
    // 下一轮重读后键对不上，效果就是「重读接着走」。哪天窗口 id 不再随 version 变，再把它俩单拎出来
    console.error(`bot 座位 ${seat + 1}「${deps.nameOf(seat)}」：动作被拒（${res.reason}），换一条`, action);
    refused.add(key(action));
  }
  return { acted };
}
