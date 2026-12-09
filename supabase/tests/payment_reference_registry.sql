-- Run only after applying the payment-reference registry migration to an isolated Supabase project.
-- The transaction is rolled back, leaving no test claims behind.
begin;
set local role service_role;

do $test$
declare
  v_first jsonb;
  v_duplicate jsonb;
  v_approved jsonb;
  v_repeat jsonb;
  v_conflict jsonb;
  v_missing jsonb;
  v_hash text := repeat('a', 64);
  v_hash2 text := repeat('b', 64);
begin
  v_first := public.pe_claim_payment_reference(v_hash, 'user_registry_test_01', 'PE-AAAAAAAAAAAAAA');
  if coalesce((v_first->>'claimed')::boolean, false) is not true then
    raise exception 'First reference claim was not accepted: %', v_first;
  end if;

  v_duplicate := public.pe_claim_payment_reference(v_hash, 'user_registry_test_02', 'PE-BBBBBBBBBBBBBB');
  if coalesce((v_duplicate->>'claimed')::boolean, false) is not false then
    raise exception 'Duplicate reference claim was accepted: %', v_duplicate;
  end if;

  v_approved := public.pe_set_payment_reference_status('PE-AAAAAAAAAAAAAA', 'user_registry_test_01', 'approved');
  if coalesce((v_approved->>'updated')::boolean, false) is not true then
    raise exception 'Pending claim could not be approved: %', v_approved;
  end if;

  v_repeat := public.pe_set_payment_reference_status('PE-AAAAAAAAAAAAAA', 'user_registry_test_01', 'approved');
  if coalesce((v_repeat->>'alreadyProcessed')::boolean, false) is not true then
    raise exception 'Repeated approval was not idempotent: %', v_repeat;
  end if;

  v_conflict := public.pe_set_payment_reference_status('PE-AAAAAAAAAAAAAA', 'user_registry_test_01', 'rejected');
  if coalesce((v_conflict->>'conflict')::boolean, false) is not true then
    raise exception 'Conflicting terminal status was not rejected: %', v_conflict;
  end if;

  v_missing := public.pe_set_payment_reference_status('PE-CCCCCCCCCCCCCC', 'user_registry_test_03', 'approved');
  if coalesce((v_missing->>'notFound')::boolean, false) is not true then
    raise exception 'Unknown request did not return notFound: %', v_missing;
  end if;

  begin
    perform public.pe_claim_payment_reference('not-a-sha256-hash', 'user_registry_test_04', 'PE-DDDDDDDDDDDDDD');
    raise exception 'Invalid reference hash unexpectedly passed validation';
  exception when others then
    if sqlerrm = 'Invalid reference hash unexpectedly passed validation' then
      raise;
    end if;
  end;
end;
$test$;

rollback;
