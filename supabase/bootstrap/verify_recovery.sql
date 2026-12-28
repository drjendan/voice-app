-- Included before COMMIT by prepare.mjs. OID 10 is PostgreSQL's bootstrap superuser.
do $verify$
begin
  if (select string_agg(version,',' order by version) from supabase_migrations.schema_migrations) is distinct from '0001,0002,0003,0004,0005,0006,0007' then
    raise exception 'recovery_check.migration_history';
  end if;
  if (select count(*) from public.platform_admins)<>1 then
    raise exception 'recovery_check.admin_count';
  end if;
  if not exists(select from public.platform_admins join auth.mfa_factors using(user_id) where status='verified' and factor_type='totp') then
    raise exception 'recovery_check.admin_totp';
  end if;
  if not has_function_privilege('authenticated','public.is_platform_admin()','execute') then
    raise exception 'recovery_check.admin_execute';
  end if;
  if exists(select from reserve_private.custodians) then
    raise exception 'recovery_check.bindings_empty';
  end if;
  if exists(select from reserve_private.events) then
    raise exception 'recovery_check.events_empty';
  end if;
  if exists(select from reserve_private.outbox) then
    raise exception 'recovery_check.outbox_empty';
  end if;
  if (select count(*) from pg_policies where policyname='quarantine_reserve' and permissive='RESTRICTIVE' and schemaname in ('storage','public'))<>13 then
    raise exception 'recovery_check.quarantine_count';
  end if;
  if (select count(*) from pg_trigger where tgname in ('reserve_exclusive','reserve_no_invitation') and tgenabled='O')<>5 then
    raise exception 'recovery_check.trigger_count';
  end if;
  if exists(select from pg_roles where rolname='evolve_dispatch' and (rolinherit or rolcreatedb or rolreplication or rolcanlogin or rolbypassrls or rolsuper or rolcreaterole)) then
    raise exception 'recovery_check.dispatcher_attributes';
  end if;
  if exists(select from pg_auth_members where member='evolve_dispatch'::regrole
    or (roleid='evolve_dispatch'::regrole and not (
      current_user='postgres' and member='postgres'::regrole and grantor=10
      and admin_option and not inherit_option and not set_option
      and (select rolcreaterole and not rolsuper from pg_roles where rolname=current_user))))
    or (select count(*) from pg_auth_members where roleid='evolve_dispatch'::regrole)
       <> (select case when rolsuper then 0 else 1 end from pg_roles where rolname=current_user) then
    raise exception 'recovery_check.dispatcher_membership';
  end if;
  if has_function_privilege('anon','public.reserve_action(text)','execute') then
    raise exception 'recovery_check.anonymous_action';
  end if;
  if not has_function_privilege('authenticated','public.reserve_action(text)','execute') then
    raise exception 'recovery_check.authenticated_action';
  end if;
  if not has_column_privilege('evolve_dispatch','reserve_private.outbox','state','update') then
    raise exception 'recovery_check.dispatcher_update';
  end if;
  if has_table_privilege('evolve_dispatch','reserve_private.events','insert,update,delete,truncate') then
    raise exception 'recovery_check.event_mutation';
  end if;
  if exists(select from (values ('anon'),('authenticated')) r(ro) where has_schema_privilege(ro,'reserve_private','usage') or has_function_privilege(ro,'reserve_private.emit(uuid,uuid,text,text)','execute')) then
    raise exception 'recovery_check.private_acl';
  end if;
  if exists(select from pg_class cross join (values ('anon'),('authenticated')) r(ro) where relnamespace='public'::regnamespace and relkind='r' and has_table_privilege(ro,oid,'truncate,trigger,references')) then
    raise exception 'recovery_check.client_ddl';
  end if;
end $verify$;
