-- Milestone 3.1: security hardening. FOR REVIEW - do not apply to a live project without approval.
-- Apply to a disposable/staging project first and run supabase/tests/rls_hardening_tests.sql.
--
-- Behavior changes to expect (documented in docs/MILESTONE_3_1.md):
--   * Sensitive writes require an MFA (aal2) session.
--   * Recording metadata, audio uploads/reads and processing jobs require an ACTIVE authorization.
--   * Only artist owners manage artist memberships (managers can no longer self-escalate).
--   * Organizations can only be created by rows in platform_admins; users join by invitation.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function public.is_aal2()
returns boolean
language sql
stable
as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2';
$$;

create table if not exists public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.platform_admins enable row level security;
revoke all on public.platform_admins from anon, authenticated;
-- Intentionally no policies: rows are managed by the project owner via the SQL editor / service role.

create or replace function public.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.platform_admins p where p.user_id = auth.uid());
$$;

-- Active = approved, inside its effective window, and (optionally) covering one of the given uses.
create or replace function public.artist_has_active_authorization(target_artist uuid, uses text[] default null)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.artist_authorizations a
    where a.artist_id = target_artist
      and a.status = 'approved'
      and (a.effective_at is null or a.effective_at <= now())
      and (a.expires_at is null or a.expires_at > now())
      and (uses is null or a.permitted_uses && uses)
  );
$$;

-- Returns the artist uuid from an object path, or null when the first folder is not a uuid.
create or replace function public.storage_artist_id(object_name text)
returns uuid
language sql
immutable
as $$
  select case
    when split_part(object_name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and split_part(object_name, '/', 2) <> ''
    then split_part(object_name, '/', 1)::uuid
    else null
  end;
$$;

create or replace function public.is_org_member_of_artist(target_artist uuid, target_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.artists a
    join public.organization_memberships m on m.organization_id = a.organization_id
    where a.id = target_artist and m.user_id = target_user
  );
$$;

-- ---------------------------------------------------------------------------
-- Controlled enrollment: organization creation and invitations
-- ---------------------------------------------------------------------------

create or replace function public.create_organization(org_name text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  new_org uuid;
begin
  if auth.uid() is null then raise exception 'authentication required'; end if;
  if not public.is_aal2() then raise exception 'multi-factor authentication required'; end if;
  if not public.is_platform_admin() then raise exception 'insufficient permission'; end if;
  if length(trim(org_name)) < 2 then raise exception 'organization name required'; end if;

  insert into public.organizations(name) values (trim(org_name)) returning id into new_org;
  insert into public.organization_memberships(organization_id, user_id, role)
  values (new_org, auth.uid(), 'platform_owner');

  insert into public.audit_events(organization_id, actor_user_id, event_type, resource_type, resource_id, result)
  values (new_org, auth.uid(), 'organization.created', 'organization', new_org::text, 'success');

  return new_org;
end;
$$;

create or replace function public.enroll_artist(target_org uuid, artist_stage_name text, artist_legal_name text default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  new_artist uuid;
begin
  if auth.uid() is null then raise exception 'authentication required'; end if;
  if not public.is_aal2() then raise exception 'multi-factor authentication required'; end if;
  if not public.has_org_role(target_org, array['platform_owner']::public.platform_role[]) then
    raise exception 'insufficient permission';
  end if;
  if length(trim(artist_stage_name)) < 2 then raise exception 'artist stage name required'; end if;

  insert into public.artists(organization_id, stage_name, legal_name, created_by)
  values (target_org, trim(artist_stage_name), nullif(trim(artist_legal_name), ''), auth.uid())
  returning id into new_artist;

  insert into public.artist_memberships(artist_id, user_id, role)
  values (new_artist, auth.uid(), 'artist_owner');

  insert into public.artist_authorizations(artist_id, status)
  values (new_artist, 'draft');

  insert into public.audit_events(organization_id, artist_id, actor_user_id, event_type, resource_type, resource_id, result)
  values (target_org, new_artist, auth.uid(), 'artist.enrolled', 'artist', new_artist::text, 'success');

  return new_artist;
end;
$$;

create table if not exists public.invitations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  artist_id uuid references public.artists(id) on delete cascade,
  email text not null check (email = lower(email) and position('@' in email) > 1),
  role public.platform_role not null check (role <> 'platform_owner'),
  invited_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  accepted_at timestamptz,
  accepted_by uuid references auth.users(id),
  revoked_at timestamptz
);

create unique index if not exists invitations_pending_unique
on public.invitations (organization_id, email, coalesce(artist_id, '00000000-0000-0000-0000-000000000000'::uuid))
where accepted_at is null and revoked_at is null;

alter table public.invitations enable row level security;
revoke insert, update, delete on public.invitations from anon, authenticated;

create policy "org owners can read invitations"
on public.invitations for select
using (public.has_org_role(organization_id, array['platform_owner']::public.platform_role[]));

create or replace function public.create_invitation(
  target_org uuid, invite_email text, invite_role public.platform_role, target_artist uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  new_id uuid;
  normalized text := lower(trim(invite_email));
begin
  if auth.uid() is null then raise exception 'authentication required'; end if;
  if not public.is_aal2() then raise exception 'multi-factor authentication required'; end if;
  if not public.has_org_role(target_org, array['platform_owner']::public.platform_role[]) then
    raise exception 'insufficient permission';
  end if;
  if target_artist is not null and not exists (
    select 1 from public.artists where id = target_artist and organization_id = target_org
  ) then
    raise exception 'artist does not belong to organization';
  end if;

  insert into public.invitations(organization_id, artist_id, email, role, invited_by)
  values (target_org, target_artist, normalized, invite_role, auth.uid())
  returning id into new_id;

  insert into public.audit_events(organization_id, artist_id, actor_user_id, event_type, resource_type, resource_id, result)
  values (target_org, target_artist, auth.uid(), 'invitation.created', 'invitation', new_id::text, 'success');
  return new_id;
end;
$$;

create or replace function public.revoke_invitation(invitation_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  inv public.invitations;
begin
  if not public.is_aal2() then raise exception 'multi-factor authentication required'; end if;
  select * into inv from public.invitations where id = invitation_id;
  if inv.id is null or not public.has_org_role(inv.organization_id, array['platform_owner']::public.platform_role[]) then
    raise exception 'insufficient permission';
  end if;
  update public.invitations set revoked_at = now() where id = invitation_id and accepted_at is null;
  insert into public.audit_events(organization_id, artist_id, actor_user_id, event_type, resource_type, resource_id, result)
  values (inv.organization_id, inv.artist_id, auth.uid(), 'invitation.revoked', 'invitation', invitation_id::text, 'success');
end;
$$;

-- Called by the signed-in user after login. Grants memberships only for a CONFIRMED email
-- that matches an unexpired, unrevoked invitation.
create or replace function public.accept_invitations()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  user_email text;
  inv public.invitations;
  accepted integer := 0;
begin
  if auth.uid() is null then raise exception 'authentication required'; end if;
  select lower(u.email) into user_email
  from auth.users u
  where u.id = auth.uid() and u.email_confirmed_at is not null;
  if user_email is null then return 0; end if;

  for inv in
    select * from public.invitations
    where email = user_email and accepted_at is null and revoked_at is null and expires_at > now()
    for update
  loop
    insert into public.organization_memberships(organization_id, user_id, role)
    values (inv.organization_id, auth.uid(), inv.role)
    on conflict do nothing;

    if inv.artist_id is not null then
      insert into public.artist_memberships(artist_id, user_id, role)
      values (inv.artist_id, auth.uid(), inv.role)
      on conflict do nothing;
    end if;

    update public.invitations set accepted_at = now(), accepted_by = auth.uid() where id = inv.id;
    insert into public.audit_events(organization_id, artist_id, actor_user_id, event_type, resource_type, resource_id, result)
    values (inv.organization_id, inv.artist_id, auth.uid(), 'invitation.accepted', 'invitation', inv.id::text, 'success');
    accepted := accepted + 1;
  end loop;
  return accepted;
end;
$$;

-- ---------------------------------------------------------------------------
-- Membership and authorization administration (MFA, owner-only)
-- ---------------------------------------------------------------------------

drop policy if exists "artist owners and managers can manage memberships" on public.artist_memberships;

create policy "artist owners can add members from their organization"
on public.artist_memberships for insert
with check (
  public.has_artist_role(artist_id, array['artist_owner']::public.platform_role[])
  and public.is_aal2()
  and public.is_org_member_of_artist(artist_id, user_id)
);

create policy "artist owners can change member roles"
on public.artist_memberships for update
using (public.has_artist_role(artist_id, array['artist_owner']::public.platform_role[]) and public.is_aal2())
with check (
  public.has_artist_role(artist_id, array['artist_owner']::public.platform_role[])
  and public.is_aal2()
  and public.is_org_member_of_artist(artist_id, user_id)
);

create policy "artist owners can remove members"
on public.artist_memberships for delete
using (public.has_artist_role(artist_id, array['artist_owner']::public.platform_role[]) and public.is_aal2());

-- Consent administration (approve / revoke) stays available to owners, but only with MFA.
drop policy if exists "owners can manage authorizations" on public.artist_authorizations;
create policy "owners can manage authorizations with mfa"
on public.artist_authorizations for all
using (public.has_artist_role(artist_id, array['artist_owner']::public.platform_role[]) and public.is_aal2())
with check (public.has_artist_role(artist_id, array['artist_owner']::public.platform_role[]) and public.is_aal2());

-- ---------------------------------------------------------------------------
-- Recordings, jobs: require an active authorization
-- ---------------------------------------------------------------------------

drop policy if exists "authorized audio roles can create recording metadata" on public.recordings;
create policy "authorized audio roles can create recording metadata"
on public.recordings for insert
with check (
  public.has_artist_role(artist_id, array['artist_owner','artist_manager','audio_engineer']::public.platform_role[])
  and created_by = auth.uid()
  and public.is_aal2()
  and public.storage_artist_id(storage_path) = artist_id
  and public.artist_has_active_authorization(artist_id)
  and (training_eligible = false or public.artist_has_active_authorization(artist_id, array['model_training']))
);

drop policy if exists "authorized audio roles can update recording metadata" on public.recordings;
create policy "authorized audio roles can update recording metadata"
on public.recordings for update
using (public.has_artist_role(artist_id, array['artist_owner','artist_manager','audio_engineer']::public.platform_role[]))
with check (
  public.has_artist_role(artist_id, array['artist_owner','artist_manager','audio_engineer']::public.platform_role[])
  and public.is_aal2()
  and public.storage_artist_id(storage_path) = artist_id
  and (training_eligible = false or public.artist_has_active_authorization(artist_id, array['model_training']))
);

drop policy if exists "authorized members can create processing jobs" on public.processing_jobs;
create policy "authorized members can create processing jobs"
on public.processing_jobs for insert
with check (
  public.has_artist_role(artist_id, array['artist_owner','artist_manager','audio_engineer','model_engineer']::public.platform_role[])
  and requested_by = auth.uid()
  and public.is_aal2()
  and public.artist_has_active_authorization(artist_id, array['studio_restoration','live_performance'])
  and (model_id is null or exists (
    select 1 from public.voice_models m
    where m.id = model_id and m.artist_id = processing_jobs.artist_id
      and m.status in ('approved','active')
      and public.authorization_is_active(m.authorization_id, m.artist_id)
  ))
  and (input_recording_id is null or exists (
    select 1 from public.recordings r
    where r.id = input_recording_id and r.artist_id = processing_jobs.artist_id
  ))
);

-- ---------------------------------------------------------------------------
-- Storage: limits, content types, active-authorization gating
-- ---------------------------------------------------------------------------

update storage.buckets
set file_size_limit = 209715200,
    allowed_mime_types = array['audio/wav','audio/x-wav','audio/wave','audio/mpeg','audio/flac','audio/x-flac','audio/mp4','audio/aac','audio/ogg']
where id = 'artist-audio';

update storage.buckets
set file_size_limit = 2147483648,
    allowed_mime_types = array['application/octet-stream','application/zip','application/gzip','application/x-tar']
where id = 'artist-models';

drop policy if exists "artist members can read authorized audio objects" on storage.objects;
create policy "artist members can read authorized audio objects"
on storage.objects for select
using (
  bucket_id = 'artist-audio'
  and public.storage_artist_id(name) is not null
  and public.is_artist_member(public.storage_artist_id(name))
  and (
    public.has_artist_role(public.storage_artist_id(name), array['artist_owner']::public.platform_role[])
    or public.artist_has_active_authorization(public.storage_artist_id(name))
  )
);

drop policy if exists "audio roles can upload artist audio" on storage.objects;
create policy "audio roles can upload artist audio"
on storage.objects for insert
with check (
  bucket_id = 'artist-audio'
  and public.storage_artist_id(name) is not null
  and public.is_aal2()
  and public.has_artist_role(public.storage_artist_id(name), array['artist_owner','artist_manager','audio_engineer']::public.platform_role[])
  and public.artist_has_active_authorization(public.storage_artist_id(name))
);

drop policy if exists "audio roles can replace artist audio" on storage.objects;
create policy "audio roles can replace artist audio"
on storage.objects for update
using (
  bucket_id = 'artist-audio'
  and public.storage_artist_id(name) is not null
  and public.has_artist_role(public.storage_artist_id(name), array['artist_owner','artist_manager','audio_engineer']::public.platform_role[])
)
with check (
  bucket_id = 'artist-audio'
  and public.storage_artist_id(name) is not null
  and public.is_aal2()
  and public.has_artist_role(public.storage_artist_id(name), array['artist_owner','artist_manager','audio_engineer']::public.platform_role[])
  and public.artist_has_active_authorization(public.storage_artist_id(name))
);

drop policy if exists "model engineers can upload model objects" on storage.objects;
create policy "model engineers can upload model objects"
on storage.objects for insert
with check (
  bucket_id = 'artist-models'
  and public.storage_artist_id(name) is not null
  and public.is_aal2()
  and public.has_artist_role(public.storage_artist_id(name), array['artist_owner','model_engineer']::public.platform_role[])
  and public.artist_has_active_authorization(public.storage_artist_id(name))
);

-- Authorization documents stay uploadable/readable by owners even when no authorization is active
-- (they are what creates one); uploads additionally require MFA.
drop policy if exists "artist owners can upload authorization docs" on storage.objects;
create policy "artist owners can upload authorization docs"
on storage.objects for insert
with check (
  bucket_id = 'authorization-docs'
  and public.storage_artist_id(name) is not null
  and public.is_aal2()
  and public.has_artist_role(public.storage_artist_id(name), array['artist_owner']::public.platform_role[])
);

-- ---------------------------------------------------------------------------
-- Audit: membership changes logged, audit table strictly append-only
-- ---------------------------------------------------------------------------

create or replace function public.log_membership_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  aid uuid;
  oid uuid;
  uid uuid;
begin
  uid := coalesce(new.user_id, old.user_id);
  if tg_table_name = 'artist_memberships' then
    aid := coalesce(new.artist_id, old.artist_id);
    select organization_id into oid from public.artists where id = aid;
  else
    oid := coalesce(new.organization_id, old.organization_id);
  end if;
  insert into public.audit_events(organization_id, artist_id, actor_user_id, event_type, resource_type, resource_id, result, metadata)
  values (oid, aid, auth.uid(), tg_table_name || '.' || lower(tg_op), tg_table_name, uid::text, 'success',
          jsonb_build_object('operation', tg_op, 'role', coalesce(new.role, old.role)));
  return coalesce(new, old);
end;
$$;

create trigger audit_artist_memberships
after insert or update or delete on public.artist_memberships
for each row execute function public.log_membership_change();

create trigger audit_organization_memberships
after insert or update or delete on public.organization_memberships
for each row execute function public.log_membership_change();

revoke insert, update, delete, truncate on public.audit_events from anon, authenticated;

create or replace function public.block_audit_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'audit_events is append-only';
end;
$$;

create trigger audit_events_no_update_delete
before update or delete on public.audit_events
for each row execute function public.block_audit_mutation();

create trigger audit_events_no_truncate
before truncate on public.audit_events
for each statement execute function public.block_audit_mutation();

-- ---------------------------------------------------------------------------
-- Function privileges: nothing callable by anonymous clients
-- ---------------------------------------------------------------------------

revoke execute on function
  public.is_org_member(uuid),
  public.is_artist_member(uuid),
  public.has_artist_role(uuid, public.platform_role[]),
  public.has_org_role(uuid, public.platform_role[]),
  public.authorization_is_active(uuid, uuid),
  public.artist_has_active_authorization(uuid, text[]),
  public.is_org_member_of_artist(uuid, uuid),
  public.is_platform_admin(),
  public.is_aal2(),
  public.create_organization(text),
  public.enroll_artist(uuid, text, text),
  public.create_invitation(uuid, text, public.platform_role, uuid),
  public.revoke_invitation(uuid),
  public.accept_invitations()
from public, anon;

grant execute on function
  public.is_org_member(uuid),
  public.is_artist_member(uuid),
  public.has_artist_role(uuid, public.platform_role[]),
  public.has_org_role(uuid, public.platform_role[]),
  public.authorization_is_active(uuid, uuid),
  public.artist_has_active_authorization(uuid, text[]),
  public.is_org_member_of_artist(uuid, uuid),
  public.is_platform_admin(),
  public.is_aal2(),
  public.create_organization(text),
  public.enroll_artist(uuid, text, text),
  public.create_invitation(uuid, text, public.platform_role, uuid),
  public.revoke_invitation(uuid),
  public.accept_invitations()
to authenticated;

revoke execute on function public.log_sensitive_change() from public, anon, authenticated;
revoke execute on function public.log_membership_change() from public, anon, authenticated;
