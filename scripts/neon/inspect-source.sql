-- What the hosted Supabase database really looks like, as one JSON value.
--
-- Run it in the Supabase SQL editor. It is a single SELECT: it changes
-- nothing. It returns structure and counts, and no address, name, password
-- hash, token, project or file.
with ours as (
  select n.oid, n.nspname from pg_namespace n where n.nspname in ('public', 'private')
), rel as (
  select c.*, o.nspname from pg_class c join ours o on o.oid = c.relnamespace where c.relkind in ('r', 'p', 'v', 'm')
)
select jsonb_pretty(jsonb_build_object(
  'version', current_setting('server_version'),
  'extensions', (select jsonb_agg(extname || ' ' || extversion || ' in ' || extnamespace::regnamespace order by extname) from pg_extension),
  'types', (select jsonb_object_agg(t.typname, labels) from (
      select t.typname, jsonb_agg(e.enumlabel order by e.enumsortorder) as labels
        from pg_type t join ours o on o.oid = t.typnamespace join pg_enum e on e.enumtypid = t.oid group by 1) t),
  'tables', (select jsonb_object_agg(rel.nspname || '.' || rel.relname, jsonb_build_object(
      'kind', rel.relkind, 'owner', rel.relowner::regrole, 'rls', rel.relrowsecurity, 'forced', rel.relforcerowsecurity, 'grants', rel.relacl::text,
      'view', case when rel.relkind in ('v', 'm') then pg_get_viewdef(rel.oid) end,
      'rows', case when rel.relkind = 'r' then (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from %I.%I', rel.nspname, rel.relname), false, true, '')))[1]::text::bigint end,
      'columns', (select jsonb_agg(concat_ws(' ', a.attname, format_type(a.atttypid, a.atttypmod),
          case when a.attnotnull then 'not null' end, 'default ' || pg_get_expr(d.adbin, d.adrelid),
          case when a.attgenerated <> '' then '(generated)' end, case when a.attidentity <> '' then '(identity)' end, 'grants ' || a.attacl::text) order by a.attnum)
          from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
         where a.attrelid = rel.oid and a.attnum > 0 and not a.attisdropped),
      'constraints', (select jsonb_object_agg(conname, pg_get_constraintdef(oid)) from pg_constraint where conrelid = rel.oid and contype <> 'n'),
      'indexes', (select jsonb_agg(pg_get_indexdef(indexrelid) order by indexrelid) from pg_index where indrelid = rel.oid),
      'triggers', (select jsonb_agg(pg_get_triggerdef(oid) || ' [' || tgenabled::text || ']' order by tgname) from pg_trigger where tgrelid = rel.oid and not tgisinternal),
      'policies', (select jsonb_agg(jsonb_build_object('name', polname, 'for', polcmd, 'permissive', polpermissive, 'to', polroles::regrole[]::text,
          'using', pg_get_expr(polqual, polrelid), 'check', pg_get_expr(polwithcheck, polrelid)) order by polname) from pg_policy where polrelid = rel.oid)
    )) from rel),
  'functions', (select jsonb_agg(jsonb_build_object('owner', p.proowner::regrole, 'grants', p.proacl::text, 'definition', pg_get_functiondef(p.oid)) order by p.proname)
      from pg_proc p join ours o on o.oid = p.pronamespace
     where p.prokind in ('f', 'p') and not exists (select 1 from pg_depend where objid = p.oid and classid = 'pg_proc'::regclass and deptype = 'e')),
  'default_privileges', (select jsonb_agg(concat_ws(' ', defaclrole::regrole::text, defaclobjtype::text, defaclacl::text)) from pg_default_acl a join ours o on o.oid = a.defaclnamespace),
  'live_tables', (select jsonb_agg(schemaname || '.' || tablename) from pg_publication_tables where pubname = 'supabase_realtime'),
  'account_columns', (select jsonb_object_agg(table_name, cols) from (
      select table_name, jsonb_agg(column_name || ' ' || data_type order by ordinal_position) as cols
        from information_schema.columns where table_schema = 'auth' and table_name in ('users', 'identities') group by 1) c),
  'account_triggers', (select jsonb_agg(pg_get_triggerdef(oid)) from pg_trigger where tgrelid = 'auth.users'::regclass and not tgisinternal),
  'accounts', (select jsonb_build_object('total', count(*), 'confirmed', count(email_confirmed_at),
      'with_password', count(*) filter (where encrypted_password <> ''),
      'password_formats', (select jsonb_agg(distinct left(encrypted_password, 7)) from auth.users where encrypted_password <> ''),
      'without_profile', count(*) filter (where not exists (select 1 from public.profiles p where p.id = u.id))) from auth.users u),
  'providers', (select jsonb_object_agg(provider, n) from (select provider, count(*) as n from auth.identities group by 1) i)
)) as schema;
