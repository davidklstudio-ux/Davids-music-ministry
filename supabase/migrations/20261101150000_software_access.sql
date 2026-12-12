-- One approval belongs to a verified account/email, not a device.
-- Its service-role-only RPCs make throttles and owner decisions atomic.
create table public.software_access_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  email text not null check (char_length(email) between 3 and 254 and email = lower(btrim(email))),
  device_id text not null check (device_id ~ '^[0-9a-f]{32,64}$'),
  platform text not null check (platform in ('windows', 'android')),
  device_name text not null check (char_length(device_name) between 1 and 80),
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied', 'revoked')),
  version integer not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references auth.users(id) on delete set null,
  notification_status text not null default 'not_sent' check (notification_status in ('not_sent', 'sending', 'sent', 'failed', 'not_configured')),
  notification_attempted_at timestamptz,
  notification_sent_at timestamptz,
  notification_claim uuid,
  notification_provider_id text,
  unique(user_id, email)
);
create index software_access_request_queue on public.software_access_requests (created_at desc, id desc);
create index software_access_request_user_created on public.software_access_requests (user_id, created_at desc);
create index software_access_request_decided_by on public.software_access_requests (decided_by);

create table public.software_access_audit (
  id bigint generated always as identity primary key,
  request_id uuid references public.software_access_requests(id) on delete set null,
  actor_id uuid references auth.users(id) on delete set null,
  action text not null check (action in ('requested', 'approved', 'denied', 'revoked')),
  previous_status text,
  resulting_status text not null,
  resulting_version integer not null,
  created_at timestamptz not null default now()
);

create index software_access_audit_request on public.software_access_audit (request_id);
create index software_access_audit_actor on public.software_access_audit (actor_id);

-- Provisioned by the project owner only. Runtime service credentials can read,
-- but cannot change these secrets. No browser role or public RPC can access them.
create table public.software_access_server_config (
  name text primary key check (name = 'software_access'),
  config jsonb not null check (jsonb_typeof(config) = 'object'),
  updated_at timestamptz not null default now()
);
alter table public.software_access_server_config enable row level security;
revoke all on public.software_access_server_config from public, anon, authenticated, service_role;
grant select on public.software_access_server_config to service_role;

alter table public.software_access_requests enable row level security;
alter table public.software_access_audit enable row level security;
revoke all on public.software_access_requests, public.software_access_audit from public, anon, authenticated;
grant select, insert, update, delete on public.software_access_requests, public.software_access_audit to service_role;
grant usage, select on sequence public.software_access_audit_id_seq to service_role;

create function public.software_access_request_account(
  p_user_id uuid, p_email text, p_device_id text, p_platform text, p_device_name text
) returns public.software_access_requests
language plpgsql security invoker set search_path = '' as $$
declare
  existing public.software_access_requests;
  result public.software_access_requests;
begin
  -- A per-account lock protects both unique insertion and the rolling quota.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 120611));
  select * into existing from public.software_access_requests
    where user_id = p_user_id and email = lower(btrim(p_email)) for update;
  if found then
    -- Approved accounts remain approved on every device. A retry also cannot
    -- turn a denied or revoked account back into a pending request.
    return existing;
  end if;
  if (select count(*) from public.software_access_requests where user_id = p_user_id) >= 20
    or (select count(*) from public.software_access_requests
      where user_id = p_user_id and created_at > now() - interval '24 hours') >= 5 then
    raise exception using errcode = 'P0001', message = 'REQUEST_RATE_LIMIT';
  end if;
  insert into public.software_access_requests(user_id, email, device_id, platform, device_name)
    values(p_user_id, lower(btrim(p_email)), p_device_id, p_platform, p_device_name) returning * into result;
  insert into public.software_access_audit(request_id, actor_id, action, resulting_status, resulting_version)
    values(result.id, p_user_id, 'requested', 'pending', result.version);
  return result;
end;
$$;

create function public.software_access_claim_notification(p_request_id uuid)
returns public.software_access_requests
language plpgsql security invoker set search_path = '' as $$
declare result public.software_access_requests;
begin
  update public.software_access_requests
    set notification_claim = gen_random_uuid(), notification_status = 'sending', notification_attempted_at = now()
    where id = p_request_id and status = 'pending'
      and (notification_sent_at is null or notification_sent_at <= now() - interval '24 hours')
      and (notification_attempted_at is null or notification_attempted_at <= now() - interval '15 minutes')
    returning * into result;
  return result;
end;
$$;

create function public.software_access_finish_notification(
  p_request_id uuid, p_claim uuid, p_status text, p_provider_id text default null
) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare changed integer;
begin
  if p_status not in ('sent', 'failed', 'not_configured') then
    raise exception using errcode = '22023', message = 'INVALID_NOTIFICATION_STATUS';
  end if;
  update public.software_access_requests
    set notification_status = p_status, notification_provider_id = p_provider_id,
      notification_sent_at = case when p_status = 'sent' then now() else notification_sent_at end,
      notification_claim = null
    where id = p_request_id and notification_claim = p_claim;
  get diagnostics changed = row_count;
  return changed = 1;
end;
$$;

create function public.software_access_decide(
  p_request_id uuid, p_actor_id uuid, p_status text, p_expected_version integer
) returns public.software_access_requests
language plpgsql security invoker set search_path = '' as $$
declare
  existing public.software_access_requests;
  result public.software_access_requests;
begin
  if p_status not in ('approved', 'denied', 'revoked') or p_expected_version < 1 then
    raise exception using errcode = '22023', message = 'INVALID_DECISION';
  end if;
  select * into existing from public.software_access_requests where id = p_request_id for update;
  if not found then raise exception using errcode = 'P0001', message = 'REQUEST_NOT_FOUND'; end if;
  -- A retry of the immediately preceding owner decision is an idempotent success.
  if existing.version = p_expected_version + 1 and existing.status = p_status
      and existing.decided_by = p_actor_id then return existing; end if;
  if existing.version <> p_expected_version then
    raise exception using errcode = 'P0001', message = 'VERSION_CONFLICT';
  end if;
  if existing.status = p_status then return existing; end if;
  update public.software_access_requests set status = p_status, version = version + 1,
    decided_by = p_actor_id, decided_at = now(), updated_at = now()
    where id = existing.id returning * into result;
  insert into public.software_access_audit(request_id, actor_id, action, previous_status, resulting_status, resulting_version)
    values(result.id, p_actor_id, p_status, existing.status, result.status, result.version);
  return result;
end;
$$;

revoke all on function public.software_access_request_account(uuid,text,text,text,text) from public, anon, authenticated;
revoke all on function public.software_access_claim_notification(uuid) from public, anon, authenticated;
revoke all on function public.software_access_finish_notification(uuid,uuid,text,text) from public, anon, authenticated;
revoke all on function public.software_access_decide(uuid,uuid,text,integer) from public, anon, authenticated;
grant execute on function public.software_access_request_account(uuid,text,text,text,text) to service_role;
grant execute on function public.software_access_claim_notification(uuid) to service_role;
grant execute on function public.software_access_finish_notification(uuid,uuid,text,text) to service_role;
grant execute on function public.software_access_decide(uuid,uuid,text,integer) to service_role;
