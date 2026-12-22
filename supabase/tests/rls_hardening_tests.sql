-- Automated RLS / security tests for a DISPOSABLE Supabase (or local Postgres + Supabase schema) project.
--
--   NEVER run against production or any project that holds real artist data.
--
-- Prerequisites: migrations 0001-0007 applied. Run as the `postgres` role (SQL editor or psql):
--   psql "$DISPOSABLE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls_hardening_tests.sql
--
-- The script runs in one transaction and ends with ROLLBACK, so no data persists.
-- Any failed assertion raises an exception (non-zero exit with ON_ERROR_STOP).

begin;
set local plpgsql.check_asserts = on;

-- Fixture ids -----------------------------------------------------------------------------
create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('owner_a',   '00000000-0000-4000-8000-0000000000a1'),
  ('manager_a', '00000000-0000-4000-8000-0000000000a2'),
  ('viewer_a',  '00000000-0000-4000-8000-0000000000a3'),
  ('owner_b',   '00000000-0000-4000-8000-0000000000b1'),
  ('outsider',  '00000000-0000-4000-8000-0000000000c1'),
  ('invitee',   '00000000-0000-4000-8000-0000000000d1'),
  ('invitee_unconfirmed', '00000000-0000-4000-8000-0000000000d2'),
  ('admin',     '00000000-0000-4000-8000-0000000000e1'),
  ('org_a',     '00000000-0000-4000-8000-00000000f0a1'),
  ('org_b',     '00000000-0000-4000-8000-00000000f0b1'),
  ('artist_a',  '00000000-0000-4000-8000-0000000a0a01'),
  ('artist_b',  '00000000-0000-4000-8000-0000000a0b01'),
  ('artist_c',  '00000000-0000-4000-8000-0000000a0c01'),
  ('auth_a',    '00000000-0000-4000-8000-00000000aa01'),
  ('auth_b',    '00000000-0000-4000-8000-00000000ab01'),
  ('auth_c_expired', '00000000-0000-4000-8000-00000000ac01');
grant select on ids to public;

create function pg_temp.id(n text) returns uuid language sql as $$ select id from ids where name = n $$;

-- Impersonation helpers -------------------------------------------------------------------
create function pg_temp.as_user(n text, aal text default 'aal2') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', pg_temp.id(n), 'role', 'authenticated', 'aal', aal)::text, true);
  execute 'set local role authenticated';
end $$;

create function pg_temp.as_anon() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  execute 'set local role anon';
end $$;

create function pg_temp.as_admin() returns void language plpgsql as $$
begin
  execute 'reset role';
end $$;

create function pg_temp.expect_denied(label text, stmt text) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate not in ('42501','P0001','23514','23505') then raise; end if;
    if label = 'model consent must match artist' and sqlstate <> '23514' then raise; end if;
    raise notice 'PASS (denied): %  [%]', label, sqlerrm;
    return;
  end;
  raise exception 'FAIL (was allowed): %', label;
end $$;

create function pg_temp.expect_ok(label text, stmt text) returns void language plpgsql as $$
begin
  execute stmt;
  raise notice 'PASS (allowed): %', label;
exception when others then
  raise exception 'FAIL (was denied): %  [%]', label, sqlerrm;
end $$;

create function pg_temp.expect_count(label text, stmt text, expected bigint) returns void language plpgsql as $$
declare actual bigint;
begin
  -- Keep data-modifying WITH clauses at the top level.
  execute stmt;
  get diagnostics actual = row_count;
  if actual <> expected then raise exception 'FAIL: % expected % rows, got %', label, expected, actual; end if;
  raise notice 'PASS (% rows): %', actual, label;
end $$;

-- Seed (as postgres; bypasses RLS) --------------------------------------------------------
insert into auth.users (id, email, aud, role, email_confirmed_at, instance_id)
select id, name || '@example.test', 'authenticated', 'authenticated',
       case when name = 'invitee_unconfirmed' then null else now() end,
       '00000000-0000-0000-0000-000000000000'
from ids where name in ('owner_a','manager_a','viewer_a','owner_b','outsider','invitee','invitee_unconfirmed','admin');

insert into public.organizations(id, name) values (pg_temp.id('org_a'), 'Org A'), (pg_temp.id('org_b'), 'Org B');
insert into public.organization_memberships(organization_id, user_id, role) values
  (pg_temp.id('org_a'), pg_temp.id('owner_a'),   'platform_owner'),
  (pg_temp.id('org_a'), pg_temp.id('manager_a'), 'artist_manager'),
  (pg_temp.id('org_a'), pg_temp.id('viewer_a'),  'viewer'),
  (pg_temp.id('org_b'), pg_temp.id('owner_b'),   'platform_owner');
insert into public.artists(id, organization_id, stage_name, created_by) values
  (pg_temp.id('artist_a'), pg_temp.id('org_a'), 'Artist A', pg_temp.id('owner_a')),
  (pg_temp.id('artist_b'), pg_temp.id('org_b'), 'Artist B', pg_temp.id('owner_b')),
  (pg_temp.id('artist_c'), pg_temp.id('org_a'), 'Artist C (expired consent)', pg_temp.id('owner_a'));
insert into public.artist_memberships(artist_id, user_id, role) values
  (pg_temp.id('artist_a'), pg_temp.id('owner_a'),   'artist_owner'),
  (pg_temp.id('artist_a'), pg_temp.id('manager_a'), 'artist_manager'),
  (pg_temp.id('artist_a'), pg_temp.id('viewer_a'),  'viewer'),
  (pg_temp.id('artist_c'), pg_temp.id('owner_a'),   'artist_owner'),
  (pg_temp.id('artist_b'), pg_temp.id('owner_b'),   'artist_owner');
insert into public.artist_authorizations(id, artist_id, status, permitted_uses, effective_at, expires_at) values
  (pg_temp.id('auth_a'), pg_temp.id('artist_a'), 'approved', '{studio_restoration,live_performance}', now() - interval '1 day', now() + interval '30 days'),
  (pg_temp.id('auth_b'), pg_temp.id('artist_b'), 'approved', '{studio_restoration}', now() - interval '1 day', null),
  (pg_temp.id('auth_c_expired'), pg_temp.id('artist_c'), 'approved', '{studio_restoration}', now() - interval '30 days', now() - interval '1 day');
insert into public.recordings(artist_id, title, storage_path, created_by)
values (pg_temp.id('artist_b'), 'B secret', pg_temp.id('artist_b')::text || '/x/b.wav', pg_temp.id('owner_b'));
insert into storage.objects(bucket_id, name, owner)
values ('artist-audio', pg_temp.id('artist_b')::text || '/x/b.wav', pg_temp.id('owner_b')),
       ('artist-audio', pg_temp.id('artist_a')::text || '/x/a.wav', pg_temp.id('owner_a'));
insert into public.platform_admins(user_id) values (pg_temp.id('admin'));

-- 1. authorization_is_active ---------------------------------------------------------------
select pg_temp.as_admin();
do $$ begin
  assert public.authorization_is_active(pg_temp.id('auth_a'), pg_temp.id('artist_a')), 'approved auth is active';
  assert not public.authorization_is_active(pg_temp.id('auth_a'), pg_temp.id('artist_b')), 'auth must match artist';
  assert not public.authorization_is_active(pg_temp.id('auth_c_expired'), pg_temp.id('artist_c')), 'expired auth inactive';
  update public.artist_authorizations set status = 'revoked' where id = pg_temp.id('auth_b');
  assert not public.authorization_is_active(pg_temp.id('auth_b'), pg_temp.id('artist_b')), 'revoked auth inactive';
  update public.artist_authorizations set status = 'approved' where id = pg_temp.id('auth_b');
  raise notice 'PASS: authorization_is_active (approved / mismatched / expired / revoked)';
end $$;

-- 2. Cross-artist isolation ----------------------------------------------------------------
select pg_temp.as_user('owner_a');
select pg_temp.expect_count('owner_a sees only own artists', 'select 1 from public.artists', 2);
select pg_temp.expect_count('owner_a sees only org_a', 'select 1 from public.organizations', 1);
select pg_temp.expect_ok('owner can register own model', $sql$
  insert into public.voice_models(artist_id,name,version,storage_path,authorization_id)
  values(pg_temp.id('artist_a'),'Synthetic','1',pg_temp.id('artist_a')::text || '/test',pg_temp.id('auth_a'))
$sql$);
select pg_temp.as_user('owner_b');
select pg_temp.expect_count('other owner cannot see model', 'select 1 from public.voice_models', 0);
select pg_temp.as_user('owner_a');
select pg_temp.expect_denied('model consent must match artist', $sql$
  insert into public.voice_models(artist_id,name,version,storage_path,authorization_id)
  values(pg_temp.id('artist_a'),'Synthetic','2',pg_temp.id('artist_a')::text || '/test2',pg_temp.id('auth_b'))
$sql$);
select pg_temp.expect_count('owner_a cannot see artist_b', format('select 1 from public.artists where id = %L', pg_temp.id('artist_b')), 0);
select pg_temp.expect_count('owner_a cannot see artist_b recordings', format('select 1 from public.recordings where artist_id = %L', pg_temp.id('artist_b')), 0);
select pg_temp.expect_count('owner_a cannot read artist_b audio object', format('select 1 from storage.objects where bucket_id = ''artist-audio'' and name like %L', pg_temp.id('artist_b')::text || '/%'), 0);
select pg_temp.expect_count('owner_a can read artist_a audio object (active auth)', format('select 1 from storage.objects where bucket_id = ''artist-audio'' and name like %L', pg_temp.id('artist_a')::text || '/%'), 1);
select pg_temp.expect_count('owner_a cannot read artist_b authorizations', format('select 1 from public.artist_authorizations where artist_id = %L', pg_temp.id('artist_b')), 0);
select pg_temp.expect_denied('owner_a cannot insert recording for artist_b', format(
  'insert into public.recordings(artist_id,title,storage_path,created_by) values (%L,%L,%L,%L)',
  pg_temp.id('artist_b'), 't', pg_temp.id('artist_b')::text || '/y/z.wav', pg_temp.id('owner_a')));
select pg_temp.expect_denied('owner_a cannot upload into artist_b folder', format(
  'insert into storage.objects(bucket_id,name,owner) values (''artist-audio'',%L,%L)', pg_temp.id('artist_b')::text || '/n/q.wav', pg_temp.id('owner_a')));

-- 3. Recordings / uploads require MFA, role and ACTIVE authorization ------------------------
select pg_temp.as_user('owner_a');
select pg_temp.expect_ok('owner_a (aal2, active auth) can insert recording', format(
  'insert into public.recordings(artist_id,title,storage_path,created_by) values (%L,%L,%L,%L)',
  pg_temp.id('artist_a'), 'ok', pg_temp.id('artist_a')::text || '/1/ok.wav', pg_temp.id('owner_a')));
select pg_temp.expect_denied('recording path must start with artist id', format(
  'insert into public.recordings(artist_id,title,storage_path,created_by) values (%L,%L,%L,%L)',
  pg_temp.id('artist_a'), 'bad', pg_temp.id('artist_b')::text || '/1/bad.wav', pg_temp.id('owner_a')));
select pg_temp.expect_denied('training_eligible requires model_training use', format(
  'insert into public.recordings(artist_id,title,storage_path,created_by,training_eligible) values (%L,%L,%L,%L,true)',
  pg_temp.id('artist_a'), 'train', pg_temp.id('artist_a')::text || '/2/t.wav', pg_temp.id('owner_a')));
select pg_temp.expect_ok('owner_a (aal2) can upload audio object', format(
  'insert into storage.objects(bucket_id,name,owner) values (''artist-audio'',%L,%L)', pg_temp.id('artist_a')::text || '/3/u.wav', pg_temp.id('owner_a')));

select pg_temp.as_user('owner_a', 'aal1');
select pg_temp.expect_denied('aal1 cannot insert recording', format(
  'insert into public.recordings(artist_id,title,storage_path,created_by) values (%L,%L,%L,%L)',
  pg_temp.id('artist_a'), 'x', pg_temp.id('artist_a')::text || '/4/x.wav', pg_temp.id('owner_a')));
select pg_temp.expect_denied('aal1 cannot upload audio object', format(
  'insert into storage.objects(bucket_id,name,owner) values (''artist-audio'',%L,%L)', pg_temp.id('artist_a')::text || '/5/x.wav', pg_temp.id('owner_a')));

select pg_temp.as_user('owner_a');
select pg_temp.expect_denied('expired authorization blocks recording insert', format(
  'insert into public.recordings(artist_id,title,storage_path,created_by) values (%L,%L,%L,%L)',
  pg_temp.id('artist_c'), 'x', pg_temp.id('artist_c')::text || '/1/x.wav', pg_temp.id('owner_a')));
select pg_temp.expect_denied('expired authorization blocks audio upload', format(
  'insert into storage.objects(bucket_id,name,owner) values (''artist-audio'',%L,%L)', pg_temp.id('artist_c')::text || '/1/x.wav', pg_temp.id('owner_a')));
select pg_temp.expect_denied('expired authorization blocks processing job', format(
  'insert into public.processing_jobs(artist_id,requested_by) values (%L,%L)', pg_temp.id('artist_c'), pg_temp.id('owner_a')));
select pg_temp.expect_ok('active authorization allows processing job', format(
  'insert into public.processing_jobs(artist_id,requested_by) values (%L,%L)', pg_temp.id('artist_a'), pg_temp.id('owner_a')));

select pg_temp.as_user('viewer_a');
select pg_temp.expect_denied('viewer cannot insert recording', format(
  'insert into public.recordings(artist_id,title,storage_path,created_by) values (%L,%L,%L,%L)',
  pg_temp.id('artist_a'), 'v', pg_temp.id('artist_a')::text || '/9/v.wav', pg_temp.id('viewer_a')));
select pg_temp.expect_denied('viewer cannot create processing job', format(
  'insert into public.processing_jobs(artist_id,requested_by) values (%L,%L)', pg_temp.id('artist_a'), pg_temp.id('viewer_a')));

-- 4. Consent administration is preserved (owner, MFA) and role-limited -----------------------
select pg_temp.as_user('owner_a');
select pg_temp.expect_ok('owner can revoke authorization with MFA', format(
  'update public.artist_authorizations set status = ''revoked'' where id = %L', pg_temp.id('auth_a')));
select pg_temp.expect_denied('revoked authorization blocks audio upload', format(
  'insert into storage.objects(bucket_id,name,owner) values (''artist-audio'',%L,%L)', pg_temp.id('artist_a')::text || '/6/x.wav', pg_temp.id('owner_a')));
select pg_temp.as_admin();
update public.artist_authorizations set status = 'approved' where id = pg_temp.id('auth_a');

select pg_temp.as_user('owner_a', 'aal1');
select pg_temp.expect_count('aal1 cannot revoke authorization (0 rows updated)',
  format('with u as (update public.artist_authorizations set status = ''revoked'' where id = %L returning 1) select * from u', pg_temp.id('auth_a')), 0);

select pg_temp.as_user('manager_a');
select pg_temp.expect_count('manager cannot change authorization (0 rows updated)',
  format('with u as (update public.artist_authorizations set status = ''revoked'' where id = %L returning 1) select * from u', pg_temp.id('auth_a')), 0);

-- 5. Membership escalation ------------------------------------------------------------------
select pg_temp.as_user('manager_a');
select pg_temp.expect_count('manager cannot grant themselves artist_owner (0 rows updated)', format(
  'with u as (update public.artist_memberships set role = ''artist_owner'' where artist_id = %L and user_id = %L returning 1) select * from u',
  pg_temp.id('artist_a'), pg_temp.id('manager_a')), 0);
select pg_temp.expect_denied('manager cannot add members', format(
  'insert into public.artist_memberships(artist_id,user_id,role) values (%L,%L,''viewer'')', pg_temp.id('artist_a'), pg_temp.id('viewer_a')));
select pg_temp.as_user('owner_a');
select pg_temp.expect_denied('owner cannot add a user outside the organization', format(
  'insert into public.artist_memberships(artist_id,user_id,role) values (%L,%L,''viewer'')', pg_temp.id('artist_a'), pg_temp.id('outsider')));

-- 6. Controlled enrollment ---------------------------------------------------------------------
select pg_temp.as_user('owner_a');
select pg_temp.expect_denied('non-admin cannot create organization', 'select public.create_organization(''Rogue Org'')');
select pg_temp.as_user('outsider');
select pg_temp.expect_denied('outsider cannot create organization', 'select public.create_organization(''Rogue Org'')');
select pg_temp.as_user('admin', 'aal1');
select pg_temp.expect_denied('platform admin needs MFA to create organization', 'select public.create_organization(''Admin Org'')');
select pg_temp.as_user('admin');
select pg_temp.expect_ok('platform admin with MFA can create organization', 'select public.create_organization(''Admin Org'')');

select pg_temp.as_user('owner_a');
select pg_temp.expect_ok('org owner can invite by email', format(
  'select public.create_invitation(%L, ''invitee@example.test'', ''audio_engineer'', %L)', pg_temp.id('org_a'), pg_temp.id('artist_a')));
select pg_temp.expect_ok('org owner can invite unconfirmed address', format(
  'select public.create_invitation(%L, ''invitee_unconfirmed@example.test'', ''viewer'', %L)', pg_temp.id('org_a'), pg_temp.id('artist_a')));
select pg_temp.expect_denied('cannot invite as platform_owner', format(
  'select public.create_invitation(%L, ''x@example.test'', ''platform_owner'', null)', pg_temp.id('org_a')));
select pg_temp.expect_denied('cannot invite into another organization', format(
  'select public.create_invitation(%L, ''x@example.test'', ''viewer'', null)', pg_temp.id('org_b')));
select pg_temp.expect_denied('cannot insert into invitations directly', format(
  'insert into public.invitations(organization_id,email,role,invited_by) values (%L,''z@example.test'',''viewer'',%L)', pg_temp.id('org_a'), pg_temp.id('owner_a')));

select pg_temp.as_user('manager_a');
select pg_temp.expect_denied('manager cannot invite', format(
  'select public.create_invitation(%L, ''m@example.test'', ''viewer'', null)', pg_temp.id('org_a')));

select pg_temp.as_user('invitee');
select pg_temp.expect_ok('invitee accepts', 'select public.accept_invitations()');
select pg_temp.expect_count('invitee now has artist membership', format(
  'select 1 from public.artist_memberships where artist_id = %L and user_id = %L and role = ''audio_engineer''', pg_temp.id('artist_a'), pg_temp.id('invitee')), 1);
select pg_temp.as_user('invitee_unconfirmed');
select pg_temp.expect_ok('unconfirmed email calls accept', 'select public.accept_invitations()');
select pg_temp.expect_count('unconfirmed email gets no membership', format(
  'select 1 from public.artist_memberships where user_id = %L', pg_temp.id('invitee_unconfirmed')), 0);
select pg_temp.as_user('outsider');
select pg_temp.expect_ok('outsider accept is a no-op', 'select public.accept_invitations()');
select pg_temp.expect_count('outsider gains nothing', format(
  'select 1 from public.organization_memberships where user_id = %L', pg_temp.id('outsider')), 0);

-- 7. Audit log is append-only -----------------------------------------------------------------
select pg_temp.as_user('owner_a');
select pg_temp.expect_denied('authenticated cannot update audit_events', 'update public.audit_events set result = ''tampered''');
select pg_temp.expect_denied('authenticated cannot delete audit_events', 'delete from public.audit_events');
select pg_temp.expect_denied('authenticated cannot insert audit_events',
  'insert into public.audit_events(event_type,result) values (''forged'',''success'')');
select pg_temp.as_admin();
select pg_temp.expect_denied('even postgres cannot update audit_events', 'update public.audit_events set result = ''tampered''');
select pg_temp.expect_denied('even postgres cannot truncate audit_events', 'truncate public.audit_events');
do $$ begin
  assert exists (select 1 from public.audit_events where event_type = 'artist_memberships.insert'), 'membership changes are audited';
  assert exists (select 1 from public.audit_events where event_type = 'invitation.accepted'), 'invitation acceptance is audited';
  raise notice 'PASS: membership and invitation events were audited';
end $$;

-- 8. Anonymous clients ------------------------------------------------------------------------
select pg_temp.as_anon();
select pg_temp.expect_denied('anon cannot call create_organization', 'select public.create_organization(''x'')');
select pg_temp.expect_denied('anon cannot call accept_invitations', 'select public.accept_invitations()');
select pg_temp.expect_denied('anon cannot read artists', 'select * from public.artists');

-- 9. Storage bucket configuration --------------------------------------------------------------
select pg_temp.as_admin();
do $$ begin
  assert not exists (select 1 from storage.buckets where id in ('artist-audio','artist-models','authorization-docs') and public), 'buckets are private';
  assert (select file_size_limit from storage.buckets where id = 'artist-audio') <= 209715200, 'audio size cap';
  assert (select allowed_mime_types from storage.buckets where id = 'artist-models') is not null, 'model mime allow-list';
  raise notice 'PASS: bucket privacy and limits';
end $$;

-- 10. Exact model binding and lifecycle. Fail on unexpected SQLSTATEs.
select pg_temp.as_admin();
insert into public.artist_authorizations(artist_id,status,permitted_uses)
values (pg_temp.id('artist_c'),'approved','{studio_restoration}'),
       (pg_temp.id('artist_a'),'approved','{studio_restoration}');
insert into ids select 'other_' || case when artist_id=pg_temp.id('artist_a') then 'a' else 'c' end,id
  from public.artist_authorizations where artist_id in (pg_temp.id('artist_a'),pg_temp.id('artist_c'))
  and id not in (pg_temp.id('auth_a'),pg_temp.id('auth_c_expired'));
insert into ids select 'model',id from public.voice_models where name='Synthetic';
create function pg_temp.add_model(grant_id uuid, artist uuid default pg_temp.id('artist_a'))
returns void language sql as $$
  insert into public.voice_models(artist_id,name,version,storage_path,authorization_id)
  values(artist,'Probe',gen_random_uuid()::text,artist::text || '/' || gen_random_uuid(),grant_id)
$$;
create function pg_temp.use_model() returns void language sql as $$
  insert into public.processing_jobs(artist_id,requested_by,model_id)
  values(pg_temp.id('artist_a'),pg_temp.id('owner_a'),pg_temp.id('model'))
$$;
create function pg_temp.reject(label text, stmt text, expected text default '23514')
returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate <> expected then raise; end if;
    return;
  end;
  raise exception 'FAIL (was allowed): %', label;
end $$;

select pg_temp.as_user('owner_a');
select pg_temp.reject('same organization, different artist', $$select pg_temp.add_model(pg_temp.id('other_c'))$$);
select pg_temp.reject('missing grant', $$select pg_temp.add_model(null)$$);
select pg_temp.reject('expired grant', $$select pg_temp.add_model(pg_temp.id('auth_c_expired'),pg_temp.id('artist_c'))$$);
select pg_temp.reject('change artist', $$update public.voice_models set artist_id=pg_temp.id('artist_c')$$);
select pg_temp.reject('swap grant', $$update public.voice_models set authorization_id=pg_temp.id('other_a')$$);
select pg_temp.reject('swap organization', $$update public.artists set organization_id=pg_temp.id('org_b') where id=pg_temp.id('artist_a')$$);
select pg_temp.reject('transfer consent', $$update public.artist_authorizations set artist_id=pg_temp.id('artist_c') where id=pg_temp.id('auth_a')$$);
select pg_temp.reject('inactive model', 'select pg_temp.use_model()');
select pg_temp.as_user('viewer_a');
select pg_temp.reject('viewer write', $$select pg_temp.add_model(pg_temp.id('auth_a'))$$,'42501');
select pg_temp.as_user('owner_a','aal1');
select pg_temp.reject('low assurance write', $$select pg_temp.add_model(pg_temp.id('auth_a'))$$,'42501');
select pg_temp.expect_count('low assurance approval', $$update public.voice_models set status='approved'$$,0);
select pg_temp.as_user('owner_a');
select pg_temp.expect_count('owner approval', $$update public.voice_models set status='approved'$$,1);
select pg_temp.expect_ok('authorized use','select pg_temp.use_model()');
select pg_temp.expect_count('locking reads held through transaction', $$
  select distinct relation from pg_locks where pid=pg_backend_pid() and granted
    and mode='RowShareLock' and relation in ('public.voice_models'::regclass,'public.artist_authorizations'::regclass)
$$,2);
select pg_temp.reject('unregistered model path', $$insert into storage.objects(bucket_id,name,owner)
  values ('artist-models',pg_temp.id('artist_a')::text || '/unknown',auth.uid())$$,'42501');
select pg_temp.expect_ok('model upload', $$insert into storage.objects(bucket_id,name,owner)
  values ('artist-models',pg_temp.id('artist_a')::text || '/test',auth.uid())$$);
select pg_temp.expect_count('model visible', $$select 1 from storage.objects where bucket_id='artist-models'$$,1);

select pg_temp.as_admin();
set local role service_role;
select pg_temp.reject('service cross-org', $$select pg_temp.add_model(pg_temp.id('auth_b'))$$);
select pg_temp.expect_ok('service valid', $$select pg_temp.add_model(pg_temp.id('other_a'))$$);
select pg_temp.reject('service reassignment', $$update public.voice_models set authorization_id=pg_temp.id('auth_b')$$);
select pg_temp.reject('experiment mismatch', $$insert into public.restoration_experiments
  (artist_id,created_by,name,current_recording_id,historical_recording_id,authorization_id,model_id)
  values(pg_temp.id('artist_a'),pg_temp.id('owner_a'),'probe',gen_random_uuid(),gen_random_uuid(),pg_temp.id('other_a'),pg_temp.id('model'))$$);
reset role;
update public.artist_authorizations set status='revoked' where id=pg_temp.id('auth_a');
select pg_temp.reject('privileged revoked write', $$select pg_temp.add_model(pg_temp.id('auth_a'))$$);
select pg_temp.reject('revoked job update', $$update public.processing_jobs set status='processing' where model_id is not null$$);
select pg_temp.as_user('owner_a');
select pg_temp.reject('revoked use','select pg_temp.use_model()');
select pg_temp.expect_count('revoked download', $$select 1 from storage.objects where bucket_id='artist-models'$$,0);
select pg_temp.expect_count('history retained', $$select 1 from public.voice_models where id=pg_temp.id('model')$$,1);
select pg_temp.as_admin();
-- Expire after transaction start to catch stale transaction timestamps.
update public.artist_authorizations set status='approved', expires_at=clock_timestamp() where id=pg_temp.id('auth_a');
set local role service_role;
select pg_temp.reject('service expired use','select pg_temp.use_model()');
reset role;
select pg_temp.as_user('owner_a');
select pg_temp.reject('expired use','select pg_temp.use_model()');
select pg_temp.reject('expired approval', $$update public.voice_models set status='active' where id=pg_temp.id('model')$$);
select pg_temp.expect_count('expired download', $$select 1 from storage.objects where bucket_id='artist-models'$$,0);
select pg_temp.as_admin();

select 'security suite complete' as result;
rollback;
