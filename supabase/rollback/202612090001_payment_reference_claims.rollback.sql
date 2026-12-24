-- SAFETY: revert the application code before running this script.
-- This rollback refuses to drop the registry if it contains any claims.
begin;

lock table public.pe_payment_reference_claims in access exclusive mode;

do $$
declare
  v_claim_count bigint;
begin
  select count(*) into v_claim_count
    from public.pe_payment_reference_claims;

  if v_claim_count <> 0 then
    raise exception
      'Rollback refused: % payment reference claims exist. Preserve the registry and roll back application code only.',
      v_claim_count;
  end if;
end;
$$;

drop function if exists public.pe_set_payment_reference_status(text, text, text);
drop function if exists public.pe_claim_payment_reference(text, text, text);
drop table public.pe_payment_reference_claims;

commit;
