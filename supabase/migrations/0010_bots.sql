-- AI 玩家。
-- spec：`docs/superpowers/specs/2026-08-22-llm-bot-player.md`
--
-- 机器人**就是普通账号**：`auth.users` + `profiles` 各一行（`scripts/seed-bots.mjs` 建），
-- 座位、RLS、命盘照旧——bot 是一个不会自己点按钮的玩家。这份迁移只补 AI 带来的例外：
--   1. `profiles.is_bot` 权限位：本人改不了，只有 `app_metadata.bot` 的账号带得上
--   2. 座位变更收进 SQL 函数（入座 / 离座 / 请 AI 离座 / 重开）：一个事务、一把锁、推进 version
--   3. `claim_bot_step`：bot-turn 的单飞认领
--   4. 有 AI 的局不进统计（跳过在 `_shared/stats.ts`；这里是榜单兜底 + 清旧行）
--
-- **可重复执行**（`if not exists` / `create or replace` / `drop trigger if exists`）：
-- 本地不 reset 也能直接 `psql -v ON_ERROR_STOP=1 < 0010_bots.sql` 重放。

-- ================================================================ 1. is_bot

-- UI 要画「AI」角标，`bot-turn` 要知道该替谁出牌，统计要知道这一局算不算。
alter table public.profiles add column if not exists is_bot boolean not null default false;

-- `is_bot` 是权限位，不能让本人改（0001 的整表 grant 覆盖到了新列，未来的列同理）。
-- 换成列级 grant：玩家只改得动 `username`，注册时也只填得了 id + username。
-- 这与 room_events.private_payload 是同一招——RLS 管「哪些行」，grant 管「哪些列」。
--
-- ⚠️ 客户端建档只能用 insert 或 `upsert(..., { ignoreDuplicates: true })`（= ON CONFLICT DO NOTHING）。
-- 默认的 merge-duplicates 会生成 `DO UPDATE SET id = EXCLUDED.id, ...`，Postgres 在计划阶段
-- 就检查 SET 里每一列的 UPDATE 权限（有没有冲突都一样）→ 新用户起不了名（AI 玩家审计 K1）。
revoke insert, update on table public.profiles from authenticated;
grant insert (id, username) on table public.profiles to authenticated;
grant update (username) on table public.profiles to authenticated;

/**
 * 列级 grant 挡住了玩家，挡不住 service_role——而 service_role 的写入方不止一个
 * （种子脚本、控制台手敲、以后的别的脚本）。所以把不变量钉在库里：
 * `is_bot = true` 必须对应 `auth.users.raw_app_meta_data->>'bot' = 'true'`。
 *
 * app_metadata 只有 service role 写得了（注册接口带的 data 只进 user_metadata），
 * 所以抢注 `bot1@roft.local` 的人无论如何也变不成 AI 账号（AI 玩家审计 N5）。
 *
 * `update of is_bot`：PostgREST 的 merge-duplicates 是 INSERT ... ON CONFLICT DO UPDATE，
 * 插入走 BEFORE INSERT，撞了冲突改走 DO UPDATE 时由 BEFORE UPDATE 再查一次。
 * 触发器不回查已有的行——迁移本身在有旧数据的库上也跑得过。
 */
create or replace function public.profiles_bot_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.is_bot and not exists (
    select 1 from auth.users u where u.id = new.id and u.raw_app_meta_data->>'bot' = 'true'
  ) then
    raise exception 'is_bot 只给 app_metadata.bot = true 的账号' using errcode = '42501';
  end if;
  return new;
end $$;

revoke all on function public.profiles_bot_guard() from public, anon, authenticated;

drop trigger if exists profiles_bot_guard on public.profiles;
-- 不写 `update of is_bot`：service_role 改 id 不动 is_bot 的 UPDATE 也得过这道查
create trigger profiles_bot_guard before insert or update on public.profiles
  for each row execute function public.profiles_bot_guard();

-- ================================================================ 2. 座位

/*
  座位的每一次变更都在**一个事务**里做完「锁房间 → 改座位 → 推进 version → 重建 GameState.seats」。

  以前是 Edge 里五六次往返的读改写（seatPlayer / leave-room），没有锁也没有 CAS，
  和开局交错会把整桌打坏（AI 玩家审计 N3）：
  - 入座落在开局提交之后：state 被整份写回成 seats 比 hands 多一格，projectView 抛异常，房间报废；
  - 入座落在 startGame「读 state 之后、CAS 之前」：startGame 照样过 CAS（version 没变），
    结果 room_seats 4 人、引擎 3 人，多出一个幽灵座位。

  光加行锁只挡得住前一种。挡后一种靠的是**推进 rooms.version**：startGame 的 CAS 拿的是
  开局前读到的 version，座位一变它就对不上，409 重点一次即可（等候室订阅了 rooms 的 UPDATE，
  version 自己会跟上）。

  锁用 `select ... for update` 而不是「第一条就 update version」：被拒的请求（满座、已开局、
  非房主、目标本来就不在座）都要**零副作用**，不该白白推进 version 去撞掉别人在途的开局。
  并发的入座 / 离座 / 开局 CAS / 重开都抢 rooms 这一行，先到先得、后到的看到的是新状态。
  （pgTAP 单会话测不出真并发，测试用「先后调用 + version 断言」表达同一件事。）
*/

/**
 * 座位号压回 0‥n-1，再按座位号重建 `state.seats`、同步 `state.version`。
 * 调用方必须已经锁住 rooms 行，并把推进后的 version 传进来（0003：两边必须是同一个数）。
 *
 * **按升序一行一行挪**：主键 (room_id, seat) 不是 deferrable，逐行检查——一条 update 整体重排
 * 可能在中途撞上还没挪走的那一格；升序挪的话目标位恒先空出来（原 compactSeats 同理）。
 */
create or replace function public.lobby_resync(p_room uuid, p_version bigint) returns void
language plpgsql set search_path = public as $$
declare
  r record;
  i int := 0;
begin
  for r in select seat from room_seats where room_id = p_room order by seat loop
    if r.seat <> i then
      update room_seats set seat = i where room_id = p_room and seat = r.seat;
    end if;
    i := i + 1;
  end loop;

  update room_state_private
     set state = state || jsonb_build_object(
           'seats', (select coalesce(jsonb_agg(jsonb_build_object('userId', user_id) order by seat), '[]'::jsonb)
                       from room_seats where room_id = p_room),
           'version', p_version),
         updated_at = now()
   where room_id = p_room;
end $$;

revoke all on function public.lobby_resync(uuid, bigint) from public, anon, authenticated;

-- 早先的版本没有 p_actor。加了参数就是另一个重载，旧签名不删的话两参调用会「函数不唯一」
drop function if exists public.take_seat(uuid, uuid, boolean);
drop function if exists public.take_seat(uuid, uuid, boolean, uuid);

/**
 * 入座：一个人（`join-room`）或一个 AI（`add-bot`）坐进最小的空位。
 * **AI 的两件事也在这把锁里做完**：座位 `ready = is_bot`（AI 永远已准备），以及 `rooms.config.bots = true`
 * （room-action 的唤醒与客户端看门狗都看这一位）。以前 add-bot 在 Edge 里入座之后另写一次 config，
 * 那一步一失败，AI 已经坐下却永远没人唤醒——普通回合没有截止时间，整桌永久卡住。
 * 返回 `{seat, version?}` 或 `{error: 'room_not_found' | 'not_a_member' | 'already_started' | 'room_full'}`。
 *
 * 已经在座就把原座位还回去（重复点「加入」、对局中换设备再进都走这里）——不看 status、不推进 version。
 *
 * `p_actor`：请 AI 入座的那个人（`add-bot` 传，`join-room` 不传）。「请人的得在座」放在锁里判——
 * Edge 里先查再调是锁外判断，刚退出的人和 add-bot 交错，还能往一桌不属于他的房间里塞 AI。
 */
create or replace function public.take_seat(
  p_room uuid, p_user uuid, p_actor uuid default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_status text;
  v_seat int;
  v_version bigint;
  v_bot boolean;
begin
  select status into v_status from rooms where id = p_room for update;
  if not found then return jsonb_build_object('error', 'room_not_found'); end if;

  if p_actor is not null and not exists (select 1 from room_seats where room_id = p_room and user_id = p_actor) then
    return jsonb_build_object('error', 'not_a_member');
  end if;

  select seat into v_seat from room_seats where room_id = p_room and user_id = p_user;
  if found then return jsonb_build_object('seat', v_seat); end if;
  if v_status <> 'lobby' then return jsonb_build_object('error', 'already_started'); end if;

  select min(s) into v_seat from generate_series(0, 3) as s
   where s not in (select seat from room_seats where room_id = p_room);
  if v_seat is null then return jsonb_build_object('error', 'room_full'); end if;

  v_bot := coalesce((select is_bot from profiles where id = p_user), false);
  insert into room_seats (room_id, seat, user_id, ready) values (p_room, v_seat, p_user, v_bot);
  -- AI 被请走之后 `bots` 不清：多几次空唤醒无害
  update rooms
     set version = version + 1,
         config = case when v_bot then coalesce(config, '{}'::jsonb) || '{"bots": true}'::jsonb else config end
   where id = p_room
  returning version into v_version;
  perform lobby_resync(p_room, v_version);
  return jsonb_build_object('seat', v_seat, 'version', v_version);
end $$;

revoke all on function public.take_seat(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.take_seat(uuid, uuid, uuid) to service_role;

/**
 * 离座。`p_target` 缺省 = 退自己；传一个 AI 的 id = 房主请它离座（AI 玩家审计 N7）。
 * 返回 `{ok: true}` 或 `{error: 'game_in_progress' | 'not_the_host' | 'not_in_lobby' | 'not_a_bot'}`。
 *
 * - 对局中（playing）谁都退不了：座位在局中是引擎里的身份，拔掉会把整桌打坏。
 * - 大厅（lobby）：删座 → 压缩座位号 → 推进 version → 重建 state.seats。
 * - 打完（finished）：只删座，不压缩、不动 state 也不推进 version——终局快照按原座位号读，
 *   压缩会让还在看结算的人错位；座位号留给 `restart_room` 收拾（它按 room_seats 重建，
 *   不需要靠 version 撞掉在途的重开）。
 * - 房主不在剩下的**真人**里（自己走了 / 旧数据里房主是 AI）→ 交给座位号最小的真人。
 *   AI 不会点开始，交给它这一桌就永远开不了（AI 玩家审计 N4）。
 * - 一个真人都不剩 → 直接删房（lobby 与 finished 一样；cascade 收走 seats / state / events）。
 * - 幂等：房间没了、目标本来就不在座，都算「已经退了」，零副作用。
 */
create or replace function public.leave_seat(p_room uuid, p_actor uuid, p_target uuid default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_target uuid := coalesce(p_target, p_actor);
  v_status text;
  v_host uuid;
  v_heir uuid;
  v_version bigint;
begin
  select status, created_by into v_status, v_host from rooms where id = p_room for update;
  if not found then return jsonb_build_object('ok', true); end if;

  if v_target = p_actor then
    if v_status = 'playing' then return jsonb_build_object('error', 'game_in_progress'); end if;
  else
    -- 请别人离座：只有房主、只在大厅、只能请 AI（真人要自己退）
    if v_host is distinct from p_actor then return jsonb_build_object('error', 'not_the_host'); end if;
    if v_status <> 'lobby' then return jsonb_build_object('error', 'not_in_lobby'); end if;
    if not exists (select 1 from profiles where id = v_target and is_bot) then
      return jsonb_build_object('error', 'not_a_bot');
    end if;
  end if;

  delete from room_seats where room_id = p_room and user_id = v_target;
  if not found then return jsonb_build_object('ok', true); end if;

  select s.user_id into v_heir
    from room_seats s join profiles p on p.id = s.user_id
   where s.room_id = p_room and not p.is_bot
   order by s.seat limit 1;
  if v_heir is null then
    delete from rooms where id = p_room;
    return jsonb_build_object('ok', true);
  end if;

  if not exists (select 1 from room_seats s join profiles p on p.id = s.user_id
                  where s.room_id = p_room and s.user_id = v_host and not p.is_bot) then
    update rooms set created_by = v_heir where id = p_room;
  end if;

  if v_status = 'lobby' then
    update rooms set version = version + 1 where id = p_room returning version into v_version;
    perform lobby_resync(p_room, v_version);
  end if;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.leave_seat(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.leave_seat(uuid, uuid, uuid) to service_role;

-- ================================================================ 3. bot-turn 单飞认领

-- 只有 service_role 碰得着这张表（无 policy、不在 realtime），apply_room_action 只写 state / updated_at，
-- 所以这三列不会被对局写入覆盖，也不会给客户端推任何消息。
alter table public.room_state_private
  add column if not exists bot_step bigint,
  add column if not exists bot_step_at timestamptz,
  add column if not exists bot_calls int not null default 0;

/**
 * 「这一版局面由我去问模型」的认领（AI 玩家审计 K4）。返回认领成功后的本局累计次数，没抢到返回 NULL。
 *
 * 按**步**（version）认领，不是按房间租约：
 * - 新版本（有人刚提交过）永远认领得到 → 不会丢唤醒，也没有什么要释放；
 * - 同一版本只放一个人去问模型 → 看门狗叠加、在座玩家狂 POST 都花不出第二次钱；
 * - 认领者崩了（isolate 被回收、撞墙钟上限、提交 500 后收手）：超过 20 秒同版本可以被抢占，最多卡一步。
 *   20 秒要长于单步最坏耗时（`packages/bot` 的 `STEP_CAP_MS` 6 秒模型上限，加几次查库）；抢占真撞出重复，CAS 仍只落一次账。
 *
 * 并发两枪：两条 update 抢同一行锁，后到的在锁后按新行重算 where（READ COMMITTED 的重检），
 * 看到 bot_step 已是这一版 → 改 0 行 → NULL。
 *
 * 调用方只在**要问模型之前**认领（反射层 / 兜底不花钱，不必认领）；返回值超过上限就只走确定性兜底。
 * `p_now` 是注入的，同 `purge_stale_rooms`：测试要把时间拨过 20 秒。
 */
create or replace function public.claim_bot_step(p_room uuid, p_version bigint, p_now timestamptz default now())
returns int
language sql security definer set search_path = public as $$
  update room_state_private
     set bot_step = p_version, bot_step_at = p_now, bot_calls = bot_calls + 1
   where room_id = p_room
     and (bot_step is null
          or bot_step < p_version
          or (bot_step = p_version and bot_step_at < p_now - interval '20 seconds'))
  returning bot_calls;
$$;

revoke all on function public.claim_bot_step(uuid, bigint, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_bot_step(uuid, bigint, timestamptz) to service_role;

-- ================================================================ 重开（重写 0005）

/**
 * 与 0005 相比三处不同（0005 已部署，不能改原文件，所以整份重贴；0005 的注释原样保留，
 * 新增的注释行以「0010：」开头，逐行 diff 就只剩下面三处）：
 *
 * 1. **AI 座位保持已准备**（ready = 该座位是 is_bot）。AI 不会自己点准备，
 *    以前一律清成 false，带 AI 的房间重开后就再也开不了桌（AI 玩家审计 K2）。
 * 2. **不信 `p_state.seats`**：Edge 拼 fresh state 与这里提交之间有人退出，就会把走掉的人
 *    带进下一局。改为在锁内压缩座位号、从 room_seats 重建（同 `lobby_resync`）。
 * 3. AI 认领计数归零——`claim_bot_step` 的上限按局算。
 *
 * 返回值与 0005 一致：{version}；NULL = CAS 冲突或房间不在 finished（零副作用）。
 */
create or replace function public.restart_room(
  p_room uuid,
  p_expected_version bigint,
  p_actor uuid,
  p_state jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_version bigint;
begin
  -- 2026-08-02 拍板：**任何在座玩家**都能重开，不限房主
  -- （0010：先锁 rooms 行再查在座——锁外查的话，刚离座的人和这条重开交错还能把房间重开。
  --  plpgsql 每条语句新取快照，锁到手之后这条查询看得见已提交的离座）
  perform 1 from rooms where id = p_room for update;
  if not exists (select 1 from room_seats where room_id = p_room and user_id = p_actor) then
    return jsonb_build_object('error', 'not_a_member');
  end if;

  -- CAS 必须是第一条写语句：它顺带锁住 rooms 行，把同房间的并发重开串行化。
  -- `status = 'finished'` 一并写进 where：Edge 那边的预检查挡不住 TOCTOU，
  -- 真正的门闩在这里（打到一半的房间谁都重开不了）。
  -- （0010：take_seat / leave_seat 抢的也是这一行锁，所以同样与并发的入座、离座串行化）
  update rooms
     set status = 'lobby',
         version = p_expected_version + 1,
         finished_at = null
   where id = p_room
     and version = p_expected_version
     and status = 'finished'
  returning version into v_version;
  if not found then return null; end if;

  -- 上一局的记录**不留**（2026-08-02 拍板，不做归档表）
  delete from room_events where room_id = p_room;

  -- state 是 update 不是 delete + insert：这一行由 create-room 建，全局只 INSERT 一次，
  -- 删掉的话下一次 apply_room_action 的 UPDATE 会静默改 0 行，牌桌永远推进不了
  -- （0010：seats / version 交给下面的 lobby_resync 重建）
  update room_state_private
     set state = p_state, bot_step = null, bot_step_at = null, bot_calls = 0, updated_at = now()
   where room_id = p_room;

  -- 人留着，准备状态清空——AI 除外（房主在等候室里照旧算已准备，那是 UI 的口径）
  update room_seats s
     set ready = exists (select 1 from profiles p where p.id = s.user_id and p.is_bot)
   where s.room_id = p_room;

  perform lobby_resync(p_room, v_version);
  return jsonb_build_object('version', v_version);
end $$;

revoke all on function public.restart_room(uuid, bigint, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.restart_room(uuid, bigint, uuid, jsonb) to service_role;

-- ================================================================ 4. 统计口径

-- 2026-09-13 拍板：有 AI 的局整局不结算（spec §11.1）。跳过本身在 `_shared/stats.ts::countsForStats`；
-- 这里清掉 AI 账号在拍板之前已经写进去的行（可重复执行：清过一次就是 delete 0 行）。
delete from public.player_stats where user_id in (select id from public.profiles where is_bot);
delete from public.player_achievements where user_id in (select id from public.profiles where is_bot);
delete from public.player_recent where user_id in (select id from public.profiles where is_bot);

/**
 * 与 0008 只差 `s` 子查询末尾那一句 `where not p.is_bot`（整份重贴，理由同上）。
 * 结算那边已经不写 AI 的行，这句是兜底：以后谁把 AI 的行又写回来，榜上也不会出现它。
 */
create or replace function public.leaderboards()
returns jsonb
language sql
stable
set search_path = public
as $$
  with s as (
    select ps.user_id, p.username,
           coalesce((ps.stats->>'games')::int, 0)      as games,
           coalesce((ps.stats->>'wins')::int, 0)       as wins,
           coalesce((ps.stats->>'unoCaught')::int, 0)  as caught,
           coalesce((ps.stats->>'streakBest')::int, 0) as streak
      from player_stats ps
      join profiles p on p.id = ps.user_id
     where not p.is_bot
  ),
  -- 胜率榜的 50 局门槛写在这里（spec §6）：否则「1 胜 0 负」就是榜一。
  -- 另两条榜的门槛是「这一格得有数」——0 是「还没发生过」，不是并列最后一名。
  entries as (
    select 'winRate' as board, user_id, username, wins::real / games as value, games
      from s where games >= 50
    union all
    select 'caught', user_id, username, caught, games from s where caught > 0
    union all
    select 'streak', user_id, username, streak, games from s where streak > 0
  ),
  -- rank() 而不是 row_number()：并列就是并列（都 12 连胜的两个人不分先后）
  ranked as (select e.*, rank() over (partition by board order by value desc) as rk from entries e)
  select coalesce(jsonb_object_agg(board, b), '{}'::jsonb)
    from (
      select board,
             jsonb_build_object(
               -- 榜上共几人（「第 128 / 340」的分母）
               'total', count(*),
               'rows', coalesce(
                 jsonb_agg(jsonb_build_object(
                   'userId', user_id, 'name', username, 'value', value, 'games', games, 'rank', rk
                 ) order by rk, username) filter (where rk <= 100),
                 '[]'::jsonb),
               -- 「我排第几」。没上榜（不够门槛 / 这一格还是 0）就是 null，页面写「还没上榜」
               'mine', case
                 when count(*) filter (where user_id = auth.uid()) = 0 then null
                 else jsonb_build_object(
                   'rank', min(rk) filter (where user_id = auth.uid()),
                   'value', min(value) filter (where user_id = auth.uid()))
               end
             ) as b
        from ranked
       group by board
    ) x;
$$;

revoke all on function public.leaderboards() from public;
grant execute on function public.leaderboards() to authenticated;
grant execute on function public.leaderboards() to service_role;
