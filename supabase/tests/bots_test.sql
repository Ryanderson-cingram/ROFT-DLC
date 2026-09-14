-- AI 玩家（0010_bots.sql）：权限位、座位原子化、重开、单飞认领、榜单口径。
-- spec：`docs/superpowers/specs/2026-08-22-llm-bot-player.md`；编号对应 AI 玩家审计（K1–K4、N3–N7）。
--
-- 跑：`supabase test db`
--
-- **并发语义用「先后调用 + version 断言」表达**：pgTAP 是单会话，跑不出真并发。
-- 要守的那种交错本来就是确定的先后——座位一变 version 就前进，拿旧 version 的 CAS 必然落空；
-- 行锁挡的是同时到达，那一半靠 0010 函数体里的 `for update`，这里测不到。

begin;
select plan(90);

-- ---------------------------------------------------------------- 夹具

-- id 刻意不用 1111…：本地库里 e2e 脚本建过那几个号
--   a1… 真人   b0… AI（app_metadata.bot）   e0… 刚注册、还没起名
--   f0… 抢注的号：邮箱像 AI，注册时往 data 里塞了 bot: true——那只进 user_metadata，
--       攻击者真正控制得了的就是这一格，下面 N5 的几条顺带证明它不算数（触发器只认 app_metadata）
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('a1a1a1a1-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'h1@bots.test', '', '{}', '{}', now(), now()),
  ('a1a1a1a1-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'h2@bots.test', '', '{}', '{}', now(), now()),
  ('a1a1a1a1-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'h3@bots.test', '', '{}', '{}', now(), now()),
  ('b0b0b0b0-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b1@bots.test', '', '{"bot": true}', '{}', now(), now()),
  ('b0b0b0b0-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b2@bots.test', '', '{"bot": true}', '{}', now(), now()),
  ('b0b0b0b0-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b3@bots.test', '', '{"bot": true}', '{}', now(), now()),
  ('f0f0f0f0-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'f1@bots.test', '', '{"provider": "email"}', '{"bot": true}', now(), now()),
  ('e0e0e0e0-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'n1@bots.test', '', '{}', '{}', now(), now());

insert into public.profiles (id, username, is_bot) values
  ('a1a1a1a1-0000-4000-8000-000000000001', '房主', false),
  ('a1a1a1a1-0000-4000-8000-000000000002', '阿柴', false),
  ('a1a1a1a1-0000-4000-8000-000000000003', '路人', false),
  ('b0b0b0b0-0000-4000-8000-000000000001', '小赤', true),
  ('b0b0b0b0-0000-4000-8000-000000000002', '小青', true);
-- 小墨（b0…03）留给下面 service_role 的 upsert 去建

/** 造一桌：按数组顺序坐 0、1、2…（AI 已准备、真人未准备），第一个人是房主，state 与座位一致。 */
create or replace function pg_temp.make_room(
  p_code text, p_users uuid[], p_status text default 'lobby', p_version bigint default 0
) returns uuid language plpgsql as $$
declare v_room uuid;
begin
  insert into public.rooms (code, status, version, created_by)
  values (p_code, p_status, p_version, p_users[1]) returning id into v_room;

  insert into public.room_seats (room_id, seat, user_id, ready)
  select v_room, u.i - 1, u.id, p.is_bot
    from unnest(p_users) with ordinality as u(id, i) join public.profiles p on p.id = u.id;

  insert into public.room_state_private (room_id, state)
  select v_room, jsonb_build_object('version', p_version, 'phase', p_status,
           'seats', jsonb_agg(jsonb_build_object('userId', u.id) order by u.i))
    from unnest(p_users) with ordinality as u(id, i);
  return v_room;
end $$;

create or replace function pg_temp.r(p_code text) returns uuid language sql as $$
  select id from public.rooms where code = p_code;
$$;

/** room_seats 写成「座位号:昵称」，好和字面值比。 */
create or replace function pg_temp.seats_of(p_code text) returns text language sql as $$
  select coalesce(string_agg(s.seat || ':' || p.username, ',' order by s.seat), '')
    from public.room_seats s join public.profiles p on p.id = s.user_id
   where s.room_id = pg_temp.r(p_code);
$$;

/** state.seats 写成同样的形状（下标:昵称）。 */
create or replace function pg_temp.state_seats_of(p_code text) returns text language sql as $$
  select coalesce(string_agg((e.i - 1) || ':' || p.username, ',' order by e.i), '')
    from public.room_state_private st,
         jsonb_array_elements(st.state -> 'seats') with ordinality as e(v, i),
         public.profiles p
   where st.room_id = pg_temp.r(p_code) and p.id = (e.v ->> 'userId')::uuid;
$$;

/** 「rooms.version/state.version」——两边必须是同一个数（0003 的约定）。 */
create or replace function pg_temp.ver(p_code text) returns text language sql as $$
  select r.version || '/' || (st.state ->> 'version')
    from public.rooms r join public.room_state_private st on st.room_id = r.id
   where r.code = p_code;
$$;

/** AI 认领计数「bot_calls/bot_step」。 */
create or replace function pg_temp.claims_of(p_code text) returns text language sql as $$
  select bot_calls || '/' || coalesce(bot_step::text, 'null') from public.room_state_private where room_id = pg_temp.r(p_code);
$$;

-- ================================================================ K1 / N5 权限位：玩家

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "e0e0e0e0-0000-4000-8000-000000000001", "role": "authenticated"}', true);

select lives_ok(
  $$ insert into public.profiles (id, username) values ('e0e0e0e0-0000-4000-8000-000000000001', '新来的') $$,
  'K1 本人建档：insert (id, username) 只要列级 insert 权限');

select lives_ok(
  $$ insert into public.profiles (id, username) values ('e0e0e0e0-0000-4000-8000-000000000001', '又点一次')
     on conflict (id) do nothing $$,
  'K1 登录页 upsert(ignoreDuplicates) 的形状：ON CONFLICT DO NOTHING 不要 UPDATE 权限，重复提交不报错');

select throws_ok(
  $$ insert into public.profiles (id, username) values ('e0e0e0e0-0000-4000-8000-000000000001', '又点一次')
     on conflict (id) do update set id = excluded.id, username = excluded.username $$,
  '42501', null,
  'K1 钉住约定：PostgREST merge-duplicates 的形状（SET 里带 id）被列级 grant 拒——客户端别用默认 upsert');

-- errmsg 钉成列级 grant 的原文：触发器也报 42501，只比 errcode 的话「grant 放宽到 is_bot、触发器还在」照样绿。
-- 这两条守的是 grant 这一层本身
select throws_ok(
  $$ insert into public.profiles (id, username, is_bot) values ('e0e0e0e0-0000-4000-8000-000000000001', '想当AI', true) $$,
  '42501', 'permission denied for table profiles', 'N5 本人建档带不上 is_bot（列级 grant 就挡下，轮不到触发器）');

select throws_ok(
  $$ update public.profiles set is_bot = true where id = 'e0e0e0e0-0000-4000-8000-000000000001' $$,
  '42501', 'permission denied for table profiles', 'N5 本人改不了自己的 is_bot（同上）');

select results_eq(
  $$ with u as (update public.profiles set username = '改个名' where id = 'e0e0e0e0-0000-4000-8000-000000000001' returning 1)
     select count(*)::int from u $$,
  $$ values (1) $$, '改自己的 username：1 行');

select results_eq(
  $$ with u as (update public.profiles set username = '改别人' where id = 'a1a1a1a1-0000-4000-8000-000000000002' returning 1)
     select count(*)::int from u $$,
  $$ values (0) $$, '改别人的 username：RLS 挡成 0 行');

reset role;
select set_config('request.jwt.claims', '', true);

-- ================================================================ N5 权限位：service_role 与触发器

set local role service_role;

select lives_ok(
  $$ insert into public.profiles (id, username, is_bot) values ('b0b0b0b0-0000-4000-8000-000000000003', '小墨', true)
     on conflict (id) do update set username = excluded.username, is_bot = excluded.is_bot $$,
  'N5 app_metadata.bot 的账号：种子脚本的 merge-duplicates 建 AI 档（插入分支）');

select lives_ok(
  $$ insert into public.profiles (id, username, is_bot) values ('b0b0b0b0-0000-4000-8000-000000000001', '小赤', true)
     on conflict (id) do update set username = excluded.username, is_bot = excluded.is_bot $$,
  'N5 同上，冲突分支（种子脚本重跑）');

select throws_ok(
  $$ insert into public.profiles (id, username, is_bot) values ('f0f0f0f0-0000-4000-8000-000000000001', '冒名者', true) $$,
  '42501', 'is_bot 只给 app_metadata.bot = true 的账号',
  'N5 抢注的号（没有 app_metadata.bot）：service_role 直接 insert is_bot 也被触发器拒');

select lives_ok(
  $$ insert into public.profiles (id, username) values ('f0f0f0f0-0000-4000-8000-000000000001', '冒名者') $$,
  'N5 同一个号当普通玩家建档照常');

select throws_ok(
  $$ update public.profiles set is_bot = true where id = 'f0f0f0f0-0000-4000-8000-000000000001' $$,
  '42501', 'is_bot 只给 app_metadata.bot = true 的账号',
  'N5 抢注的号：update is_bot 被触发器拒');

select throws_ok(
  $$ insert into public.profiles (id, username, is_bot) values ('f0f0f0f0-0000-4000-8000-000000000001', '冒名者', true)
     on conflict (id) do update set username = excluded.username, is_bot = excluded.is_bot $$,
  '42501', 'is_bot 只给 app_metadata.bot = true 的账号',
  'N5 抢注的号：旧种子脚本那句 on conflict do update 被触发器拒');

-- 上一条插入的行本身带 is_bot，在 BEFORE INSERT 就拒了，走不到冲突分支。这条插入行 is_bot 取默认 false，
-- 过得了 INSERT 检查，撞上已有的行改走 DO UPDATE——真正落到 `update of is_bot` 那一支
select throws_ok(
  $$ insert into public.profiles (id, username) values ('f0f0f0f0-0000-4000-8000-000000000001', '冒名者')
     on conflict (id) do update set is_bot = true $$,
  '42501', 'is_bot 只给 app_metadata.bot = true 的账号',
  'N5 抢注的号：插入分支干净、冲突后 DO UPDATE 才带 is_bot——BEFORE UPDATE 那一支同样拒');

reset role;

select ok(
  not has_function_privilege('authenticated', 'public.take_seat(uuid, uuid, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.leave_seat(uuid, uuid, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.claim_bot_step(uuid, bigint, timestamptz)', 'execute')
  and not has_function_privilege('anon', 'public.take_seat(uuid, uuid, uuid)', 'execute')
  and has_function_privilege('service_role', 'public.take_seat(uuid, uuid, uuid)', 'execute')
  and has_function_privilege('service_role', 'public.leave_seat(uuid, uuid, uuid)', 'execute')
  and has_function_privilege('service_role', 'public.claim_bot_step(uuid, bigint, timestamptz)', 'execute')
  -- 显式收回 anon / authenticated：远端项目若还是旧版默认权限（函数默认对 public 可执行、或给了这两个角色），
  -- 只 revoke from public 不够——玩家就能直接 RPC 抢认领、以任意 actor 入座离座
  and not has_function_privilege('authenticated', 'public.restart_room(uuid, bigint, uuid, jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.claim_bot_step(uuid, bigint, timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'public.lobby_resync(uuid, bigint)', 'execute'),
  '座位、认领、重开函数只给 service_role：玩家绕不过 Edge 的在座 / 房主校验');

-- 触发器不能只挂 `update of is_bot`：service_role 把一个 AI 档的 id 改成普通账号、is_bot 不动，也得拒
select throws_ok(
  $$ update public.profiles set id = 'e0e0e0e0-0000-4000-8000-000000000001' where id = 'b0b0b0b0-0000-4000-8000-000000000003' $$,
  '42501', 'is_bot 只给 app_metadata.bot = true 的账号',
  'N5 改 id 不动 is_bot：同样过触发器（AI 档不能挪到没有 app_metadata.bot 的账号上）');

-- ================================================================ N3 入座

select pg_temp.make_room('BOTJ01', array['a1a1a1a1-0000-4000-8000-000000000001']::uuid[]) is not null as fixture \gset

select is(public.take_seat(pg_temp.r('BOTJ01'), 'b0b0b0b0-0000-4000-8000-000000000001',
                           p_actor => 'a1a1a1a1-0000-4000-8000-000000000001'),
  '{"seat": 1, "version": 1}'::jsonb, 'N3 AI 入座（add-bot 的形状，请人的房主在座）：最小空位，version +1');
select is((select config->>'bots' from public.rooms where id = pg_temp.r('BOTJ01')), 'true',
  'AI 入座与 rooms.config.bots 在同一个事务里写（以前 Edge 另写一次，失败了就永远没人唤醒 AI）');
select is(public.take_seat(pg_temp.r('BOTJ01'), 'a1a1a1a1-0000-4000-8000-000000000002'),
  '{"seat": 2, "version": 2}'::jsonb, 'N3 真人入座：接着坐 2 号');
select is(pg_temp.state_seats_of('BOTJ01'), '0:房主,1:小赤,2:阿柴',
  'N3 state.seats 在同一事务里按座位号重建');
select is(pg_temp.seats_of('BOTJ01'), '0:房主,1:小赤,2:阿柴', 'N3 room_seats 与之一致');
select is(
  (select string_agg(ready::text, ',' order by seat) from public.room_seats where room_id = pg_temp.r('BOTJ01')),
  'false,true,false', 'add-bot 带进来的 AI 已准备，真人未准备');
select is(pg_temp.ver('BOTJ01'), '2/2', 'N3 rooms.version 与 state.version 同步前进');

select is(public.take_seat(pg_temp.r('BOTJ01'), 'a1a1a1a1-0000-4000-8000-000000000002'),
  '{"seat": 2}'::jsonb, '已在座再点加入：原座位还回去');
select is(pg_temp.ver('BOTJ01'), '2/2', '已在座：不推进 version');

-- add-bot 的在座校验在锁里：路人不在这一桌（比如刚退出、请求还在路上），请不了 AI
select is(public.take_seat(pg_temp.r('BOTJ01'), 'b0b0b0b0-0000-4000-8000-000000000002',
                           p_actor => 'a1a1a1a1-0000-4000-8000-000000000003'),
  '{"error": "not_a_member"}'::jsonb, 'add-bot：请人的不在座 → not_a_member（锁内判，不是 Edge 里先查再调）');
select is(pg_temp.ver('BOTJ01') || ' ' || pg_temp.seats_of('BOTJ01'), '2/2 0:房主,1:小赤,2:阿柴',
  'not_a_member：零副作用');

select is(public.take_seat(pg_temp.r('BOTJ01'), 'a1a1a1a1-0000-4000-8000-000000000003'),
  '{"seat": 3, "version": 3}'::jsonb, '坐满第 4 人');
select is(public.take_seat(pg_temp.r('BOTJ01'), 'b0b0b0b0-0000-4000-8000-000000000002'),
  '{"error": "room_full"}'::jsonb, '满座 → room_full');
select is(pg_temp.ver('BOTJ01') || ' ' || pg_temp.seats_of('BOTJ01'), '3/3 0:房主,1:小赤,2:阿柴,3:路人',
  '满座被拒：零副作用（不白推 version 去撞别人在途的开局）');

select pg_temp.make_room('BOTP01',
  array['a1a1a1a1-0000-4000-8000-000000000001', 'b0b0b0b0-0000-4000-8000-000000000001', 'a1a1a1a1-0000-4000-8000-000000000002']::uuid[],
  'playing', 5) is not null as fixture \gset

select is(public.take_seat(pg_temp.r('BOTP01'), 'a1a1a1a1-0000-4000-8000-000000000003'),
  '{"error": "already_started"}'::jsonb, 'N3 开局之后入座被拒（以前会把 state 写回成 seats 比 hands 多一格）');
select is(pg_temp.ver('BOTP01') || ' ' || pg_temp.seats_of('BOTP01'), '5/5 0:房主,1:小赤,2:阿柴',
  'N3 被拒：座位与 state 都不动');
select is(public.take_seat(pg_temp.r('BOTP01'), 'a1a1a1a1-0000-4000-8000-000000000002'),
  '{"seat": 2}'::jsonb, '对局中已在座的人再点加入：原座位还回去');
select is(public.take_seat(gen_random_uuid(), 'a1a1a1a1-0000-4000-8000-000000000001'),
  '{"error": "room_not_found"}'::jsonb, '房间不存在');

select pg_temp.make_room('BOTH02', array['a1a1a1a1-0000-4000-8000-000000000001']::uuid[]) is not null as fixture \gset
select public.take_seat(pg_temp.r('BOTH02'), 'a1a1a1a1-0000-4000-8000-000000000002') is not null as fixture \gset
select is((select config->>'bots' from public.rooms where id = pg_temp.r('BOTH02')), null,
  '纯真人入座不写 bots：纯真人局的每个动作后面不白挂一次 bot-turn');

-- ---------------------------------------------------------------- N3 交错 B：旧 version 的开局 CAS

-- startGame 在座位变更**之前**读了 state（version 0），变更**之后**才到 CAS
select pg_temp.make_room('BOTC01',
  array['a1a1a1a1-0000-4000-8000-000000000001', 'a1a1a1a1-0000-4000-8000-000000000002']::uuid[]) is not null as fixture \gset
select public.take_seat(pg_temp.r('BOTC01'), 'b0b0b0b0-0000-4000-8000-000000000001') is not null as fixture \gset

select is(
  public.apply_room_action(pg_temp.r('BOTC01'), 0, 'a1a1a1a1-0000-4000-8000-000000000001',
    '{"phase": "playing"}'::jsonb, '[{"type": "gameStarted"}]'::jsonb, 'bots-test-start-1', 'playing'),
  null, 'N3 入座之后，拿旧 version 的 startGame 撞 CAS（NULL = 409），不会带着少一人的 state 开局');

select public.leave_seat(pg_temp.r('BOTC01'), 'a1a1a1a1-0000-4000-8000-000000000002') is not null as fixture \gset

select is(
  public.apply_room_action(pg_temp.r('BOTC01'), 1, 'a1a1a1a1-0000-4000-8000-000000000001',
    '{"phase": "playing"}'::jsonb, '[{"type": "gameStarted"}]'::jsonb, 'bots-test-start-2', 'playing'),
  null, 'N3 离座之后，拿旧 version 的 startGame 同样撞 CAS（不会把走掉的人发进牌局）');
select is((select status from public.rooms where code = 'BOTC01') || ' ' || pg_temp.ver('BOTC01'), 'lobby 2/2',
  '撞 CAS：房间仍在大厅，version 只由两次座位变更推进');

-- ================================================================ N4 / N7 离座

-- [房主, 小赤, 阿柴, 小青]：房主退出——该交给阿柴（最小的真人），不是 1 号的 AI
select pg_temp.make_room('BOTL01',
  array['a1a1a1a1-0000-4000-8000-000000000001', 'b0b0b0b0-0000-4000-8000-000000000001',
        'a1a1a1a1-0000-4000-8000-000000000002', 'b0b0b0b0-0000-4000-8000-000000000002']::uuid[]) is not null as fixture \gset

select is(public.leave_seat(pg_temp.r('BOTL01'), 'a1a1a1a1-0000-4000-8000-000000000001'),
  '{"ok": true}'::jsonb, '大厅里房主退出');
select is(
  (select p.username from public.rooms r join public.profiles p on p.id = r.created_by where r.code = 'BOTL01'),
  '阿柴', 'N4 房主交给座位号最小的真人，跳过 AI');
select is(pg_temp.seats_of('BOTL01'), '0:小赤,1:阿柴,2:小青', 'N3 离座后座位号压回 0‥n-1');
select is(pg_temp.state_seats_of('BOTL01'), '0:小赤,1:阿柴,2:小青', 'N3 state.seats 同步重建');
select is(pg_temp.ver('BOTL01'), '1/1', 'N3 离座推进 version');

select is(public.leave_seat(pg_temp.r('BOTL01'), 'a1a1a1a1-0000-4000-8000-000000000002', 'b0b0b0b0-0000-4000-8000-000000000001'),
  '{"ok": true}'::jsonb, 'N7 房主请 AI 离座');
select is(pg_temp.seats_of('BOTL01') || ' ' || pg_temp.state_seats_of('BOTL01') || ' ' || pg_temp.ver('BOTL01'),
  '0:阿柴,1:小青 0:阿柴,1:小青 2/2', 'N7 请离：删座、压缩、重建 state、推进 version');
select is(public.leave_seat(pg_temp.r('BOTL01'), 'a1a1a1a1-0000-4000-8000-000000000002', 'b0b0b0b0-0000-4000-8000-000000000001'),
  '{"ok": true}'::jsonb, 'N7 重复请离：幂等');
select is(pg_temp.ver('BOTL01'), '2/2', 'N7 重复请离：不推进 version');

select public.take_seat(pg_temp.r('BOTL01'), 'a1a1a1a1-0000-4000-8000-000000000003') is not null as fixture \gset

select is(public.leave_seat(pg_temp.r('BOTL01'), 'a1a1a1a1-0000-4000-8000-000000000003', 'b0b0b0b0-0000-4000-8000-000000000002'),
  '{"error": "not_the_host"}'::jsonb, 'N7 非房主请 AI 离座被拒');
select is(public.leave_seat(pg_temp.r('BOTL01'), 'a1a1a1a1-0000-4000-8000-000000000002', 'a1a1a1a1-0000-4000-8000-000000000003'),
  '{"error": "not_a_bot"}'::jsonb, 'N7 房主请真人离座被拒（真人要自己退）');
select is(pg_temp.seats_of('BOTL01') || ' ' || pg_temp.ver('BOTL01'), '0:阿柴,1:小青,2:路人 3/3',
  'N7 被拒：零副作用');

select is(public.leave_seat(pg_temp.r('BOTP01'), 'a1a1a1a1-0000-4000-8000-000000000001', 'b0b0b0b0-0000-4000-8000-000000000001'),
  '{"error": "not_in_lobby"}'::jsonb, 'N7 开局之后不能请 AI 离座');
select is(public.leave_seat(pg_temp.r('BOTP01'), 'a1a1a1a1-0000-4000-8000-000000000002'),
  '{"error": "game_in_progress"}'::jsonb, '对局中自己也退不了');
select is(pg_temp.seats_of('BOTP01') || ' ' || pg_temp.ver('BOTP01'), '0:房主,1:小赤,2:阿柴 5/5', '被拒：座位不动');

-- N4 只剩 AI：删房（大厅与打完一样）
select pg_temp.make_room('BOTL02',
  array['a1a1a1a1-0000-4000-8000-000000000001', 'b0b0b0b0-0000-4000-8000-000000000001', 'b0b0b0b0-0000-4000-8000-000000000002']::uuid[]
) is not null as fixture \gset
select pg_temp.make_room('BOTL03',
  array['a1a1a1a1-0000-4000-8000-000000000001', 'b0b0b0b0-0000-4000-8000-000000000001']::uuid[], 'finished', 9
) is not null as fixture \gset

select is(public.leave_seat(pg_temp.r('BOTL03'), 'a1a1a1a1-0000-4000-8000-000000000001', 'b0b0b0b0-0000-4000-8000-000000000001'),
  '{"error": "not_in_lobby"}'::jsonb, 'N7 打完的房同样不能请 AI 离座（只在大厅）');
select is(pg_temp.seats_of('BOTL03') || ' ' || pg_temp.ver('BOTL03'), '0:房主,1:小赤 9/9', 'N7 被拒：座位不动');

select is(public.leave_seat(pg_temp.r('BOTL02'), 'a1a1a1a1-0000-4000-8000-000000000001'), '{"ok": true}'::jsonb,
  'N4 大厅里最后一个真人退出');
select is((select count(*)::int from public.rooms where code = 'BOTL02'), 0,
  'N4 只剩 AI 就删房：不留一个谁都开不了的纯 AI 房');
select is(public.leave_seat(pg_temp.r('BOTL03'), 'a1a1a1a1-0000-4000-8000-000000000001'), '{"ok": true}'::jsonb,
  'N4 打完的房里最后一个真人退出');
select is((select count(*)::int from public.rooms where code = 'BOTL03'), 0, 'N4 打完的房同样删');
select is((select count(*)::int from public.room_seats where user_id = 'b0b0b0b0-0000-4000-8000-000000000002'
             and room_id not in (select id from public.rooms)), 0, 'cascade：删房不留悬空的 AI 座位');

-- 打完之后离座：只删不压
select pg_temp.make_room('BOTF01',
  array['a1a1a1a1-0000-4000-8000-000000000001', 'a1a1a1a1-0000-4000-8000-000000000002', 'a1a1a1a1-0000-4000-8000-000000000003']::uuid[],
  'finished', 9) is not null as fixture \gset

-- 打完的房同样不许入座：Edge 的 status 预检查已经删了，这里是唯一的门闩。放进去的话 lobby_resync
-- 会把终局快照的 seats 改成比 hands 多一格，projectView 抛异常——N3 的同一种崩法，换成 finished
select is(public.take_seat(pg_temp.r('BOTF01'), 'b0b0b0b0-0000-4000-8000-000000000001'),
  '{"error": "already_started"}'::jsonb, 'N3 打完的房入座被拒');
select is(pg_temp.seats_of('BOTF01') || ' ' || pg_temp.state_seats_of('BOTF01') || ' ' || pg_temp.ver('BOTF01'),
  '0:房主,1:阿柴,2:路人 0:房主,1:阿柴,2:路人 9/9', 'N3 被拒：座位、终局快照、version 都不动');

select is(public.leave_seat(pg_temp.r('BOTF01'), 'a1a1a1a1-0000-4000-8000-000000000002'), '{"ok": true}'::jsonb,
  '打完之后离座');
select is(pg_temp.seats_of('BOTF01') || ' ' || pg_temp.state_seats_of('BOTF01') || ' ' || pg_temp.ver('BOTF01'),
  '0:房主,2:路人 0:房主,1:阿柴,2:路人 9/9',
  '打完之后离座：只删座——不压缩、不动终局快照、不推进 version（座位号留给重开）');
select is(public.leave_seat(pg_temp.r('BOTF01'), 'a1a1a1a1-0000-4000-8000-000000000001'), '{"ok": true}'::jsonb,
  '打完之后房主也走了');
select is(
  (select p.username from public.rooms r join public.profiles p on p.id = r.created_by where r.code = 'BOTF01'),
  '路人', 'N4 打完的房同样移交房主');

select is(public.leave_seat(pg_temp.r('BOTF01'), 'a1a1a1a1-0000-4000-8000-000000000002'), '{"ok": true}'::jsonb,
  '本来就不在座：算已经退了');
select is(public.leave_seat(gen_random_uuid(), 'a1a1a1a1-0000-4000-8000-000000000001'), '{"ok": true}'::jsonb,
  '房间不存在：算已经退了');

-- N4 移交条件是「房主不在剩下的真人里」，不只是「房主本人走了」：旧数据里 created_by 是 AI（或不在座的人），
-- 随便一个真人离座都要顺手纠正。干净数据上两种写法没区别，所以专门造一桌脏的
select pg_temp.make_room('BOTH01',
  array['b0b0b0b0-0000-4000-8000-000000000001', 'a1a1a1a1-0000-4000-8000-000000000002', 'a1a1a1a1-0000-4000-8000-000000000003']::uuid[]
) is not null as fixture \gset

select is(public.leave_seat(pg_temp.r('BOTH01'), 'a1a1a1a1-0000-4000-8000-000000000003'), '{"ok": true}'::jsonb,
  '房主是 AI 的桌：非房主的真人离座');
select is(
  (select p.username from public.rooms r join public.profiles p on p.id = r.created_by where r.code = 'BOTH01'),
  '阿柴', 'N4 房主不在剩下的真人里：交给座位号最小的真人（不是只在房主本人离开时才移交）');

-- ================================================================ K2 重开

-- [房主, 小赤, 路人, 阿柴] 打完，路人退了留下 2 号的洞；ready 故意反着摆（AI false、真人 true），
-- 上一局的认领计数还挂着
do $$
declare v_room uuid;
begin
  v_room := pg_temp.make_room('BOTR01',
    array['a1a1a1a1-0000-4000-8000-000000000001', 'b0b0b0b0-0000-4000-8000-000000000001',
          'a1a1a1a1-0000-4000-8000-000000000003', 'a1a1a1a1-0000-4000-8000-000000000002']::uuid[],
    'finished', 5);
  delete from public.room_seats where room_id = v_room and user_id = 'a1a1a1a1-0000-4000-8000-000000000003';
  update public.room_seats set ready = not ready where room_id = v_room;
  update public.room_state_private set bot_step = 4, bot_step_at = now(), bot_calls = 7 where room_id = v_room;
  -- 打到一半的桌也挂上计数，下面拿它测「不在 finished 的重开」
  update public.room_state_private set bot_step = 5, bot_step_at = now(), bot_calls = 2
   where room_id = pg_temp.r('BOTP01');
end $$;

-- CAS 落空是零副作用：认领计数的归零必须排在 CAS 之后，不许先清再撞
select is(
  public.restart_room(pg_temp.r('BOTR01'), 4, 'a1a1a1a1-0000-4000-8000-000000000001',
    '{"version": 0, "phase": "lobby", "seats": [], "config": {}}'::jsonb),
  null, 'K2 拿旧 version 重开：NULL');
select is(pg_temp.claims_of('BOTR01') || ' ' || pg_temp.ver('BOTR01'), '7/4 5/5',
  'K4 CAS 落空（version 不对）：认领计数与 version 都不动');
select is(
  public.restart_room(pg_temp.r('BOTP01'), 5, 'a1a1a1a1-0000-4000-8000-000000000001',
    '{"version": 0, "phase": "lobby", "seats": [], "config": {}}'::jsonb),
  null, 'K2 打到一半的房重开：NULL');
select is(pg_temp.claims_of('BOTP01') || ' ' || pg_temp.ver('BOTP01'), '2/5 5/5',
  'K4 CAS 落空（不在 finished）：认领计数与 version 都不动');

select is(
  public.restart_room(pg_temp.r('BOTR01'), 5, 'a1a1a1a1-0000-4000-8000-000000000001',
    -- Edge 拼的 fresh state 里 seats 故意写成已经走掉的路人：不该作数
    '{"version": 0, "phase": "lobby", "seats": [{"userId": "a1a1a1a1-0000-4000-8000-000000000003"}], "config": {}}'::jsonb),
  '{"version": 6}'::jsonb, 'K2 重开成功');
select is(
  (select string_agg(p.username || '=' || s.ready, ',' order by s.seat)
     from public.room_seats s join public.profiles p on p.id = s.user_id where s.room_id = pg_temp.r('BOTR01')),
  '房主=false,小赤=true,阿柴=false', 'K2 AI 保持已准备（不然没人替它点），真人清空');
select is(pg_temp.seats_of('BOTR01'), '0:房主,1:小赤,2:阿柴', '重开时座位号压回 0‥n-1');
select is(pg_temp.state_seats_of('BOTR01'), '0:房主,1:小赤,2:阿柴',
  'state.seats 以 room_seats 为准——Edge 传来的 p_state.seats 不作数');
select is(
  (select (state ->> 'phase') from public.room_state_private where room_id = pg_temp.r('BOTR01')) || ' ' || pg_temp.ver('BOTR01'),
  'lobby 6/6', '重开：state 换成新的 lobby 局面，version 同步');
select is(pg_temp.claims_of('BOTR01'), '0/null', 'K4 重开时 AI 认领计数归零（上限按局算）');

-- ================================================================ K4 单飞认领

select pg_temp.make_room('BOTK01',
  array['a1a1a1a1-0000-4000-8000-000000000001', 'b0b0b0b0-0000-4000-8000-000000000001', 'b0b0b0b0-0000-4000-8000-000000000002']::uuid[],
  'playing', 10) is not null as fixture \gset

select is(public.claim_bot_step(pg_temp.r('BOTK01'), 10), 1, 'K4 这一版头一个认领：成功，本局第 1 次');
select is(public.claim_bot_step(pg_temp.r('BOTK01'), 10), null::int, 'K4 同一版第二枪：NULL（不再问模型）');
select is(public.claim_bot_step(pg_temp.r('BOTK01'), 9), null::int, 'K4 旧版本：NULL（不回退）');
select is(public.claim_bot_step(pg_temp.r('BOTK01'), 11), 2, 'K4 新版本（有人刚提交过）：认领得到，唤醒不丢');
-- 20 秒抢占只对**同一版**：迟到的旧版本请求要是也能抢，bot_step 回退到 10，11 就能被第二次认领
select is(public.claim_bot_step(pg_temp.r('BOTK01'), 10, now() + interval '21 seconds'), null::int,
  'K4 旧版本过了 20 秒也不许抢占（不回滚 bot_step）');
select is(public.claim_bot_step(pg_temp.r('BOTK01'), 11, now() + interval '19 seconds'), null::int,
  'K4 认领者还在 20 秒内：不抢');
select is(public.claim_bot_step(pg_temp.r('BOTK01'), 11, now() + interval '21 seconds'), 3,
  'K4 同版本认领超过 20 秒：可以抢占（认领者多半崩了），计数照加');
select is(public.claim_bot_step(gen_random_uuid(), 1), null::int, 'K4 房间不存在：NULL');

-- ================================================================ K3 榜单

insert into public.player_stats (user_id, stats) values
  ('b0b0b0b0-0000-4000-8000-000000000001', '{"games": 80, "wins": 70, "unoCaught": 9, "streakBest": 9}'),
  ('a1a1a1a1-0000-4000-8000-000000000001', '{"games": 60, "wins": 20, "unoCaught": 1, "streakBest": 2}')
on conflict (user_id) do update set stats = excluded.stats;

select is(
  (select count(*)::int
     from jsonb_each(public.leaderboards()) as b(board, v), jsonb_array_elements(b.v -> 'rows') as x(r)
    where x.r ->> 'userId' = 'b0b0b0b0-0000-4000-8000-000000000001'),
  0, 'K3 AI 不上任何一条榜（结算已经跳过，这是兜底）');
select is(
  (select count(*)::int
     from jsonb_each(public.leaderboards()) as b(board, v), jsonb_array_elements(b.v -> 'rows') as x(r)
    where x.r ->> 'userId' = 'a1a1a1a1-0000-4000-8000-000000000001'),
  3, 'K3 真人照常在三条榜上');

select * from finish();
rollback;
