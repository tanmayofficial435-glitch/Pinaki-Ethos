-- Unique, privacy-preserving registry for submitted UPI transaction references.
-- Apply only through the approved Supabase migration process after reviewing backups.
create table if not exists public.pe_payment_reference_claims (
  reference_hash text primary key check (reference_hash ~ '^[a-f0-9]{64}$'),
  user_id text not null check (user_id ~ '^user_[A-Za-z0-9_-]+$'),
  request_id text not null unique check (request_id ~ '^PE-[A-F0-9]{14}$'),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists pe_payment_reference_claims_user_created_idx
  on public.pe_payment_reference_claims(user_id, created_at desc);

create or replace function public.pe_claim_payment_reference(
  p_reference_hash text, p_user_id text, p_request_id text
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare v_row public.pe_payment_reference_claims%rowtype;
begin
  if p_reference_hash !~ '^[a-f0-9]{64}$'
     or p_user_id !~ '^user_[A-Za-z0-9_-]+$'
     or p_request_id !~ '^PE-[A-F0-9]{14}$' then
    raise exception 'Invalid payment reference claim';
  end if;

  insert into public.pe_payment_reference_claims(reference_hash,user_id,request_id,status)
  values(p_reference_hash,p_user_id,p_request_id,'pending')
  on conflict do nothing;

  select * into v_row from public.pe_payment_reference_claims
   where reference_hash=p_reference_hash or request_id=p_request_id
   limit 1;

  if v_row.reference_hash=p_reference_hash
     and v_row.user_id=p_user_id
     and v_row.request_id=p_request_id then
    return jsonb_build_object('claimed',true,'duplicate',false,'status',v_row.status);
  end if;
  return jsonb_build_object('claimed',false,'duplicate',true);
end $$;

create or replace function public.pe_set_payment_reference_status(
  p_request_id text, p_user_id text, p_status text
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare v_count integer; v_existing text;
begin
  if p_request_id !~ '^PE-[A-F0-9]{14}
end $$;

revoke all on public.pe_payment_reference_claims from public, anon, authenticated;
revoke all on function public.pe_claim_payment_reference(text,text,text) from public, anon, authenticated;
revoke all on function public.pe_set_payment_reference_status(text,text,text) from public, anon, authenticated;
grant select, insert, update on public.pe_payment_reference_claims to service_role;
grant execute on function public.pe_claim_payment_reference(text,text,text) to service_role;
grant execute on function public.pe_set_payment_reference_status(text,text,text) to service_role;

     or p_user_id !~ '^user_[A-Za-z0-9_-]+
end $$;

revoke all on public.pe_payment_reference_claims from public, anon, authenticated;
revoke all on function public.pe_claim_payment_reference(text,text,text) from public, anon, authenticated;
revoke all on function public.pe_set_payment_reference_status(text,text,text) from public, anon, authenticated;
grant select, insert, update on public.pe_payment_reference_claims to service_role;
grant execute on function public.pe_claim_payment_reference(text,text,text) to service_role;
grant execute on function public.pe_set_payment_reference_status(text,text,text) to service_role;

     or p_status not in ('approved','rejected') then
    raise exception 'Invalid payment reference status update';
  end if;
  select status into v_existing from public.pe_payment_reference_claims
   where request_id=p_request_id and user_id=p_user_id;
  if v_existing is null then
    return jsonb_build_object('updated',false,'alreadyProcessed',false,'notFound',true);
  end if;
  if v_existing=p_status then
    return jsonb_build_object('updated',false,'alreadyProcessed',true);
  end if;
  if v_existing <> 'pending' then
    return jsonb_build_object('updated',false,'alreadyProcessed',false,'conflict',true);
  end if;
  update public.pe_payment_reference_claims
     set status=p_status, updated_at=now()
   where request_id=p_request_id and user_id=p_user_id and status='pending';
  get diagnostics v_count = row_count;
  return jsonb_build_object('updated',v_count=1,'alreadyProcessed',false);
end $$;

revoke all on public.pe_payment_reference_claims from public, anon, authenticated;
revoke all on function public.pe_claim_payment_reference(text,text,text) from public, anon, authenticated;
revoke all on function public.pe_set_payment_reference_status(text,text,text) from public, anon, authenticated;
grant select, insert, update on public.pe_payment_reference_claims to service_role;
grant execute on function public.pe_claim_payment_reference(text,text,text) to service_role;
grant execute on function public.pe_set_payment_reference_status(text,text,text) to service_role;
