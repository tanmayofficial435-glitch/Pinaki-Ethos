-- Pinaki Ethos transactional token ledger
-- Apply once in the Supabase SQL Editor for the project configured in Vercel.

create table if not exists public.pe_token_accounts (
  user_id text primary key,
  balance bigint not null default 0 check (balance >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.pe_token_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id text not null references public.pe_token_accounts(user_id) on delete cascade,
  delta bigint not null check (delta <> 0),
  balance_after bigint not null check (balance_after >= 0),
  reason text not null,
  feature text,
  reference_id text,
  idempotency_key text,
  description text not null default '',
  created_at timestamptz not null default now(),
  unique (user_id, idempotency_key)
);
create index if not exists pe_token_ledger_user_created_idx
  on public.pe_token_ledger(user_id, created_at desc);

create table if not exists public.pe_team_memberships (
  owner_id text not null,
  member_id text not null,
  created_at timestamptz not null default now(),
  primary key(owner_id,member_id),
  check(owner_id <> member_id)
);

create table if not exists public.pe_token_feature_costs (
  feature text primary key,
  cost integer not null check (cost >= 1),
  updated_at timestamptz not null default now()
);

insert into public.pe_token_feature_costs(feature,cost) values
 ('chat',1),('prism-magic',1),('social-media-studio',1),
 ('understand-project',1),('make-it-better',1),('presentation-coach',1),
 ('ai-design-generator',1),('campaign-studio',1),('design-assistant',1),('editor',1)
on conflict (feature) do nothing;

create or replace function public.pe_ensure_token_account(p_user_id text, p_initial_balance bigint default 0)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_balance bigint;
begin
  if p_user_id !~ '^user_[A-Za-z0-9_-]+$' then raise exception 'Invalid user'; end if;
  insert into pe_token_accounts(user_id,balance)
  values(p_user_id,greatest(0,coalesce(p_initial_balance,0)))
  on conflict(user_id) do nothing;
  select balance into v_balance from pe_token_accounts where user_id=p_user_id;
  return jsonb_build_object('balance',v_balance);
end $$;

create or replace function public.pe_get_token_account(p_user_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_balance bigint; v_ledger jsonb;
begin
  select balance into v_balance from pe_token_accounts where user_id=p_user_id;
  if v_balance is null then v_balance:=0; end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc),'[]'::jsonb)
    into v_ledger from (
      select id,delta,abs(delta) as amount,
        case when delta>0 then 'credit' else 'debit' end as type,
        balance_after as "balanceAfter",reason,feature,
        reference_id as "referenceId",description,created_at as "createdAt"
      from pe_token_ledger where user_id=p_user_id
      order by created_at desc limit 50
    ) x;
  return jsonb_build_object('balance',v_balance,'recentTransactions',v_ledger);
end $$;

create or replace function public.pe_get_token_costs()
returns jsonb language sql security definer set search_path=public as $$
  select jsonb_build_object(
    'costs',coalesce(jsonb_object_agg(feature,cost),'{}'::jsonb),
    'defaultCost',1,
    'aliases',jsonb_build_object(
      'presentation-coach-start','presentation-coach',
      'presentation-coach-outline','presentation-coach',
      'presentation-coach-delivery','presentation-coach',
      'presentation-coach-feedback','presentation-coach'
    )
  ) from pe_token_feature_costs;
$$;

create or replace function public.pe_reserve_tokens(p_user_id text,p_feature text,p_operation_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_cost integer; v_balance bigint; v_new bigint; v_key text;
begin
  if p_operation_id !~ '^[A-Za-z0-9_-]{12,100}$' then raise exception 'A valid token operation ID is required'; end if;
  v_key:='charge:'||p_operation_id;
  select cost into v_cost from pe_token_feature_costs
   where feature=case
     when p_feature like 'presentation-coach-%' then 'presentation-coach'
     when p_feature like 'ai-design-generator-%' then 'ai-design-generator'
     else p_feature end;
  if v_cost is null then raise exception 'Feature token cost is not configured'; end if;
  select balance into v_balance from pe_token_accounts where user_id=p_user_id for update;
  if v_balance is null then raise exception 'Token account is not initialized'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_user_id and idempotency_key=v_key) then
    raise exception 'This operation has already been processed';
  end if;
  if v_balance<v_cost then raise exception 'Not enough tokens'; end if;
  v_new:=v_balance-v_cost;
  update pe_token_accounts set balance=v_new,updated_at=now() where user_id=p_user_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,feature,reference_id,idempotency_key,description)
  values(p_user_id,-v_cost,v_new,'usage',p_feature,p_operation_id,v_key,p_feature||' usage');
  return jsonb_build_object('cost',v_cost,'balance',v_new,'operationId',p_operation_id);
end $$;

create or replace function public.pe_refund_tokens(p_user_id text,p_feature text,p_operation_id text,p_cost integer,p_description text default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_balance bigint; v_new bigint; v_key text;
begin
  v_key:='refund:'||p_operation_id;
  select balance into v_balance from pe_token_accounts where user_id=p_user_id for update;
  if v_balance is null then raise exception 'Token account is not initialized'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_user_id and idempotency_key=v_key) then
    return jsonb_build_object('refunded',false,'duplicate',true,'balance',v_balance);
  end if;
  if p_cost<1 then raise exception 'Invalid refund amount'; end if;
  v_new:=v_balance+p_cost;
  update pe_token_accounts set balance=v_new,updated_at=now() where user_id=p_user_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,feature,reference_id,idempotency_key,description)
  values(p_user_id,p_cost,v_new,'refund',p_feature,p_operation_id,v_key,coalesce(p_description,'Refund for failed operation'));
  return jsonb_build_object('refunded',true,'balance',v_new);
end $$;

create or replace function public.pe_credit_purchase(p_user_id text,p_tokens bigint,p_request_id text,p_description text default 'Verified token purchase')
returns jsonb language plpgsql security definer set search_path=public as $
declare v_balance bigint; v_new bigint; v_key text;
begin
  if p_user_id !~ '^user_[A-Za-z0-9_-]+(p_user_id text,p_delta bigint,p_reason text,p_description text default '')
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_balance bigint; v_new bigint; v_ref text;
begin
  if p_user_id !~ '^user_[A-Za-z0-9_-]+$' or p_delta=0 or abs(p_delta)>10000000 then raise exception 'Invalid token adjustment'; end if;
  insert into pe_token_accounts(user_id,balance) values(p_user_id,0) on conflict(user_id) do nothing;
  select balance into v_balance from pe_token_accounts where user_id=p_user_id for update;
  v_new:=v_balance+p_delta;
  if v_new<0 then raise exception 'Adjustment would make the balance negative'; end if;
  v_ref:='admin-'||gen_random_uuid()::text;
  update pe_token_accounts set balance=v_new,updated_at=now() where user_id=p_user_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_user_id,p_delta,v_new,coalesce(nullif(p_reason,''),'admin_adjustment'),v_ref,v_ref,coalesce(p_description,'Management token adjustment'));
  return jsonb_build_object('balance',v_new,'referenceId',v_ref);
end $$;

create or replace function public.pe_admin_link_team_member(p_owner_id text,p_member_id text)
returns jsonb language plpgsql security definer set search_path=public as $
begin
  if p_owner_id !~ '^user_[A-Za-z0-9_-]+
returns jsonb language plpgsql security definer set search_path=public as $$
begin
  if p_feature !~ '^[a-z0-9-]{2,80}$' or p_cost<1 or p_cost>100000 then raise exception 'Invalid feature cost'; end if;
  insert into pe_token_feature_costs(feature,cost,updated_at) values(p_feature,p_cost,now())
  on conflict(feature) do update set cost=excluded.cost,updated_at=now();
  return jsonb_build_object('feature',p_feature,'cost',p_cost);
end $$;

create or replace function public.pe_allocate_team_tokens(p_owner_id text,p_member_id text,p_amount bigint,p_allocation_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_owner bigint; v_member bigint; v_new_owner bigint; v_new_member bigint;
begin
  if p_owner_id=p_member_id or p_amount<1 or p_amount>1000000 or p_allocation_id !~ '^[A-Za-z0-9_-]{12,100}
  insert into pe_token_accounts(user_id,balance) values(p_member_id,0) on conflict(user_id) do nothing;
  select balance into v_owner from pe_token_accounts where user_id=p_owner_id for update;
  select balance into v_member from pe_token_accounts where user_id=p_member_id for update;
  if v_owner is null then raise exception 'Owner token account is not initialized'; end if;
  if v_owner<p_amount then raise exception 'Not enough tokens to allocate'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_owner_id and idempotency_key='allocation-out:'||p_allocation_id) then
    raise exception 'This allocation has already been processed';
  end if;
  v_new_owner:=v_owner-p_amount; v_new_member:=v_member+p_amount;
  update pe_token_accounts set balance=v_new_owner,updated_at=now() where user_id=p_owner_id;
  update pe_token_accounts set balance=v_new_member,updated_at=now() where user_id=p_member_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_owner_id,-p_amount,v_new_owner,'team_allocation','to:'||p_member_id,'allocation-out:'||p_allocation_id,'Tokens allocated to team member');
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_member_id,p_amount,v_new_member,'team_allocation','from:'||p_owner_id,'allocation-in:'||p_allocation_id,'Tokens received from team owner');
  return jsonb_build_object('ownerBalance',v_new_owner,'memberBalance',v_new_member);
end $$;

revoke all on function public.pe_ensure_token_account(text,bigint) from public,anon,authenticated;
revoke all on function public.pe_get_token_account(text) from public,anon,authenticated;
revoke all on function public.pe_get_token_costs() from public,anon,authenticated;
revoke all on function public.pe_reserve_tokens(text,text,text) from public,anon,authenticated;
revoke all on function public.pe_refund_tokens(text,text,text,integer,text) from public,anon,authenticated;
revoke all on function public.pe_admin_adjust_tokens(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_credit_purchase(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_set_token_cost(text,integer) from public,anon,authenticated;
revoke all on function public.pe_admin_link_team_member(text,text) from public,anon,authenticated;
revoke all on function public.pe_allocate_team_tokens(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.pe_ensure_token_account(text,bigint) to service_role;
grant execute on function public.pe_get_token_account(text) to service_role;
grant execute on function public.pe_get_token_costs() to service_role;
grant execute on function public.pe_reserve_tokens(text,text,text) to service_role;
grant execute on function public.pe_refund_tokens(text,text,text,integer,text) to service_role;
grant execute on function public.pe_admin_adjust_tokens(text,bigint,text,text) to service_role;
grant execute on function public.pe_credit_purchase(text,bigint,text,text) to service_role;
grant execute on function public.pe_set_token_cost(text,integer) to service_role;
grant execute on function public.pe_admin_link_team_member(text,text) to service_role;
grant execute on function public.pe_allocate_team_tokens(text,text,bigint,text) to service_role;
 then raise exception 'Invalid allocation'; end if;
  if not exists(select 1 from pe_team_memberships where owner_id=p_owner_id and member_id=p_member_id) then
    raise exception 'This account is not an authorised member of your team';
  end if;
  insert into pe_token_accounts(user_id,balance) values(p_member_id,0) on conflict(user_id) do nothing;
  select balance into v_owner from pe_token_accounts where user_id=p_owner_id for update;
  select balance into v_member from pe_token_accounts where user_id=p_member_id for update;
  if v_owner is null then raise exception 'Owner token account is not initialized'; end if;
  if v_owner<p_amount then raise exception 'Not enough tokens to allocate'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_owner_id and idempotency_key='allocation-out:'||p_allocation_id) then
    raise exception 'This allocation has already been processed';
  end if;
  v_new_owner:=v_owner-p_amount; v_new_member:=v_member+p_amount;
  update pe_token_accounts set balance=v_new_owner,updated_at=now() where user_id=p_owner_id;
  update pe_token_accounts set balance=v_new_member,updated_at=now() where user_id=p_member_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_owner_id,-p_amount,v_new_owner,'team_allocation','to:'||p_member_id,'allocation-out:'||p_allocation_id,'Tokens allocated to team member');
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_member_id,p_amount,v_new_member,'team_allocation','from:'||p_owner_id,'allocation-in:'||p_allocation_id,'Tokens received from team owner');
  return jsonb_build_object('ownerBalance',v_new_owner,'memberBalance',v_new_member);
end $$;

revoke all on function public.pe_ensure_token_account(text,bigint) from public,anon,authenticated;
revoke all on function public.pe_get_token_account(text) from public,anon,authenticated;
revoke all on function public.pe_get_token_costs() from public,anon,authenticated;
revoke all on function public.pe_reserve_tokens(text,text,text) from public,anon,authenticated;
revoke all on function public.pe_refund_tokens(text,text,text,integer,text) from public,anon,authenticated;
revoke all on function public.pe_admin_adjust_tokens(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_set_token_cost(text,integer) from public,anon,authenticated;
revoke all on function public.pe_allocate_team_tokens(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.pe_ensure_token_account(text,bigint) to service_role;
grant execute on function public.pe_get_token_account(text) to service_role;
grant execute on function public.pe_get_token_costs() to service_role;
grant execute on function public.pe_reserve_tokens(text,text,text) to service_role;
grant execute on function public.pe_refund_tokens(text,text,text,integer,text) to service_role;
grant execute on function public.pe_admin_adjust_tokens(text,bigint,text,text) to service_role;
grant execute on function public.pe_set_token_cost(text,integer) to service_role;
grant execute on function public.pe_allocate_team_tokens(text,text,bigint,text) to service_role;
 or p_member_id !~ '^user_[A-Za-z0-9_-]+
returns jsonb language plpgsql security definer set search_path=public as $$
begin
  if p_feature !~ '^[a-z0-9-]{2,80}$' or p_cost<1 or p_cost>100000 then raise exception 'Invalid feature cost'; end if;
  insert into pe_token_feature_costs(feature,cost,updated_at) values(p_feature,p_cost,now())
  on conflict(feature) do update set cost=excluded.cost,updated_at=now();
  return jsonb_build_object('feature',p_feature,'cost',p_cost);
end $$;

create or replace function public.pe_allocate_team_tokens(p_owner_id text,p_member_id text,p_amount bigint,p_allocation_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_owner bigint; v_member bigint; v_new_owner bigint; v_new_member bigint;
begin
  if p_owner_id=p_member_id or p_amount<1 or p_amount>1000000 or p_allocation_id !~ '^[A-Za-z0-9_-]{12,100}
  insert into pe_token_accounts(user_id,balance) values(p_member_id,0) on conflict(user_id) do nothing;
  select balance into v_owner from pe_token_accounts where user_id=p_owner_id for update;
  select balance into v_member from pe_token_accounts where user_id=p_member_id for update;
  if v_owner is null then raise exception 'Owner token account is not initialized'; end if;
  if v_owner<p_amount then raise exception 'Not enough tokens to allocate'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_owner_id and idempotency_key='allocation-out:'||p_allocation_id) then
    raise exception 'This allocation has already been processed';
  end if;
  v_new_owner:=v_owner-p_amount; v_new_member:=v_member+p_amount;
  update pe_token_accounts set balance=v_new_owner,updated_at=now() where user_id=p_owner_id;
  update pe_token_accounts set balance=v_new_member,updated_at=now() where user_id=p_member_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_owner_id,-p_amount,v_new_owner,'team_allocation','to:'||p_member_id,'allocation-out:'||p_allocation_id,'Tokens allocated to team member');
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_member_id,p_amount,v_new_member,'team_allocation','from:'||p_owner_id,'allocation-in:'||p_allocation_id,'Tokens received from team owner');
  return jsonb_build_object('ownerBalance',v_new_owner,'memberBalance',v_new_member);
end $$;

revoke all on function public.pe_ensure_token_account(text,bigint) from public,anon,authenticated;
revoke all on function public.pe_get_token_account(text) from public,anon,authenticated;
revoke all on function public.pe_get_token_costs() from public,anon,authenticated;
revoke all on function public.pe_reserve_tokens(text,text,text) from public,anon,authenticated;
revoke all on function public.pe_refund_tokens(text,text,text,integer,text) from public,anon,authenticated;
revoke all on function public.pe_admin_adjust_tokens(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_set_token_cost(text,integer) from public,anon,authenticated;
revoke all on function public.pe_allocate_team_tokens(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.pe_ensure_token_account(text,bigint) to service_role;
grant execute on function public.pe_get_token_account(text) to service_role;
grant execute on function public.pe_get_token_costs() to service_role;
grant execute on function public.pe_reserve_tokens(text,text,text) to service_role;
grant execute on function public.pe_refund_tokens(text,text,text,integer,text) to service_role;
grant execute on function public.pe_admin_adjust_tokens(text,bigint,text,text) to service_role;
grant execute on function public.pe_set_token_cost(text,integer) to service_role;
grant execute on function public.pe_allocate_team_tokens(text,text,bigint,text) to service_role;
 then raise exception 'Invalid allocation'; end if;
  if not exists(select 1 from pe_team_memberships where owner_id=p_owner_id and member_id=p_member_id) then
    raise exception 'This account is not an authorised member of your team';
  end if;
  insert into pe_token_accounts(user_id,balance) values(p_member_id,0) on conflict(user_id) do nothing;
  select balance into v_owner from pe_token_accounts where user_id=p_owner_id for update;
  select balance into v_member from pe_token_accounts where user_id=p_member_id for update;
  if v_owner is null then raise exception 'Owner token account is not initialized'; end if;
  if v_owner<p_amount then raise exception 'Not enough tokens to allocate'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_owner_id and idempotency_key='allocation-out:'||p_allocation_id) then
    raise exception 'This allocation has already been processed';
  end if;
  v_new_owner:=v_owner-p_amount; v_new_member:=v_member+p_amount;
  update pe_token_accounts set balance=v_new_owner,updated_at=now() where user_id=p_owner_id;
  update pe_token_accounts set balance=v_new_member,updated_at=now() where user_id=p_member_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_owner_id,-p_amount,v_new_owner,'team_allocation','to:'||p_member_id,'allocation-out:'||p_allocation_id,'Tokens allocated to team member');
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_member_id,p_amount,v_new_member,'team_allocation','from:'||p_owner_id,'allocation-in:'||p_allocation_id,'Tokens received from team owner');
  return jsonb_build_object('ownerBalance',v_new_owner,'memberBalance',v_new_member);
end $$;

revoke all on function public.pe_ensure_token_account(text,bigint) from public,anon,authenticated;
revoke all on function public.pe_get_token_account(text) from public,anon,authenticated;
revoke all on function public.pe_get_token_costs() from public,anon,authenticated;
revoke all on function public.pe_reserve_tokens(text,text,text) from public,anon,authenticated;
revoke all on function public.pe_refund_tokens(text,text,text,integer,text) from public,anon,authenticated;
revoke all on function public.pe_admin_adjust_tokens(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_set_token_cost(text,integer) from public,anon,authenticated;
revoke all on function public.pe_allocate_team_tokens(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.pe_ensure_token_account(text,bigint) to service_role;
grant execute on function public.pe_get_token_account(text) to service_role;
grant execute on function public.pe_get_token_costs() to service_role;
grant execute on function public.pe_reserve_tokens(text,text,text) to service_role;
grant execute on function public.pe_refund_tokens(text,text,text,integer,text) to service_role;
grant execute on function public.pe_admin_adjust_tokens(text,bigint,text,text) to service_role;
grant execute on function public.pe_set_token_cost(text,integer) to service_role;
grant execute on function public.pe_allocate_team_tokens(text,text,bigint,text) to service_role;
 or p_owner_id=p_member_id then
    raise exception 'Invalid team member';
  end if;
  insert into pe_team_memberships(owner_id,member_id) values(p_owner_id,p_member_id)
  on conflict(owner_id,member_id) do nothing;
  return jsonb_build_object('linked',true);
end $;

create or replace function public.pe_set_token_cost(p_feature text,p_cost integer)
returns jsonb language plpgsql security definer set search_path=public as $$
begin
  if p_feature !~ '^[a-z0-9-]{2,80}$' or p_cost<1 or p_cost>100000 then raise exception 'Invalid feature cost'; end if;
  insert into pe_token_feature_costs(feature,cost,updated_at) values(p_feature,p_cost,now())
  on conflict(feature) do update set cost=excluded.cost,updated_at=now();
  return jsonb_build_object('feature',p_feature,'cost',p_cost);
end $$;

create or replace function public.pe_allocate_team_tokens(p_owner_id text,p_member_id text,p_amount bigint,p_allocation_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_owner bigint; v_member bigint; v_new_owner bigint; v_new_member bigint;
begin
  if p_owner_id=p_member_id or p_amount<1 or p_amount>1000000 or p_allocation_id !~ '^[A-Za-z0-9_-]{12,100}
  insert into pe_token_accounts(user_id,balance) values(p_member_id,0) on conflict(user_id) do nothing;
  select balance into v_owner from pe_token_accounts where user_id=p_owner_id for update;
  select balance into v_member from pe_token_accounts where user_id=p_member_id for update;
  if v_owner is null then raise exception 'Owner token account is not initialized'; end if;
  if v_owner<p_amount then raise exception 'Not enough tokens to allocate'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_owner_id and idempotency_key='allocation-out:'||p_allocation_id) then
    raise exception 'This allocation has already been processed';
  end if;
  v_new_owner:=v_owner-p_amount; v_new_member:=v_member+p_amount;
  update pe_token_accounts set balance=v_new_owner,updated_at=now() where user_id=p_owner_id;
  update pe_token_accounts set balance=v_new_member,updated_at=now() where user_id=p_member_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_owner_id,-p_amount,v_new_owner,'team_allocation','to:'||p_member_id,'allocation-out:'||p_allocation_id,'Tokens allocated to team member');
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_member_id,p_amount,v_new_member,'team_allocation','from:'||p_owner_id,'allocation-in:'||p_allocation_id,'Tokens received from team owner');
  return jsonb_build_object('ownerBalance',v_new_owner,'memberBalance',v_new_member);
end $$;

revoke all on function public.pe_ensure_token_account(text,bigint) from public,anon,authenticated;
revoke all on function public.pe_get_token_account(text) from public,anon,authenticated;
revoke all on function public.pe_get_token_costs() from public,anon,authenticated;
revoke all on function public.pe_reserve_tokens(text,text,text) from public,anon,authenticated;
revoke all on function public.pe_refund_tokens(text,text,text,integer,text) from public,anon,authenticated;
revoke all on function public.pe_admin_adjust_tokens(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_set_token_cost(text,integer) from public,anon,authenticated;
revoke all on function public.pe_allocate_team_tokens(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.pe_ensure_token_account(text,bigint) to service_role;
grant execute on function public.pe_get_token_account(text) to service_role;
grant execute on function public.pe_get_token_costs() to service_role;
grant execute on function public.pe_reserve_tokens(text,text,text) to service_role;
grant execute on function public.pe_refund_tokens(text,text,text,integer,text) to service_role;
grant execute on function public.pe_admin_adjust_tokens(text,bigint,text,text) to service_role;
grant execute on function public.pe_set_token_cost(text,integer) to service_role;
grant execute on function public.pe_allocate_team_tokens(text,text,bigint,text) to service_role;
 then raise exception 'Invalid allocation'; end if;
  if not exists(select 1 from pe_team_memberships where owner_id=p_owner_id and member_id=p_member_id) then
    raise exception 'This account is not an authorised member of your team';
  end if;
  insert into pe_token_accounts(user_id,balance) values(p_member_id,0) on conflict(user_id) do nothing;
  select balance into v_owner from pe_token_accounts where user_id=p_owner_id for update;
  select balance into v_member from pe_token_accounts where user_id=p_member_id for update;
  if v_owner is null then raise exception 'Owner token account is not initialized'; end if;
  if v_owner<p_amount then raise exception 'Not enough tokens to allocate'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_owner_id and idempotency_key='allocation-out:'||p_allocation_id) then
    raise exception 'This allocation has already been processed';
  end if;
  v_new_owner:=v_owner-p_amount; v_new_member:=v_member+p_amount;
  update pe_token_accounts set balance=v_new_owner,updated_at=now() where user_id=p_owner_id;
  update pe_token_accounts set balance=v_new_member,updated_at=now() where user_id=p_member_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_owner_id,-p_amount,v_new_owner,'team_allocation','to:'||p_member_id,'allocation-out:'||p_allocation_id,'Tokens allocated to team member');
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_member_id,p_amount,v_new_member,'team_allocation','from:'||p_owner_id,'allocation-in:'||p_allocation_id,'Tokens received from team owner');
  return jsonb_build_object('ownerBalance',v_new_owner,'memberBalance',v_new_member);
end $$;

revoke all on function public.pe_ensure_token_account(text,bigint) from public,anon,authenticated;
revoke all on function public.pe_get_token_account(text) from public,anon,authenticated;
revoke all on function public.pe_get_token_costs() from public,anon,authenticated;
revoke all on function public.pe_reserve_tokens(text,text,text) from public,anon,authenticated;
revoke all on function public.pe_refund_tokens(text,text,text,integer,text) from public,anon,authenticated;
revoke all on function public.pe_admin_adjust_tokens(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_set_token_cost(text,integer) from public,anon,authenticated;
revoke all on function public.pe_allocate_team_tokens(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.pe_ensure_token_account(text,bigint) to service_role;
grant execute on function public.pe_get_token_account(text) to service_role;
grant execute on function public.pe_get_token_costs() to service_role;
grant execute on function public.pe_reserve_tokens(text,text,text) to service_role;
grant execute on function public.pe_refund_tokens(text,text,text,integer,text) to service_role;
grant execute on function public.pe_admin_adjust_tokens(text,bigint,text,text) to service_role;
grant execute on function public.pe_set_token_cost(text,integer) to service_role;
grant execute on function public.pe_allocate_team_tokens(text,text,bigint,text) to service_role;
 or p_tokens<1 or p_tokens>1000000 or p_request_id !~ '^PE-[A-F0-9]{14}(p_user_id text,p_delta bigint,p_reason text,p_description text default '')
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_balance bigint; v_new bigint; v_ref text;
begin
  if p_user_id !~ '^user_[A-Za-z0-9_-]+$' or p_delta=0 or abs(p_delta)>10000000 then raise exception 'Invalid token adjustment'; end if;
  insert into pe_token_accounts(user_id,balance) values(p_user_id,0) on conflict(user_id) do nothing;
  select balance into v_balance from pe_token_accounts where user_id=p_user_id for update;
  v_new:=v_balance+p_delta;
  if v_new<0 then raise exception 'Adjustment would make the balance negative'; end if;
  v_ref:='admin-'||gen_random_uuid()::text;
  update pe_token_accounts set balance=v_new,updated_at=now() where user_id=p_user_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_user_id,p_delta,v_new,coalesce(nullif(p_reason,''),'admin_adjustment'),v_ref,v_ref,coalesce(p_description,'Management token adjustment'));
  return jsonb_build_object('balance',v_new,'referenceId',v_ref);
end $$;

create or replace function public.pe_admin_link_team_member(p_owner_id text,p_member_id text)
returns jsonb language plpgsql security definer set search_path=public as $
begin
  if p_owner_id !~ '^user_[A-Za-z0-9_-]+
returns jsonb language plpgsql security definer set search_path=public as $$
begin
  if p_feature !~ '^[a-z0-9-]{2,80}$' or p_cost<1 or p_cost>100000 then raise exception 'Invalid feature cost'; end if;
  insert into pe_token_feature_costs(feature,cost,updated_at) values(p_feature,p_cost,now())
  on conflict(feature) do update set cost=excluded.cost,updated_at=now();
  return jsonb_build_object('feature',p_feature,'cost',p_cost);
end $$;

create or replace function public.pe_allocate_team_tokens(p_owner_id text,p_member_id text,p_amount bigint,p_allocation_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_owner bigint; v_member bigint; v_new_owner bigint; v_new_member bigint;
begin
  if p_owner_id=p_member_id or p_amount<1 or p_amount>1000000 or p_allocation_id !~ '^[A-Za-z0-9_-]{12,100}
  insert into pe_token_accounts(user_id,balance) values(p_member_id,0) on conflict(user_id) do nothing;
  select balance into v_owner from pe_token_accounts where user_id=p_owner_id for update;
  select balance into v_member from pe_token_accounts where user_id=p_member_id for update;
  if v_owner is null then raise exception 'Owner token account is not initialized'; end if;
  if v_owner<p_amount then raise exception 'Not enough tokens to allocate'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_owner_id and idempotency_key='allocation-out:'||p_allocation_id) then
    raise exception 'This allocation has already been processed';
  end if;
  v_new_owner:=v_owner-p_amount; v_new_member:=v_member+p_amount;
  update pe_token_accounts set balance=v_new_owner,updated_at=now() where user_id=p_owner_id;
  update pe_token_accounts set balance=v_new_member,updated_at=now() where user_id=p_member_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_owner_id,-p_amount,v_new_owner,'team_allocation','to:'||p_member_id,'allocation-out:'||p_allocation_id,'Tokens allocated to team member');
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_member_id,p_amount,v_new_member,'team_allocation','from:'||p_owner_id,'allocation-in:'||p_allocation_id,'Tokens received from team owner');
  return jsonb_build_object('ownerBalance',v_new_owner,'memberBalance',v_new_member);
end $$;

revoke all on function public.pe_ensure_token_account(text,bigint) from public,anon,authenticated;
revoke all on function public.pe_get_token_account(text) from public,anon,authenticated;
revoke all on function public.pe_get_token_costs() from public,anon,authenticated;
revoke all on function public.pe_reserve_tokens(text,text,text) from public,anon,authenticated;
revoke all on function public.pe_refund_tokens(text,text,text,integer,text) from public,anon,authenticated;
revoke all on function public.pe_admin_adjust_tokens(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_set_token_cost(text,integer) from public,anon,authenticated;
revoke all on function public.pe_admin_link_team_member(text,text) from public,anon,authenticated;
revoke all on function public.pe_allocate_team_tokens(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.pe_ensure_token_account(text,bigint) to service_role;
grant execute on function public.pe_get_token_account(text) to service_role;
grant execute on function public.pe_get_token_costs() to service_role;
grant execute on function public.pe_reserve_tokens(text,text,text) to service_role;
grant execute on function public.pe_refund_tokens(text,text,text,integer,text) to service_role;
grant execute on function public.pe_admin_adjust_tokens(text,bigint,text,text) to service_role;
grant execute on function public.pe_set_token_cost(text,integer) to service_role;
grant execute on function public.pe_admin_link_team_member(text,text) to service_role;
grant execute on function public.pe_allocate_team_tokens(text,text,bigint,text) to service_role;
 then raise exception 'Invalid allocation'; end if;
  if not exists(select 1 from pe_team_memberships where owner_id=p_owner_id and member_id=p_member_id) then
    raise exception 'This account is not an authorised member of your team';
  end if;
  insert into pe_token_accounts(user_id,balance) values(p_member_id,0) on conflict(user_id) do nothing;
  select balance into v_owner from pe_token_accounts where user_id=p_owner_id for update;
  select balance into v_member from pe_token_accounts where user_id=p_member_id for update;
  if v_owner is null then raise exception 'Owner token account is not initialized'; end if;
  if v_owner<p_amount then raise exception 'Not enough tokens to allocate'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_owner_id and idempotency_key='allocation-out:'||p_allocation_id) then
    raise exception 'This allocation has already been processed';
  end if;
  v_new_owner:=v_owner-p_amount; v_new_member:=v_member+p_amount;
  update pe_token_accounts set balance=v_new_owner,updated_at=now() where user_id=p_owner_id;
  update pe_token_accounts set balance=v_new_member,updated_at=now() where user_id=p_member_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_owner_id,-p_amount,v_new_owner,'team_allocation','to:'||p_member_id,'allocation-out:'||p_allocation_id,'Tokens allocated to team member');
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_member_id,p_amount,v_new_member,'team_allocation','from:'||p_owner_id,'allocation-in:'||p_allocation_id,'Tokens received from team owner');
  return jsonb_build_object('ownerBalance',v_new_owner,'memberBalance',v_new_member);
end $$;

revoke all on function public.pe_ensure_token_account(text,bigint) from public,anon,authenticated;
revoke all on function public.pe_get_token_account(text) from public,anon,authenticated;
revoke all on function public.pe_get_token_costs() from public,anon,authenticated;
revoke all on function public.pe_reserve_tokens(text,text,text) from public,anon,authenticated;
revoke all on function public.pe_refund_tokens(text,text,text,integer,text) from public,anon,authenticated;
revoke all on function public.pe_admin_adjust_tokens(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_set_token_cost(text,integer) from public,anon,authenticated;
revoke all on function public.pe_allocate_team_tokens(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.pe_ensure_token_account(text,bigint) to service_role;
grant execute on function public.pe_get_token_account(text) to service_role;
grant execute on function public.pe_get_token_costs() to service_role;
grant execute on function public.pe_reserve_tokens(text,text,text) to service_role;
grant execute on function public.pe_refund_tokens(text,text,text,integer,text) to service_role;
grant execute on function public.pe_admin_adjust_tokens(text,bigint,text,text) to service_role;
grant execute on function public.pe_set_token_cost(text,integer) to service_role;
grant execute on function public.pe_allocate_team_tokens(text,text,bigint,text) to service_role;
 or p_member_id !~ '^user_[A-Za-z0-9_-]+
returns jsonb language plpgsql security definer set search_path=public as $$
begin
  if p_feature !~ '^[a-z0-9-]{2,80}$' or p_cost<1 or p_cost>100000 then raise exception 'Invalid feature cost'; end if;
  insert into pe_token_feature_costs(feature,cost,updated_at) values(p_feature,p_cost,now())
  on conflict(feature) do update set cost=excluded.cost,updated_at=now();
  return jsonb_build_object('feature',p_feature,'cost',p_cost);
end $$;

create or replace function public.pe_allocate_team_tokens(p_owner_id text,p_member_id text,p_amount bigint,p_allocation_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_owner bigint; v_member bigint; v_new_owner bigint; v_new_member bigint;
begin
  if p_owner_id=p_member_id or p_amount<1 or p_amount>1000000 or p_allocation_id !~ '^[A-Za-z0-9_-]{12,100}
  insert into pe_token_accounts(user_id,balance) values(p_member_id,0) on conflict(user_id) do nothing;
  select balance into v_owner from pe_token_accounts where user_id=p_owner_id for update;
  select balance into v_member from pe_token_accounts where user_id=p_member_id for update;
  if v_owner is null then raise exception 'Owner token account is not initialized'; end if;
  if v_owner<p_amount then raise exception 'Not enough tokens to allocate'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_owner_id and idempotency_key='allocation-out:'||p_allocation_id) then
    raise exception 'This allocation has already been processed';
  end if;
  v_new_owner:=v_owner-p_amount; v_new_member:=v_member+p_amount;
  update pe_token_accounts set balance=v_new_owner,updated_at=now() where user_id=p_owner_id;
  update pe_token_accounts set balance=v_new_member,updated_at=now() where user_id=p_member_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_owner_id,-p_amount,v_new_owner,'team_allocation','to:'||p_member_id,'allocation-out:'||p_allocation_id,'Tokens allocated to team member');
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_member_id,p_amount,v_new_member,'team_allocation','from:'||p_owner_id,'allocation-in:'||p_allocation_id,'Tokens received from team owner');
  return jsonb_build_object('ownerBalance',v_new_owner,'memberBalance',v_new_member);
end $$;

revoke all on function public.pe_ensure_token_account(text,bigint) from public,anon,authenticated;
revoke all on function public.pe_get_token_account(text) from public,anon,authenticated;
revoke all on function public.pe_get_token_costs() from public,anon,authenticated;
revoke all on function public.pe_reserve_tokens(text,text,text) from public,anon,authenticated;
revoke all on function public.pe_refund_tokens(text,text,text,integer,text) from public,anon,authenticated;
revoke all on function public.pe_admin_adjust_tokens(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_set_token_cost(text,integer) from public,anon,authenticated;
revoke all on function public.pe_allocate_team_tokens(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.pe_ensure_token_account(text,bigint) to service_role;
grant execute on function public.pe_get_token_account(text) to service_role;
grant execute on function public.pe_get_token_costs() to service_role;
grant execute on function public.pe_reserve_tokens(text,text,text) to service_role;
grant execute on function public.pe_refund_tokens(text,text,text,integer,text) to service_role;
grant execute on function public.pe_admin_adjust_tokens(text,bigint,text,text) to service_role;
grant execute on function public.pe_set_token_cost(text,integer) to service_role;
grant execute on function public.pe_allocate_team_tokens(text,text,bigint,text) to service_role;
 then raise exception 'Invalid allocation'; end if;
  if not exists(select 1 from pe_team_memberships where owner_id=p_owner_id and member_id=p_member_id) then
    raise exception 'This account is not an authorised member of your team';
  end if;
  insert into pe_token_accounts(user_id,balance) values(p_member_id,0) on conflict(user_id) do nothing;
  select balance into v_owner from pe_token_accounts where user_id=p_owner_id for update;
  select balance into v_member from pe_token_accounts where user_id=p_member_id for update;
  if v_owner is null then raise exception 'Owner token account is not initialized'; end if;
  if v_owner<p_amount then raise exception 'Not enough tokens to allocate'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_owner_id and idempotency_key='allocation-out:'||p_allocation_id) then
    raise exception 'This allocation has already been processed';
  end if;
  v_new_owner:=v_owner-p_amount; v_new_member:=v_member+p_amount;
  update pe_token_accounts set balance=v_new_owner,updated_at=now() where user_id=p_owner_id;
  update pe_token_accounts set balance=v_new_member,updated_at=now() where user_id=p_member_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_owner_id,-p_amount,v_new_owner,'team_allocation','to:'||p_member_id,'allocation-out:'||p_allocation_id,'Tokens allocated to team member');
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_member_id,p_amount,v_new_member,'team_allocation','from:'||p_owner_id,'allocation-in:'||p_allocation_id,'Tokens received from team owner');
  return jsonb_build_object('ownerBalance',v_new_owner,'memberBalance',v_new_member);
end $$;

revoke all on function public.pe_ensure_token_account(text,bigint) from public,anon,authenticated;
revoke all on function public.pe_get_token_account(text) from public,anon,authenticated;
revoke all on function public.pe_get_token_costs() from public,anon,authenticated;
revoke all on function public.pe_reserve_tokens(text,text,text) from public,anon,authenticated;
revoke all on function public.pe_refund_tokens(text,text,text,integer,text) from public,anon,authenticated;
revoke all on function public.pe_admin_adjust_tokens(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_set_token_cost(text,integer) from public,anon,authenticated;
revoke all on function public.pe_allocate_team_tokens(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.pe_ensure_token_account(text,bigint) to service_role;
grant execute on function public.pe_get_token_account(text) to service_role;
grant execute on function public.pe_get_token_costs() to service_role;
grant execute on function public.pe_reserve_tokens(text,text,text) to service_role;
grant execute on function public.pe_refund_tokens(text,text,text,integer,text) to service_role;
grant execute on function public.pe_admin_adjust_tokens(text,bigint,text,text) to service_role;
grant execute on function public.pe_set_token_cost(text,integer) to service_role;
grant execute on function public.pe_allocate_team_tokens(text,text,bigint,text) to service_role;
 or p_owner_id=p_member_id then
    raise exception 'Invalid team member';
  end if;
  insert into pe_team_memberships(owner_id,member_id) values(p_owner_id,p_member_id)
  on conflict(owner_id,member_id) do nothing;
  return jsonb_build_object('linked',true);
end $;

create or replace function public.pe_set_token_cost(p_feature text,p_cost integer)
returns jsonb language plpgsql security definer set search_path=public as $$
begin
  if p_feature !~ '^[a-z0-9-]{2,80}$' or p_cost<1 or p_cost>100000 then raise exception 'Invalid feature cost'; end if;
  insert into pe_token_feature_costs(feature,cost,updated_at) values(p_feature,p_cost,now())
  on conflict(feature) do update set cost=excluded.cost,updated_at=now();
  return jsonb_build_object('feature',p_feature,'cost',p_cost);
end $$;

create or replace function public.pe_allocate_team_tokens(p_owner_id text,p_member_id text,p_amount bigint,p_allocation_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_owner bigint; v_member bigint; v_new_owner bigint; v_new_member bigint;
begin
  if p_owner_id=p_member_id or p_amount<1 or p_amount>1000000 or p_allocation_id !~ '^[A-Za-z0-9_-]{12,100}
  insert into pe_token_accounts(user_id,balance) values(p_member_id,0) on conflict(user_id) do nothing;
  select balance into v_owner from pe_token_accounts where user_id=p_owner_id for update;
  select balance into v_member from pe_token_accounts where user_id=p_member_id for update;
  if v_owner is null then raise exception 'Owner token account is not initialized'; end if;
  if v_owner<p_amount then raise exception 'Not enough tokens to allocate'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_owner_id and idempotency_key='allocation-out:'||p_allocation_id) then
    raise exception 'This allocation has already been processed';
  end if;
  v_new_owner:=v_owner-p_amount; v_new_member:=v_member+p_amount;
  update pe_token_accounts set balance=v_new_owner,updated_at=now() where user_id=p_owner_id;
  update pe_token_accounts set balance=v_new_member,updated_at=now() where user_id=p_member_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_owner_id,-p_amount,v_new_owner,'team_allocation','to:'||p_member_id,'allocation-out:'||p_allocation_id,'Tokens allocated to team member');
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_member_id,p_amount,v_new_member,'team_allocation','from:'||p_owner_id,'allocation-in:'||p_allocation_id,'Tokens received from team owner');
  return jsonb_build_object('ownerBalance',v_new_owner,'memberBalance',v_new_member);
end $$;

revoke all on function public.pe_ensure_token_account(text,bigint) from public,anon,authenticated;
revoke all on function public.pe_get_token_account(text) from public,anon,authenticated;
revoke all on function public.pe_get_token_costs() from public,anon,authenticated;
revoke all on function public.pe_reserve_tokens(text,text,text) from public,anon,authenticated;
revoke all on function public.pe_refund_tokens(text,text,text,integer,text) from public,anon,authenticated;
revoke all on function public.pe_admin_adjust_tokens(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_set_token_cost(text,integer) from public,anon,authenticated;
revoke all on function public.pe_allocate_team_tokens(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.pe_ensure_token_account(text,bigint) to service_role;
grant execute on function public.pe_get_token_account(text) to service_role;
grant execute on function public.pe_get_token_costs() to service_role;
grant execute on function public.pe_reserve_tokens(text,text,text) to service_role;
grant execute on function public.pe_refund_tokens(text,text,text,integer,text) to service_role;
grant execute on function public.pe_admin_adjust_tokens(text,bigint,text,text) to service_role;
grant execute on function public.pe_set_token_cost(text,integer) to service_role;
grant execute on function public.pe_allocate_team_tokens(text,text,bigint,text) to service_role;
 then raise exception 'Invalid allocation'; end if;
  if not exists(select 1 from pe_team_memberships where owner_id=p_owner_id and member_id=p_member_id) then
    raise exception 'This account is not an authorised member of your team';
  end if;
  insert into pe_token_accounts(user_id,balance) values(p_member_id,0) on conflict(user_id) do nothing;
  select balance into v_owner from pe_token_accounts where user_id=p_owner_id for update;
  select balance into v_member from pe_token_accounts where user_id=p_member_id for update;
  if v_owner is null then raise exception 'Owner token account is not initialized'; end if;
  if v_owner<p_amount then raise exception 'Not enough tokens to allocate'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_owner_id and idempotency_key='allocation-out:'||p_allocation_id) then
    raise exception 'This allocation has already been processed';
  end if;
  v_new_owner:=v_owner-p_amount; v_new_member:=v_member+p_amount;
  update pe_token_accounts set balance=v_new_owner,updated_at=now() where user_id=p_owner_id;
  update pe_token_accounts set balance=v_new_member,updated_at=now() where user_id=p_member_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_owner_id,-p_amount,v_new_owner,'team_allocation','to:'||p_member_id,'allocation-out:'||p_allocation_id,'Tokens allocated to team member');
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_member_id,p_amount,v_new_member,'team_allocation','from:'||p_owner_id,'allocation-in:'||p_allocation_id,'Tokens received from team owner');
  return jsonb_build_object('ownerBalance',v_new_owner,'memberBalance',v_new_member);
end $$;

revoke all on function public.pe_ensure_token_account(text,bigint) from public,anon,authenticated;
revoke all on function public.pe_get_token_account(text) from public,anon,authenticated;
revoke all on function public.pe_get_token_costs() from public,anon,authenticated;
revoke all on function public.pe_reserve_tokens(text,text,text) from public,anon,authenticated;
revoke all on function public.pe_refund_tokens(text,text,text,integer,text) from public,anon,authenticated;
revoke all on function public.pe_admin_adjust_tokens(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_set_token_cost(text,integer) from public,anon,authenticated;
revoke all on function public.pe_allocate_team_tokens(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.pe_ensure_token_account(text,bigint) to service_role;
grant execute on function public.pe_get_token_account(text) to service_role;
grant execute on function public.pe_get_token_costs() to service_role;
grant execute on function public.pe_reserve_tokens(text,text,text) to service_role;
grant execute on function public.pe_refund_tokens(text,text,text,integer,text) to service_role;
grant execute on function public.pe_admin_adjust_tokens(text,bigint,text,text) to service_role;
grant execute on function public.pe_set_token_cost(text,integer) to service_role;
grant execute on function public.pe_allocate_team_tokens(text,text,bigint,text) to service_role;
 then
    raise exception 'Invalid purchase credit';
  end if;
  v_key:='purchase:'||p_request_id;
  insert into pe_token_accounts(user_id,balance) values(p_user_id,0) on conflict(user_id) do nothing;
  select balance into v_balance from pe_token_accounts where user_id=p_user_id for update;
  if exists(select 1 from pe_token_ledger where user_id=p_user_id and idempotency_key=v_key) then
    return jsonb_build_object('credited',false,'duplicate',true,'balance',v_balance);
  end if;
  v_new:=v_balance+p_tokens;
  update pe_token_accounts set balance=v_new,updated_at=now() where user_id=p_user_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_user_id,p_tokens,v_new,'purchase',p_request_id,v_key,p_description);
  return jsonb_build_object('credited',true,'balance',v_new);
end $;

create or replace function public.pe_admin_adjust_tokens(p_user_id text,p_delta bigint,p_reason text,p_description text default '')
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_balance bigint; v_new bigint; v_ref text;
begin
  if p_user_id !~ '^user_[A-Za-z0-9_-]+$' or p_delta=0 or abs(p_delta)>10000000 then raise exception 'Invalid token adjustment'; end if;
  insert into pe_token_accounts(user_id,balance) values(p_user_id,0) on conflict(user_id) do nothing;
  select balance into v_balance from pe_token_accounts where user_id=p_user_id for update;
  v_new:=v_balance+p_delta;
  if v_new<0 then raise exception 'Adjustment would make the balance negative'; end if;
  v_ref:='admin-'||gen_random_uuid()::text;
  update pe_token_accounts set balance=v_new,updated_at=now() where user_id=p_user_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_user_id,p_delta,v_new,coalesce(nullif(p_reason,''),'admin_adjustment'),v_ref,v_ref,coalesce(p_description,'Management token adjustment'));
  return jsonb_build_object('balance',v_new,'referenceId',v_ref);
end $$;

create or replace function public.pe_admin_link_team_member(p_owner_id text,p_member_id text)
returns jsonb language plpgsql security definer set search_path=public as $
begin
  if p_owner_id !~ '^user_[A-Za-z0-9_-]+
returns jsonb language plpgsql security definer set search_path=public as $$
begin
  if p_feature !~ '^[a-z0-9-]{2,80}$' or p_cost<1 or p_cost>100000 then raise exception 'Invalid feature cost'; end if;
  insert into pe_token_feature_costs(feature,cost,updated_at) values(p_feature,p_cost,now())
  on conflict(feature) do update set cost=excluded.cost,updated_at=now();
  return jsonb_build_object('feature',p_feature,'cost',p_cost);
end $$;

create or replace function public.pe_allocate_team_tokens(p_owner_id text,p_member_id text,p_amount bigint,p_allocation_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_owner bigint; v_member bigint; v_new_owner bigint; v_new_member bigint;
begin
  if p_owner_id=p_member_id or p_amount<1 or p_amount>1000000 or p_allocation_id !~ '^[A-Za-z0-9_-]{12,100}
  insert into pe_token_accounts(user_id,balance) values(p_member_id,0) on conflict(user_id) do nothing;
  select balance into v_owner from pe_token_accounts where user_id=p_owner_id for update;
  select balance into v_member from pe_token_accounts where user_id=p_member_id for update;
  if v_owner is null then raise exception 'Owner token account is not initialized'; end if;
  if v_owner<p_amount then raise exception 'Not enough tokens to allocate'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_owner_id and idempotency_key='allocation-out:'||p_allocation_id) then
    raise exception 'This allocation has already been processed';
  end if;
  v_new_owner:=v_owner-p_amount; v_new_member:=v_member+p_amount;
  update pe_token_accounts set balance=v_new_owner,updated_at=now() where user_id=p_owner_id;
  update pe_token_accounts set balance=v_new_member,updated_at=now() where user_id=p_member_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_owner_id,-p_amount,v_new_owner,'team_allocation','to:'||p_member_id,'allocation-out:'||p_allocation_id,'Tokens allocated to team member');
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_member_id,p_amount,v_new_member,'team_allocation','from:'||p_owner_id,'allocation-in:'||p_allocation_id,'Tokens received from team owner');
  return jsonb_build_object('ownerBalance',v_new_owner,'memberBalance',v_new_member);
end $$;

revoke all on function public.pe_ensure_token_account(text,bigint) from public,anon,authenticated;
revoke all on function public.pe_get_token_account(text) from public,anon,authenticated;
revoke all on function public.pe_get_token_costs() from public,anon,authenticated;
revoke all on function public.pe_reserve_tokens(text,text,text) from public,anon,authenticated;
revoke all on function public.pe_refund_tokens(text,text,text,integer,text) from public,anon,authenticated;
revoke all on function public.pe_admin_adjust_tokens(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_set_token_cost(text,integer) from public,anon,authenticated;
revoke all on function public.pe_admin_link_team_member(text,text) from public,anon,authenticated;
revoke all on function public.pe_allocate_team_tokens(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.pe_ensure_token_account(text,bigint) to service_role;
grant execute on function public.pe_get_token_account(text) to service_role;
grant execute on function public.pe_get_token_costs() to service_role;
grant execute on function public.pe_reserve_tokens(text,text,text) to service_role;
grant execute on function public.pe_refund_tokens(text,text,text,integer,text) to service_role;
grant execute on function public.pe_admin_adjust_tokens(text,bigint,text,text) to service_role;
grant execute on function public.pe_set_token_cost(text,integer) to service_role;
grant execute on function public.pe_admin_link_team_member(text,text) to service_role;
grant execute on function public.pe_allocate_team_tokens(text,text,bigint,text) to service_role;
 then raise exception 'Invalid allocation'; end if;
  if not exists(select 1 from pe_team_memberships where owner_id=p_owner_id and member_id=p_member_id) then
    raise exception 'This account is not an authorised member of your team';
  end if;
  insert into pe_token_accounts(user_id,balance) values(p_member_id,0) on conflict(user_id) do nothing;
  select balance into v_owner from pe_token_accounts where user_id=p_owner_id for update;
  select balance into v_member from pe_token_accounts where user_id=p_member_id for update;
  if v_owner is null then raise exception 'Owner token account is not initialized'; end if;
  if v_owner<p_amount then raise exception 'Not enough tokens to allocate'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_owner_id and idempotency_key='allocation-out:'||p_allocation_id) then
    raise exception 'This allocation has already been processed';
  end if;
  v_new_owner:=v_owner-p_amount; v_new_member:=v_member+p_amount;
  update pe_token_accounts set balance=v_new_owner,updated_at=now() where user_id=p_owner_id;
  update pe_token_accounts set balance=v_new_member,updated_at=now() where user_id=p_member_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_owner_id,-p_amount,v_new_owner,'team_allocation','to:'||p_member_id,'allocation-out:'||p_allocation_id,'Tokens allocated to team member');
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_member_id,p_amount,v_new_member,'team_allocation','from:'||p_owner_id,'allocation-in:'||p_allocation_id,'Tokens received from team owner');
  return jsonb_build_object('ownerBalance',v_new_owner,'memberBalance',v_new_member);
end $$;

revoke all on function public.pe_ensure_token_account(text,bigint) from public,anon,authenticated;
revoke all on function public.pe_get_token_account(text) from public,anon,authenticated;
revoke all on function public.pe_get_token_costs() from public,anon,authenticated;
revoke all on function public.pe_reserve_tokens(text,text,text) from public,anon,authenticated;
revoke all on function public.pe_refund_tokens(text,text,text,integer,text) from public,anon,authenticated;
revoke all on function public.pe_admin_adjust_tokens(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_set_token_cost(text,integer) from public,anon,authenticated;
revoke all on function public.pe_allocate_team_tokens(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.pe_ensure_token_account(text,bigint) to service_role;
grant execute on function public.pe_get_token_account(text) to service_role;
grant execute on function public.pe_get_token_costs() to service_role;
grant execute on function public.pe_reserve_tokens(text,text,text) to service_role;
grant execute on function public.pe_refund_tokens(text,text,text,integer,text) to service_role;
grant execute on function public.pe_admin_adjust_tokens(text,bigint,text,text) to service_role;
grant execute on function public.pe_set_token_cost(text,integer) to service_role;
grant execute on function public.pe_allocate_team_tokens(text,text,bigint,text) to service_role;
 or p_member_id !~ '^user_[A-Za-z0-9_-]+
returns jsonb language plpgsql security definer set search_path=public as $$
begin
  if p_feature !~ '^[a-z0-9-]{2,80}$' or p_cost<1 or p_cost>100000 then raise exception 'Invalid feature cost'; end if;
  insert into pe_token_feature_costs(feature,cost,updated_at) values(p_feature,p_cost,now())
  on conflict(feature) do update set cost=excluded.cost,updated_at=now();
  return jsonb_build_object('feature',p_feature,'cost',p_cost);
end $$;

create or replace function public.pe_allocate_team_tokens(p_owner_id text,p_member_id text,p_amount bigint,p_allocation_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_owner bigint; v_member bigint; v_new_owner bigint; v_new_member bigint;
begin
  if p_owner_id=p_member_id or p_amount<1 or p_amount>1000000 or p_allocation_id !~ '^[A-Za-z0-9_-]{12,100}
  insert into pe_token_accounts(user_id,balance) values(p_member_id,0) on conflict(user_id) do nothing;
  select balance into v_owner from pe_token_accounts where user_id=p_owner_id for update;
  select balance into v_member from pe_token_accounts where user_id=p_member_id for update;
  if v_owner is null then raise exception 'Owner token account is not initialized'; end if;
  if v_owner<p_amount then raise exception 'Not enough tokens to allocate'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_owner_id and idempotency_key='allocation-out:'||p_allocation_id) then
    raise exception 'This allocation has already been processed';
  end if;
  v_new_owner:=v_owner-p_amount; v_new_member:=v_member+p_amount;
  update pe_token_accounts set balance=v_new_owner,updated_at=now() where user_id=p_owner_id;
  update pe_token_accounts set balance=v_new_member,updated_at=now() where user_id=p_member_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_owner_id,-p_amount,v_new_owner,'team_allocation','to:'||p_member_id,'allocation-out:'||p_allocation_id,'Tokens allocated to team member');
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_member_id,p_amount,v_new_member,'team_allocation','from:'||p_owner_id,'allocation-in:'||p_allocation_id,'Tokens received from team owner');
  return jsonb_build_object('ownerBalance',v_new_owner,'memberBalance',v_new_member);
end $$;

revoke all on function public.pe_ensure_token_account(text,bigint) from public,anon,authenticated;
revoke all on function public.pe_get_token_account(text) from public,anon,authenticated;
revoke all on function public.pe_get_token_costs() from public,anon,authenticated;
revoke all on function public.pe_reserve_tokens(text,text,text) from public,anon,authenticated;
revoke all on function public.pe_refund_tokens(text,text,text,integer,text) from public,anon,authenticated;
revoke all on function public.pe_admin_adjust_tokens(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_set_token_cost(text,integer) from public,anon,authenticated;
revoke all on function public.pe_allocate_team_tokens(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.pe_ensure_token_account(text,bigint) to service_role;
grant execute on function public.pe_get_token_account(text) to service_role;
grant execute on function public.pe_get_token_costs() to service_role;
grant execute on function public.pe_reserve_tokens(text,text,text) to service_role;
grant execute on function public.pe_refund_tokens(text,text,text,integer,text) to service_role;
grant execute on function public.pe_admin_adjust_tokens(text,bigint,text,text) to service_role;
grant execute on function public.pe_set_token_cost(text,integer) to service_role;
grant execute on function public.pe_allocate_team_tokens(text,text,bigint,text) to service_role;
 then raise exception 'Invalid allocation'; end if;
  if not exists(select 1 from pe_team_memberships where owner_id=p_owner_id and member_id=p_member_id) then
    raise exception 'This account is not an authorised member of your team';
  end if;
  insert into pe_token_accounts(user_id,balance) values(p_member_id,0) on conflict(user_id) do nothing;
  select balance into v_owner from pe_token_accounts where user_id=p_owner_id for update;
  select balance into v_member from pe_token_accounts where user_id=p_member_id for update;
  if v_owner is null then raise exception 'Owner token account is not initialized'; end if;
  if v_owner<p_amount then raise exception 'Not enough tokens to allocate'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_owner_id and idempotency_key='allocation-out:'||p_allocation_id) then
    raise exception 'This allocation has already been processed';
  end if;
  v_new_owner:=v_owner-p_amount; v_new_member:=v_member+p_amount;
  update pe_token_accounts set balance=v_new_owner,updated_at=now() where user_id=p_owner_id;
  update pe_token_accounts set balance=v_new_member,updated_at=now() where user_id=p_member_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_owner_id,-p_amount,v_new_owner,'team_allocation','to:'||p_member_id,'allocation-out:'||p_allocation_id,'Tokens allocated to team member');
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_member_id,p_amount,v_new_member,'team_allocation','from:'||p_owner_id,'allocation-in:'||p_allocation_id,'Tokens received from team owner');
  return jsonb_build_object('ownerBalance',v_new_owner,'memberBalance',v_new_member);
end $$;

revoke all on function public.pe_ensure_token_account(text,bigint) from public,anon,authenticated;
revoke all on function public.pe_get_token_account(text) from public,anon,authenticated;
revoke all on function public.pe_get_token_costs() from public,anon,authenticated;
revoke all on function public.pe_reserve_tokens(text,text,text) from public,anon,authenticated;
revoke all on function public.pe_refund_tokens(text,text,text,integer,text) from public,anon,authenticated;
revoke all on function public.pe_admin_adjust_tokens(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_set_token_cost(text,integer) from public,anon,authenticated;
revoke all on function public.pe_allocate_team_tokens(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.pe_ensure_token_account(text,bigint) to service_role;
grant execute on function public.pe_get_token_account(text) to service_role;
grant execute on function public.pe_get_token_costs() to service_role;
grant execute on function public.pe_reserve_tokens(text,text,text) to service_role;
grant execute on function public.pe_refund_tokens(text,text,text,integer,text) to service_role;
grant execute on function public.pe_admin_adjust_tokens(text,bigint,text,text) to service_role;
grant execute on function public.pe_set_token_cost(text,integer) to service_role;
grant execute on function public.pe_allocate_team_tokens(text,text,bigint,text) to service_role;
 or p_owner_id=p_member_id then
    raise exception 'Invalid team member';
  end if;
  insert into pe_team_memberships(owner_id,member_id) values(p_owner_id,p_member_id)
  on conflict(owner_id,member_id) do nothing;
  return jsonb_build_object('linked',true);
end $;

create or replace function public.pe_set_token_cost(p_feature text,p_cost integer)
returns jsonb language plpgsql security definer set search_path=public as $$
begin
  if p_feature !~ '^[a-z0-9-]{2,80}$' or p_cost<1 or p_cost>100000 then raise exception 'Invalid feature cost'; end if;
  insert into pe_token_feature_costs(feature,cost,updated_at) values(p_feature,p_cost,now())
  on conflict(feature) do update set cost=excluded.cost,updated_at=now();
  return jsonb_build_object('feature',p_feature,'cost',p_cost);
end $$;

create or replace function public.pe_allocate_team_tokens(p_owner_id text,p_member_id text,p_amount bigint,p_allocation_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_owner bigint; v_member bigint; v_new_owner bigint; v_new_member bigint;
begin
  if p_owner_id=p_member_id or p_amount<1 or p_amount>1000000 or p_allocation_id !~ '^[A-Za-z0-9_-]{12,100}
  insert into pe_token_accounts(user_id,balance) values(p_member_id,0) on conflict(user_id) do nothing;
  select balance into v_owner from pe_token_accounts where user_id=p_owner_id for update;
  select balance into v_member from pe_token_accounts where user_id=p_member_id for update;
  if v_owner is null then raise exception 'Owner token account is not initialized'; end if;
  if v_owner<p_amount then raise exception 'Not enough tokens to allocate'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_owner_id and idempotency_key='allocation-out:'||p_allocation_id) then
    raise exception 'This allocation has already been processed';
  end if;
  v_new_owner:=v_owner-p_amount; v_new_member:=v_member+p_amount;
  update pe_token_accounts set balance=v_new_owner,updated_at=now() where user_id=p_owner_id;
  update pe_token_accounts set balance=v_new_member,updated_at=now() where user_id=p_member_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_owner_id,-p_amount,v_new_owner,'team_allocation','to:'||p_member_id,'allocation-out:'||p_allocation_id,'Tokens allocated to team member');
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_member_id,p_amount,v_new_member,'team_allocation','from:'||p_owner_id,'allocation-in:'||p_allocation_id,'Tokens received from team owner');
  return jsonb_build_object('ownerBalance',v_new_owner,'memberBalance',v_new_member);
end $$;

revoke all on function public.pe_ensure_token_account(text,bigint) from public,anon,authenticated;
revoke all on function public.pe_get_token_account(text) from public,anon,authenticated;
revoke all on function public.pe_get_token_costs() from public,anon,authenticated;
revoke all on function public.pe_reserve_tokens(text,text,text) from public,anon,authenticated;
revoke all on function public.pe_refund_tokens(text,text,text,integer,text) from public,anon,authenticated;
revoke all on function public.pe_admin_adjust_tokens(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_set_token_cost(text,integer) from public,anon,authenticated;
revoke all on function public.pe_allocate_team_tokens(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.pe_ensure_token_account(text,bigint) to service_role;
grant execute on function public.pe_get_token_account(text) to service_role;
grant execute on function public.pe_get_token_costs() to service_role;
grant execute on function public.pe_reserve_tokens(text,text,text) to service_role;
grant execute on function public.pe_refund_tokens(text,text,text,integer,text) to service_role;
grant execute on function public.pe_admin_adjust_tokens(text,bigint,text,text) to service_role;
grant execute on function public.pe_set_token_cost(text,integer) to service_role;
grant execute on function public.pe_allocate_team_tokens(text,text,bigint,text) to service_role;
 then raise exception 'Invalid allocation'; end if;
  if not exists(select 1 from pe_team_memberships where owner_id=p_owner_id and member_id=p_member_id) then
    raise exception 'This account is not an authorised member of your team';
  end if;
  insert into pe_token_accounts(user_id,balance) values(p_member_id,0) on conflict(user_id) do nothing;
  select balance into v_owner from pe_token_accounts where user_id=p_owner_id for update;
  select balance into v_member from pe_token_accounts where user_id=p_member_id for update;
  if v_owner is null then raise exception 'Owner token account is not initialized'; end if;
  if v_owner<p_amount then raise exception 'Not enough tokens to allocate'; end if;
  if exists(select 1 from pe_token_ledger where user_id=p_owner_id and idempotency_key='allocation-out:'||p_allocation_id) then
    raise exception 'This allocation has already been processed';
  end if;
  v_new_owner:=v_owner-p_amount; v_new_member:=v_member+p_amount;
  update pe_token_accounts set balance=v_new_owner,updated_at=now() where user_id=p_owner_id;
  update pe_token_accounts set balance=v_new_member,updated_at=now() where user_id=p_member_id;
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_owner_id,-p_amount,v_new_owner,'team_allocation','to:'||p_member_id,'allocation-out:'||p_allocation_id,'Tokens allocated to team member');
  insert into pe_token_ledger(user_id,delta,balance_after,reason,reference_id,idempotency_key,description)
  values(p_member_id,p_amount,v_new_member,'team_allocation','from:'||p_owner_id,'allocation-in:'||p_allocation_id,'Tokens received from team owner');
  return jsonb_build_object('ownerBalance',v_new_owner,'memberBalance',v_new_member);
end $$;

revoke all on function public.pe_ensure_token_account(text,bigint) from public,anon,authenticated;
revoke all on function public.pe_get_token_account(text) from public,anon,authenticated;
revoke all on function public.pe_get_token_costs() from public,anon,authenticated;
revoke all on function public.pe_reserve_tokens(text,text,text) from public,anon,authenticated;
revoke all on function public.pe_refund_tokens(text,text,text,integer,text) from public,anon,authenticated;
revoke all on function public.pe_admin_adjust_tokens(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.pe_set_token_cost(text,integer) from public,anon,authenticated;
revoke all on function public.pe_allocate_team_tokens(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.pe_ensure_token_account(text,bigint) to service_role;
grant execute on function public.pe_get_token_account(text) to service_role;
grant execute on function public.pe_get_token_costs() to service_role;
grant execute on function public.pe_reserve_tokens(text,text,text) to service_role;
grant execute on function public.pe_refund_tokens(text,text,text,integer,text) to service_role;
grant execute on function public.pe_admin_adjust_tokens(text,bigint,text,text) to service_role;
grant execute on function public.pe_set_token_cost(text,integer) to service_role;
grant execute on function public.pe_allocate_team_tokens(text,text,bigint,text) to service_role;
