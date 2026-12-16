-- A raw email capability is sent only to the configured ministry owner.
-- Store a hash, expire it and consume it together with the versioned decision.
create table public.software_access_email_tokens (
  request_id uuid primary key references public.software_access_requests(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  request_version integer not null check (request_version > 0),
  owner_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  consumed_at timestamptz
);
alter table public.software_access_email_tokens enable row level security;
revoke all on public.software_access_email_tokens from public, anon, authenticated;
grant select, insert, update, delete on public.software_access_email_tokens to service_role;

create function public.software_access_issue_email_token(
  p_request_id uuid, p_expected_version integer, p_owner_id uuid,
  p_token_hash text, p_expires_at timestamptz
) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare existing public.software_access_requests;
begin
  if p_token_hash !~ '^[0-9a-f]{64}$' or p_expires_at <= now()
    or p_expires_at > now() + interval '25 hours' then
    raise exception using errcode = '22023', message = 'INVALID_EMAIL_TOKEN';
  end if;
  -- Every mutation locks the request before the token to avoid deadlocks.
  select * into existing from public.software_access_requests where id = p_request_id for update;
  if not found or existing.status <> 'pending' or existing.version <> p_expected_version then return false; end if;
  insert into public.software_access_email_tokens(request_id, token_hash, request_version, owner_id, expires_at)
    values(p_request_id, p_token_hash, p_expected_version, p_owner_id, p_expires_at)
    on conflict(request_id) do update set token_hash = excluded.token_hash,
      request_version = excluded.request_version, owner_id = excluded.owner_id,
      expires_at = excluded.expires_at, created_at = now(), consumed_at = null;
  return true;
end;
$$;

create function public.software_access_review_email_token(p_token_hash text, p_owner_id uuid)
returns jsonb
language sql stable security invoker set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'request', pg_catalog.jsonb_build_object('email', r.email, 'device_name', r.device_name,
      'platform', r.platform, 'created_at', r.created_at),
    'expires_at', t.expires_at)
  from public.software_access_email_tokens t
  join public.software_access_requests r on r.id = t.request_id
  where t.token_hash = p_token_hash and t.owner_id = p_owner_id
    and t.consumed_at is null and t.expires_at > now()
    and r.status = 'pending' and r.version = t.request_version;
$$;

create function public.software_access_decide_email_token(
  p_token_hash text, p_owner_id uuid, p_status text
) returns public.software_access_requests
language plpgsql security invoker set search_path = '' as $$
declare
  token public.software_access_email_tokens;
  existing public.software_access_requests;
  result public.software_access_requests;
  target_request_id uuid;
begin
  if p_status not in ('approved', 'denied') then
    raise exception using errcode = '22023', message = 'INVALID_DECISION';
  end if;
  select t.request_id into target_request_id from public.software_access_email_tokens t
    where t.token_hash = p_token_hash and t.owner_id = p_owner_id;
  if target_request_id is null then raise exception using errcode = 'P0001', message = 'EMAIL_TOKEN_INVALID'; end if;
  select * into existing from public.software_access_requests r where r.id = target_request_id for update;
  select * into token from public.software_access_email_tokens t
    where t.request_id = target_request_id and t.token_hash = p_token_hash and t.owner_id = p_owner_id for update;
  if token.request_id is null or token.consumed_at is not null or token.expires_at <= now()
    or existing.id is null or existing.status <> 'pending' or existing.version <> token.request_version then
    raise exception using errcode = 'P0001', message = 'EMAIL_TOKEN_INVALID';
  end if;
  result := public.software_access_decide(existing.id, p_owner_id, p_status, token.request_version);
  update public.software_access_email_tokens set consumed_at = now() where request_id = existing.id;
  return result;
end;
$$;

create function public.software_access_revoke_email_token(p_request_id uuid, p_token_hash text)
returns void language sql security invoker set search_path = '' as $$
  delete from public.software_access_email_tokens where request_id = p_request_id and token_hash = p_token_hash;
$$;

revoke all on function public.software_access_issue_email_token(uuid,integer,uuid,text,timestamptz) from public, anon, authenticated;
revoke all on function public.software_access_review_email_token(text,uuid) from public, anon, authenticated;
revoke all on function public.software_access_decide_email_token(text,uuid,text) from public, anon, authenticated;
revoke all on function public.software_access_revoke_email_token(uuid,text) from public, anon, authenticated;
grant execute on function public.software_access_issue_email_token(uuid,integer,uuid,text,timestamptz) to service_role;
grant execute on function public.software_access_review_email_token(text,uuid) to service_role;
grant execute on function public.software_access_decide_email_token(text,uuid,text) to service_role;
grant execute on function public.software_access_revoke_email_token(uuid,text) to service_role;
