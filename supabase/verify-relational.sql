-- Administrator check. Return counts and booleans only. The frozen source
-- should match at cutover. Later changes legitimately advance the revision.
select
  (select count(*) from public.daybook_planners) as planners,
  (select count(*) from daybook.migration_source) as recovery_copies,
  not exists (
    select from daybook.migration_source s full join public.daybook_planners p using(user_id)
    where s.revision is distinct from p.revision or s.updated_at is distinct from p.updated_at
      or daybook.document(p.user_id) is distinct from s.data
  ) as exact_at_cutover,
  not exists (
    select from public.daybook_planners p where p.document_bytes is distinct from
      octet_length(daybook.document(p.user_id)::text)
  ) as sizes_match,
  (select count(*) from public.daybook_backups b where daybook.snapshot(b.user_id,b.id) is not null)
    as readable_backups,
  (select count(*) from daybook_private.agent_sessions s where s.approved_at is not null
    and s.device_hash is null and s.token_hash is not null and s.revoked_at is null
    and s.expires_at>now() and daybook_private.agent_owner_allowed(s.user_id)) as active_pairings,
  not exists (select from pg_class c where c.relnamespace='daybook'::regnamespace
    and c.relkind='r' and not c.relrowsecurity)
    and not has_schema_privilege('anon','daybook','usage')
    and not has_schema_privilege('authenticated','daybook','usage')
    and not has_function_privilege('anon','public.daybook_load()','execute')
    and not has_function_privilege('anon','public.daybook_export()','execute')
    and not has_function_privilege('anon','public.daybook_apply(uuid,bigint,jsonb)','execute')
    and has_function_privilege('anon','public.daybook_agent_read(text)','execute')
    as access_checks,
  pg_size_pretty(pg_database_size(current_database())) as database_size;
