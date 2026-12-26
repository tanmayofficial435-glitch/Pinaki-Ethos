-- Pinaki Ethos premium AI pricing and 800-token new-account welcome grant.
-- Existing token accounts are not credited again.
create table if not exists public.pe_token_settings (
  setting_key text primary key,
  setting_value timestamptz not null
);

insert into public.pe_token_settings(setting_key, setting_value)
values ('welcome_bonus_cutoff', now())
on conflict (setting_key) do nothing;

-- Premium feature catalogue. Active page identifiers are included alongside
-- the operation-level catalogue so existing pages continue to bill correctly.
insert into public.pe_token_feature_costs(feature, cost) values
  ('chat', 5),
  ('chat-simple-question', 3),
  ('chat-normal-response', 5),
  ('chat-detailed-response', 8),
  ('chat-complex-reasoning', 15),
  ('chat-multi-step-problem-solving', 20),
  ('chat-long-conversation-analysis', 18),

  ('grammar-correction', 3),
  ('text-rewriting', 5),
  ('translation', 5),
  ('summarization', 6),
  ('email-generation', 7),
  ('social-media-captions', 7),
  ('blog-article-writing', 12),
  ('professional-content', 15),
  ('long-form-content', 20),

  ('code-explanation', 8),
  ('code-generation', 15),
  ('code-debugging', 15),
  ('error-analysis', 12),
  ('code-optimization', 18),
  ('component-generation', 20),
  ('website-code-generation', 35),
  ('advanced-development-assistance', 40),

  ('business-ideas', 8),
  ('brand-name-generation', 8),
  ('business-plan', 20),
  ('marketing-strategy', 18),
  ('market-research', 25),
  ('professional-proposal', 15),
  ('financial-document-analysis', 20),
  ('project-planning', 15),

  ('simple-explanation', 3),
  ('detailed-explanation', 8),
  ('notes-generation', 10),
  ('quiz-generation', 8),
  ('question-paper-generation', 15),
  ('chapter-summarization', 12),
  ('document-based-learning', 18),

  ('image-understanding', 10),
  ('image-description', 7),
  ('image-generation', 30),
  ('image-editing', 35),
  ('pdf-summarization', 15),
  ('document-analysis', 20),
  ('long-document-analysis', 30),

  ('voice-ai-session', 10),
  ('speech-to-text', 8),
  ('text-to-speech', 8),
  ('data-analysis', 25),
  ('spreadsheet-analysis', 20),
  ('presentation-generation', 25),
  ('advanced-research', 40),
  ('multi-agent-ai-task', 50),
  ('advanced-automation', 50),

  -- Current Pinaki Ethos AI page identifiers.
  ('prism-magic', 15),
  ('social-media-studio', 7),
  ('understand-project', 15),
  ('make-it-better', 5),
  ('presentation-coach', 15),
  ('ai-design-generator', 30),
  ('campaign-studio', 20),
  ('design-assistant', 18),
  ('editor', 5)
on conflict (feature) do update
set cost = excluded.cost, updated_at = now();

-- Replace the initializer so only accounts created after this migration
-- receive the 800-token welcome bonus. Existing accounts keep their balance.
drop function if exists public.pe_ensure_token_account(text, bigint);

create or replace function public.pe_ensure_token_account(
  p_user_id text,
  p_initial_balance bigint default 0,
  p_user_created_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_balance bigint;
  v_starting_balance bigint;
  v_cutoff timestamptz;
  v_reason text;
begin
  if p_user_id !~ '^user_[A-Za-z0-9_-]+$' then
    raise exception 'Invalid user';
  end if;

  select setting_value into v_cutoff
  from pe_token_settings
  where setting_key = 'welcome_bonus_cutoff';

  v_starting_balance := greatest(0, coalesce(p_initial_balance, 0));
  v_reason := 'initial_sync';

  if v_starting_balance = 0
     and p_user_created_at is not null
     and v_cutoff is not null
     and p_user_created_at >= v_cutoff then
    v_starting_balance := 800;
    v_reason := 'welcome_bonus';
  end if;

  insert into pe_token_accounts(user_id, balance)
  values (p_user_id, v_starting_balance)
  on conflict (user_id) do nothing
  returning balance into v_balance;

  if found then
    if v_balance > 0 then
      insert into pe_token_ledger(
        user_id, delta, balance_after, reason, reference_id,
        idempotency_key, description
      )
      values (
        p_user_id, v_balance, v_balance, v_reason,
        'welcome-' || p_user_id,
        'initial-account:' || p_user_id,
        case when v_reason = 'welcome_bonus'
          then '800 free welcome tokens for a new Pinaki Ethos account'
          else 'Initial balance synchronized from the existing account'
        end
      )
      on conflict (user_id, idempotency_key) do nothing;
    end if;
  else
    select balance into v_balance
    from pe_token_accounts
    where user_id = p_user_id;
  end if;

  return jsonb_build_object('balance', coalesce(v_balance, 0));
end;
$$;

revoke all on function public.pe_ensure_token_account(text, bigint, timestamptz)
  from public, anon, authenticated;
grant execute on function public.pe_ensure_token_account(text, bigint, timestamptz)
  to service_role;

-- Keep the underlying tables private; application access goes through the
-- server-side service role and SECURITY DEFINER RPCs only.
alter table public.pe_token_accounts enable row level security;
alter table public.pe_token_ledger enable row level security;
alter table public.pe_token_feature_costs enable row level security;
alter table public.pe_token_settings enable row level security;

revoke all on table public.pe_token_accounts from anon, authenticated;
revoke all on table public.pe_token_ledger from anon, authenticated;
revoke all on table public.pe_token_feature_costs from anon, authenticated;
revoke all on table public.pe_token_settings from anon, authenticated;

grant select, insert, update, delete on table public.pe_token_accounts to service_role;
grant select, insert, update, delete on table public.pe_token_ledger to service_role;
grant select, insert, update, delete on table public.pe_token_feature_costs to service_role;
grant select, insert, update, delete on table public.pe_token_settings to service_role;
