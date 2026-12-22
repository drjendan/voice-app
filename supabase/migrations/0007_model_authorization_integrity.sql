-- Bind the authorization to the artist even for roles that bypass RLS.
alter table public.artist_authorizations add constraint consent_artist_key unique (id, artist_id);
alter table public.voice_models
  add constraint model_consent_artist foreign key (authorization_id, artist_id)
    references public.artist_authorizations(id, artist_id) on delete restrict,
  add constraint model_path_owner check (split_part(storage_path,'/',1) = artist_id::text and split_part(storage_path,'/',2) <> ''),
  add constraint model_path_unique unique (storage_path);

-- Ownership is fixed at creation. A replacement grant requires a new version and path.
create function public.guard_model_integrity() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  consent public.artist_authorizations%rowtype;
  model public.voice_models%rowtype;
  check_time timestamptz;
begin
  if tg_table_name in ('artists','artist_authorizations') then
    raise exception 'Ownership transfer is prohibited' using errcode = '23514';
  elsif tg_table_name = 'voice_models' then
    if tg_op = 'UPDATE' and
      (old.id,old.artist_id,old.authorization_id,old.storage_path) is distinct from
      (new.id,new.artist_id,new.authorization_id,new.storage_path) then
      raise exception 'Model binding is immutable' using errcode = '23514';
    end if;
    model := new;
  else
    if tg_op = 'UPDATE' and old.model_id is not null and
       (old.model_id,old.artist_id) is distinct from (new.model_id,new.artist_id) then
      raise exception 'Model reference is immutable' using errcode = '23514';
    end if;
    if new.model_id is null then return new; end if;
    select * into model from public.voice_models
      where id = new.model_id and artist_id = new.artist_id for share;
    if not found or model.status not in ('approved','active') then
      raise exception 'Approved artist model required' using errcode = '23514';
    end if;
    if tg_table_name = 'restoration_experiments' then
      if new.authorization_id is distinct from model.authorization_id then
        raise exception 'Experiment consent mismatch' using errcode = '23514';
      end if;
    end if;
  end if;

  -- SHARE conflicts with non-key status updates. Evaluate time after any lock wait.
  select * into consent from public.artist_authorizations
    where id = model.authorization_id and artist_id = model.artist_id for share;
  check_time := clock_timestamp();
  if consent.id is null or consent.status <> 'approved'
    or consent.effective_at > check_time or consent.expires_at <= check_time
    or (tg_table_name = 'processing_jobs' and not (consent.permitted_uses && array['studio_restoration','live_performance']))
    or (tg_table_name = 'restoration_experiments' and not (consent.permitted_uses @> array['studio_restoration'])) then
    raise exception 'Active matching artist authorization required' using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function public.guard_model_integrity() from public, anon, authenticated, service_role;

create trigger fixed_artist_org before update on public.artists
  for each row when (old.organization_id is distinct from new.organization_id)
  execute function public.guard_model_integrity();
create trigger fixed_consent_artist before update on public.artist_authorizations
  for each row when (old.artist_id is distinct from new.artist_id)
  execute function public.guard_model_integrity();
create trigger validate_model before insert or update on public.voice_models
  for each row execute function public.guard_model_integrity();
create trigger validate_job_model before insert or update on public.processing_jobs
  for each row execute function public.guard_model_integrity();
create trigger validate_experiment_model before insert or update on public.restoration_experiments
  for each row execute function public.guard_model_integrity();

-- Keep historical metadata visible under existing SELECT rules.
revoke delete on public.voice_models from authenticated, anon, service_role;
create policy model_insert_mfa on public.voice_models as restrictive for insert to authenticated
  with check (public.is_aal2() and public.is_org_member_of_artist(artist_id, auth.uid()));
create policy model_update_mfa on public.voice_models as restrictive for update to authenticated
  using (public.is_aal2() and public.is_org_member_of_artist(artist_id, auth.uid()))
  with check (public.is_aal2() and public.is_org_member_of_artist(artist_id, auth.uid()));

create policy job_model_update on public.processing_jobs as restrictive for update to authenticated
  with check (model_id is null or (public.is_aal2() and public.has_artist_role(artist_id,
    array['artist_owner','artist_manager','audio_engineer','model_engineer']::public.platform_role[])));
create policy experiment_model_mfa on public.restoration_experiments as restrictive for all to authenticated
  using (true) with check (model_id is null or public.is_aal2());

-- Register metadata first. Other grants for the artist cannot authorize this path.
create policy model_upload_consent on storage.objects as restrictive for insert to authenticated
  with check (bucket_id <> 'artist-models' or exists (
    select 1 from public.voice_models m join public.artist_authorizations a
      on a.id=m.authorization_id and a.artist_id=m.artist_id
    where m.storage_path=objects.name and a.status='approved'
      and (a.effective_at is null or a.effective_at<=clock_timestamp())
      and (a.expires_at is null or a.expires_at>clock_timestamp())
  ));

create policy model_download_consent on storage.objects as restrictive for select to authenticated
  using (bucket_id <> 'artist-models' or (public.is_aal2() and exists (
    select 1 from public.voice_models m join public.artist_authorizations a
      on a.id=m.authorization_id and a.artist_id=m.artist_id
    where m.storage_path=objects.name and m.status in ('approved','active')
      and a.status='approved' and (a.effective_at is null or a.effective_at<=clock_timestamp())
      and (a.expires_at is null or a.expires_at>clock_timestamp())
  )));
