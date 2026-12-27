create extension if not exists pgcrypto;

create table if not exists public.conversations (
  id uuid primary key,
  awb text not null,
  ndr_id text not null,
  ndr_reason text not null,
  language text not null default 'Unknown',
  state text not null,
  structured_outcome jsonb not null default '{}'::jsonb,
  human_takeover boolean not null default false,
  reminder_sent boolean not null default false,
  reminder_count integer not null default 0,
  reminder_due_at timestamptz,
  reminder_last_sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.conversation_sessions (
  conversation_id uuid primary key references public.conversations(id) on delete cascade,
  encrypted_tms_api_key text not null,
  encryption_key_version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.conversation_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  role text not null check (role in ('customer','agent','system')),
  text text not null,
  timestamp timestamptz not null,
  unique (conversation_id, role, timestamp, text)
);

create table if not exists public.processed_messages (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  message_hash text not null,
  processed_at timestamptz not null default now(),
  primary key (conversation_id, message_hash)
);

create table if not exists public.completed_actions (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  action_key text not null,
  status text not null default 'completed' check (status in ('processing','completed','failed')),
  idempotency_key text,
  result jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (conversation_id, action_key)
);

create index if not exists conversations_awb_idx on public.conversations(awb);
create index if not exists conversation_messages_conversation_idx on public.conversation_messages(conversation_id, timestamp);
create index if not exists completed_actions_status_idx on public.completed_actions(status);

alter table public.conversations enable row level security;
alter table public.conversation_sessions enable row level security;
alter table public.conversation_messages enable row level security;
alter table public.processed_messages enable row level security;
alter table public.completed_actions enable row level security;

create or replace function public.claim_completed_action(
  p_conversation_id uuid,
  p_action_key text,
  p_idempotency_key text
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.completed_actions (
    conversation_id,
    action_key,
    status,
    idempotency_key
  ) values (
    p_conversation_id,
    p_action_key,
    'processing',
    p_idempotency_key
  )
  on conflict (conversation_id, action_key) do nothing;

  return found;
end;
$$;

create or replace function public.complete_completed_action(
  p_conversation_id uuid,
  p_action_key text,
  p_result jsonb default '{}'::jsonb
) returns void
language sql
security definer
set search_path = public
as $$
  update public.completed_actions
  set status = 'completed', result = p_result, updated_at = now()
  where conversation_id = p_conversation_id and action_key = p_action_key;
$$;

create or replace function public.fail_completed_action(
  p_conversation_id uuid,
  p_action_key text
) returns void
language sql
security definer
set search_path = public
as $$
  delete from public.completed_actions
  where conversation_id = p_conversation_id
    and action_key = p_action_key
    and status = 'processing';
$$;

create or replace function public.claim_processed_message(
  p_conversation_id uuid,
  p_message_hash text
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.processed_messages (conversation_id, message_hash)
  values (p_conversation_id, p_message_hash)
  on conflict (conversation_id, message_hash) do nothing;

  return found;
end;
$$;

create or replace function public.release_processed_message(
  p_conversation_id uuid,
  p_message_hash text
) returns void
language sql
security definer
set search_path = public
as $$
  delete from public.processed_messages
  where conversation_id = p_conversation_id and message_hash = p_message_hash;
$$;

revoke all on function public.claim_completed_action(uuid,text,text) from public;
revoke all on function public.complete_completed_action(uuid,text,jsonb) from public;
revoke all on function public.fail_completed_action(uuid,text) from public;
revoke all on function public.claim_processed_message(uuid,text) from public;
revoke all on function public.release_processed_message(uuid,text) from public;
