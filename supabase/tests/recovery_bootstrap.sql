-- Disposable 0007 rehearsal. Keep the reserve binding through the coordinated cutover.
insert into auth.users(id,email,role,email_confirmed_at)
 values ('71000000-0000-4000-8000-000000000001','reserve@example.test','authenticated',now()),
 ('71000000-0000-4000-8000-000000000002','primary@example.test','authenticated',now());
insert into public.platform_admins(user_id) values ('71000000-0000-4000-8000-000000000002');
insert into reserve_private.custodians(subject,target)
 values ('71000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000002');
insert into auth.mfa_factors(id,user_id,factor_type,status)
 select id,id,'totp','verified' from auth.users;
insert into auth.sessions(id,user_id,factor_id,aal)
 select id,id,id,'aal2' from auth.users;
create function pg_temp.reserve_test() returns void language plpgsql as $$
declare r uuid:='71000000-0000-4000-8000-000000000001';
        a uuid:='71000000-0000-4000-8000-000000000002';
begin
  perform set_config('request.jwt.claims',json_build_object('sub',a,'session_id',a,'role','authenticated','aal','aal2',
    'amr',json_build_array('password'))::text,true);
  set local role authenticated;
  assert public.is_platform_admin() and public.reserve_action('access')='ordinary';
  raise notice 'PASS primary preserved';
  perform set_config('request.jwt.claims',json_build_object('sub',r,'session_id',r,'role','authenticated','aal','aal1',
    'amr',json_build_array('password'))::text,true);
  assert public.reserve_action('access')='denied';
  raise notice 'PASS reserve requires AAL2';
  perform set_config('request.jwt.claims',json_build_object('sub',r,'session_id',r,'role','authenticated','aal','aal2',
    'amr',json_build_array('password'))::text,true);
  perform set_config('request.jwt.claims',json_build_object('sub',r,'session_id',r,'role','authenticated','aal','aal2',
    'amr',json_build_array('otp'))::text,true);
  assert public.reserve_action('access')='denied';
  raise notice 'PASS reserve requires independent password proof';
  perform set_config('request.jwt.claims',json_build_object('sub',r,'session_id',r,'role','authenticated','aal','aal2',
    'amr',json_build_array('password'))::text,true);
  reset role;
  update auth.sessions set factor_id=a where user_id=r;
  set local role authenticated;
  assert public.reserve_action('access')='denied';
  raise notice 'PASS primary factor rejected for reserve';
  reset role;
  update auth.sessions set factor_id=r where user_id=r;
  set local role authenticated;
  assert public.reserve_action('access')='reserve';
  assert public.reserve_action('role_failure')='queued';
  assert public.reserve_action('grant_admin')='denied';
  assert not public.is_platform_admin();
  raise notice 'PASS reserve limited to review';
  assert not exists(select from public.organizations) and not exists(select from public.recordings)
    and not exists(select from public.voice_models) and not exists(select from storage.objects);
  raise notice 'PASS reserve quarantined';
  begin
    perform public.create_organization('forbidden');
    raise exception 'unexpected success' using errcode='XX000';
  exception when raise_exception or insufficient_privilege then null; end;
  reset role;
  begin
    insert into public.platform_admins(user_id) values (r);
    raise exception 'unexpected promotion';
  exception when insufficient_privilege then null; end;
  assert (select count(*) from reserve_private.outbox)=3;
  assert (select count(*) from reserve_private.events where target=a)=3;
  assert (select count(*) from public.audit_events where resource_type='recovery')=3;
  raise notice 'PASS atomic notifications deduplicated';
  perform set_config('request.jwt.claims','{}',true);
end $$;
select pg_temp.reserve_test();
