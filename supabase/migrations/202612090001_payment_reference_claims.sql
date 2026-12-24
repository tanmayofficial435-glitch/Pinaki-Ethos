-- Unique, privacy-preserving registry for submitted UPI transaction references.
-- Apply only through the approved Supabase migration process after a verified backup.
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
  p_reference_hash text,
  p_user_id text,
  p_request_id text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_row public.pe_payment_reference_claims%rowtype;
begin
  if coalesce(p_reference_hash, '') !~ '^[a-f0-9]{64}$'
     or coalesce(p_user_id, '') !~ '^user_[A-Za-z0-9_-]+$'
     or coalesce(p_request_id, '') !~ '^PE-[A-F0-9]{14}$' then
    raise exception 'Invalid payment reference claim';
  end if;

  insert into public.pe_payment_reference_claims(reference_hash, user_id, request_id, status)
  values (p_reference_hash, p_user_id, p_request_id, 'pending')
  on conflict do nothing;

  -- Resolve conflicts deterministically. A request ID and a reference hash
  -- must both identify the exact same row before a retry is considered valid.
  select *
    into v_row
    from public.pe_payment_reference_claims
   where reference_hash = p_reference_hash;

  if found then
    if v_row.user_id = p_user_id and v_row.request_id = p_request_id then
      return jsonb_build_object('claimed', true, 'duplicate', false, 'status', v_row.status);
    end if;
    return jsonb_build_object('claimed', false, 'duplicate', true);
  end if;

  select *
    into v_row
    from public.pe_payment_reference_claims
   where request_id = p_request_id;

  if found then
    return jsonb_build_object('claimed', false, 'duplicate', true);
  end if;

  -- A conflict should have produced a visible row under READ COMMITTED.
  -- If it did not, fail closed rather than claiming an unverified insert.
  return jsonb_build_object('claimed', false, 'duplicate', true);
end;
$$;

create or replace function public.pe_set_payment_reference_status(
  p_request_id text,
  p_user_id text,
  p_status text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_existing text;
  v_count integer;
begin
  if coalesce(p_request_id, '') !~ '^PE-[A-F0-9]{14}$'
     or coalesce(p_user_id, '') !~ '^user_[A-Za-z0-9_-]+$'
     or coalesce(p_status, '') not in ('approved', 'rejected') then
    raise exception 'Invalid payment reference status update';
  end if;

  update public.pe_payment_reference_claims
     set status = p_status,
         updated_at = now()
   where request_id = p_request_id
     and user_id = p_user_id
     and status = 'pending';
  get diagnostics v_count = row_count;

  if v_count = 1 then
    return jsonb_build_object('updated', true, 'alreadyProcessed', false);
  end if;

  select status
    into v_existing
    from public.pe_payment_reference_claims
   where request_id = p_request_id
     and user_id = p_user_id;

  if v_existing is null then
    return jsonb_build_object('updated', false, 'alreadyProcessed', false, 'notFound', true);
  end if;

  if v_existing = p_status then
    return jsonb_build_object('updated', false, 'alreadyProcessed', true);
  end if;

  return jsonb_build_object('updated', false, 'alreadyProcessed', false, 'conflict', true);
end;
$$;

revoke all on public.pe_payment_reference_claims from public, anon, authenticated;
revoke all on function public.pe_claim_payment_reference(text, text, text) from public, anon, authenticated;
revoke all on function public.pe_set_payment_reference_status(text, text, text) from public, anon, authenticated;
grant select, insert, update on public.pe_payment_reference_claims to service_role;
grant execute on function public.pe_claim_payment_reference(text, text, text) to service_role;
grant execute on function public.pe_set_payment_reference_status(text, text, text) to service_role;
