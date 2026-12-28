-- Apply separately after 0007. No users, credentials or role assignments seeded.
begin;
create schema reserve_private;
revoke all on schema reserve_private from public,anon,authenticated;
create role evolve_dispatch nologin noinherit;
create table reserve_private.custodians(
  subject uuid primary key references auth.users(id),
  target uuid not null references auth.users(id),
  enabled boolean not null default true,
  check(subject<>target)
);
create table reserve_private.events(
  id uuid primary key default gen_random_uuid(), at timestamptz not null default clock_timestamp(),
  actor uuid not null, target uuid not null, session_id text not null,
  kind text not null, unique(actor,session_id,kind)
);
create table reserve_private.outbox(
  event uuid primary key references reserve_private.events(id),
  attempts integer not null default 0, due timestamptz not null default now(),
  state text not null default 'pending' check(state in ('pending','sending','accepted','failed')),
  lease uuid, provider_id text
);
revoke all on all tables in schema reserve_private from public,anon,authenticated;
grant usage on schema reserve_private to evolve_dispatch;
grant select(id,at,kind) on reserve_private.events to evolve_dispatch;
grant select,update(attempts,due,state,lease,provider_id) on reserve_private.outbox to evolve_dispatch;

create function public.is_reserve_identity() returns boolean language sql stable security definer
set search_path=pg_catalog,pg_temp as $$
  select exists(select 1 from reserve_private.custodians where subject=auth.uid())
$$;
revoke all on function public.is_reserve_identity() from public,anon;
grant execute on function public.is_reserve_identity() to authenticated;

-- Quarantine persists even when disabled. Never fall through into ordinary access.
create function reserve_private.guard() returns trigger language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare u uuid;
begin
  if tg_table_name='custodians' then
    u:=new.subject;
    if tg_op='UPDATE' and (old.subject,old.target) is distinct from (new.subject,new.target) then
      raise exception 'Immutable reserve binding' using errcode='42501';
    end if;
  else u:=new.user_id;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(u::text,381));
  if tg_table_name='custodians' then
    if exists(select from public.platform_admins where user_id=u)
      or exists(select from public.organization_memberships where user_id=u)
      or exists(select from public.artist_memberships where user_id=u)
      or not exists(select from public.platform_admins where user_id=new.target)
      or exists(select from public.invitations i join auth.users a on lower(a.email)=lower(i.email)
                where a.id=u and i.revoked_at is null and i.accepted_at is null and i.expires_at>now()) then
      raise exception 'Reserve must be independent' using errcode='42501';
    end if;
  elsif exists(select from reserve_private.custodians where subject=u) then
    raise exception 'Recovery only' using errcode='42501';
  end if;
  return new;
end $$;
create trigger reserve_exclusive before insert or update on reserve_private.custodians
  for each row execute function reserve_private.guard();
do $$
declare t text;
begin
  foreach t in array array['platform_admins','organization_memberships','artist_memberships'] loop
    execute format('create trigger reserve_exclusive before insert or update on public.%I
      for each row execute function reserve_private.guard()',t);
  end loop;
  foreach t in array array['organizations','organization_memberships','artists','artist_memberships',
    'artist_authorizations','recordings','voice_models','processing_jobs','audit_events',
    'restoration_experiments','invitations','platform_admins'] loop
    execute format('create policy quarantine_reserve on public.%I as restrictive for all to authenticated
      using (not (select public.is_reserve_identity())) with check (not (select public.is_reserve_identity()))',t);
    execute format('revoke truncate,references,trigger on public.%I from public,anon,authenticated',t);
  end loop;
end $$;
create policy quarantine_reserve on storage.objects as restrictive for all to authenticated
  using (not (select public.is_reserve_identity())) with check (not (select public.is_reserve_identity()));

create function reserve_private.no_invitation() returns trigger language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
begin
  if exists(select from auth.users a join reserve_private.custodians r on r.subject=a.id
            where lower(a.email)=lower(new.email)) then
    raise exception 'Recovery only' using errcode='42501';
  end if;
  return new;
end $$;
create trigger reserve_no_invitation before insert or update of email on public.invitations
  for each row execute function reserve_private.no_invitation();

create function reserve_private.emit(actor_id uuid,primary_id uuid,sid text,action text)
returns void language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare event_id uuid;
begin
  insert into reserve_private.events(actor,target,session_id,kind)
    values(actor_id,primary_id,sid,action) on conflict do nothing returning id into event_id;
  if event_id is not null then
    insert into reserve_private.outbox(event) values(event_id);
    insert into public.audit_events(actor_user_id,event_type,resource_type,resource_id,result)
      values(actor_id,'reserve.'||action,'recovery',event_id::text,
        case when action='denied' then 'denied' else 'recorded' end);
  end if;
end $$;

create function public.reserve_action(reason text) returns text language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare binding reserve_private.custodians; sid text; valid boolean;
begin
  select * into binding from reserve_private.custodians where subject=auth.uid() for share;
  if not found then return 'ordinary'; end if;
  sid:=auth.jwt()->>'session_id';
  select exists(select from auth.sessions s join auth.users u on u.id=s.user_id
    join auth.mfa_factors f on f.user_id=u.id and f.id=s.factor_id
    where s.id::text=sid and u.id=binding.subject and u.email_confirmed_at is not null
      and s.aal='aal2' and (s.not_after is null or s.not_after>clock_timestamp())
      and auth.jwt()->>'role'='authenticated' and auth.jwt()->>'aal'='aal2'
      and (auth.jwt()->'amr' @> '[{"method":"password"}]' or auth.jwt()->'amr' @> '["password"]')
      and f.status='verified' and f.factor_type='totp') into valid;
  if not binding.enabled or not valid or reason is null or reason not in
     ('access','lost_mfa','password','role_failure','migration') then
    perform reserve_private.emit(binding.subject,binding.target,coalesce(sid,'missing'),'denied');
    return 'denied';
  end if;
  perform reserve_private.emit(binding.subject,binding.target,sid,reason);
  return case when reason='access' then 'reserve' else 'queued' end;
end $$;
revoke all on all functions in schema reserve_private from public,anon,authenticated;
revoke all on function public.reserve_action(text) from public,anon;
grant execute on function public.reserve_action(text) to authenticated;
commit;
