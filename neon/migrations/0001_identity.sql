-- ---------------------------------------------------------------------------
-- Accounts, and the profile every account must have
--
-- `better_auth` holds what Better Auth reads and writes. It is its own schema,
-- not `public`, because `public` is what the Data API exposes and these
-- tables hold password hashes, session tokens and signing keys. It is not
-- called `auth`, because Neon's `pg_session_jwt` owns that name and puts
-- `auth.uid()` there.
--
-- The tables are what `better-auth@1.7.32` generates for our configuration.
-- `tests/neon/identity.test.ts` asks Better Auth whether anything is missing,
-- so an upgrade that needs a column fails there rather than in production.
--
-- `public.profiles` is the hosted Supabase table's shape as its owner read it
-- from `information_schema`, not the shape the old repository migrations
-- declare. No address in it: collaborators can read each other's profiles.
-- ---------------------------------------------------------------------------

create schema better_auth;
revoke all on schema better_auth from public;

create table better_auth."user" (
  "id"            uuid        primary key default gen_random_uuid(),
  "name"          text        not null,
  "email"         text        not null unique,
  "emailVerified" boolean     not null,
  "image"         text,
  "createdAt"     timestamptz not null default current_timestamp,
  "updatedAt"     timestamptz not null default current_timestamp,
  -- Better Auth lowercases before it compares. An address stored any other
  -- way could never sign in, and could be registered a second time.
  constraint user_email_lowercase check ("email" = lower("email"))
);

create table better_auth."session" (
  "id"        uuid        primary key default gen_random_uuid(),
  "expiresAt" timestamptz not null,
  "token"     text        not null unique,
  "createdAt" timestamptz not null default current_timestamp,
  "updatedAt" timestamptz not null,
  "ipAddress" text,
  "userAgent" text,
  "userId"    uuid        not null references better_auth."user" ("id") on delete cascade
);
create index "session_userId_idx" on better_auth."session" ("userId");

create table better_auth."account" (
  "id"                    uuid        primary key default gen_random_uuid(),
  "accountId"             text        not null,
  "providerId"            text        not null,
  "userId"                uuid        not null references better_auth."user" ("id") on delete cascade,
  "accessToken"           text,
  "refreshToken"          text,
  "idToken"               text,
  "accessTokenExpiresAt"  timestamptz,
  "refreshTokenExpiresAt" timestamptz,
  "scope"                 text,
  "password"              text,
  "createdAt"             timestamptz not null default current_timestamp,
  "updatedAt"             timestamptz not null,
  -- One Google or GitHub identity belongs to one account.
  constraint account_provider_identity unique ("providerId", "accountId")
);
create index "account_userId_idx" on better_auth."account" ("userId");

create table better_auth."verification" (
  "id"         uuid        primary key default gen_random_uuid(),
  "identifier" text        not null,
  "value"      text        not null,
  "expiresAt"  timestamptz not null,
  "createdAt"  timestamptz not null default current_timestamp,
  "updatedAt"  timestamptz not null default current_timestamp
);
create index "verification_identifier_idx" on better_auth."verification" ("identifier");

create table better_auth."jwks" (
  "id"         uuid        primary key default gen_random_uuid(),
  "publicKey"  text        not null,
  "privateKey" text        not null,
  "createdAt"  timestamptz not null,
  "expiresAt"  timestamptz,
  "alg"        text,
  "crv"        text
);

create table better_auth."rateLimit" (
  "id"          uuid    primary key default gen_random_uuid(),
  "key"         text    not null unique,
  "count"       integer not null,
  "lastRequest" bigint  not null
);

create table public.profiles (
  id           uuid        primary key references better_auth."user" ("id") on delete cascade,
  username     text        not null,
  display_name text,
  avatar_url   text,
  plan         text        not null default 'free' check (plan in ('free', 'pro', 'enterprise')),
  role         text        not null default 'user' check (role in ('user', 'admin')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint profiles_username_key unique (username)
);

-- On, with no policy and no grant: nothing reaches this table through the
-- Data API until the migration that adds the access rules.
alter table public.profiles enable row level security;

-- ---------------------------------------------------------------------------
-- A profile for every account, in the same transaction as the account
--
-- Projects and memberships point at `profiles`, so an account without one
-- could sign in and do nothing. If no profile can be written the signup fails
-- and nothing is left behind.
--
-- The username rules are the deployed function's: from the display name,
-- lowercased, runs of anything outside a-z 0-9 _ become one underscore,
-- trimmed, `developer` if nothing is left, at most 40; then _1, _2, … within
-- those 40; then `developer_` and 12 characters of the id, or 30 if taken.
-- ---------------------------------------------------------------------------
create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  hex               text := replace(new."id"::text, '-', '');
  chosen_name       text;
  base              text;
  candidate         text;
  failed_state      text;
  failed_constraint text;
  failed_column     text;
begin
  begin
    chosen_name := left(coalesce(
      nullif(btrim(new."name"), ''),
      nullif(btrim(split_part(new."email", '@', 1)), ''),
      'Developer'), 80);
    base := btrim(regexp_replace(lower(chosen_name), '[^a-z0-9_]+', '_', 'g'), '_');
    if base = '' then
      base := 'developer';
    end if;
    base := left(base, 40);

    -- Bounded. `on conflict do nothing` hides every uniqueness conflict, so if
    -- one ever came from something other than the username (another unique
    -- index, a trigger that drops the row) an open loop would try numbers
    -- for ever. After this many the fallback below takes over.
    for attempt in 0 .. 1000 loop
      candidate := case when attempt = 0 then base
        else left(base, 40 - char_length('_' || attempt)) || '_' || attempt end;
      continue when exists (select 1 from public.profiles where username = candidate);

      insert into public.profiles (id, username, display_name, avatar_url)
      values (new."id", candidate, chosen_name, new."image")
      on conflict do nothing;
      if found then
        return new;
      end if;
    end loop;
    raise exception 'no username was free' using errcode = 'P0001';
  exception
    when others then
      -- Identifiers only. A message, DETAIL or CONTEXT can carry the row.
      get stacked diagnostics failed_state      = returned_sqlstate,
                              failed_constraint = constraint_name,
                              failed_column     = column_name;
      raise warning 'handle_new_user: profile for account % not created (SQLSTATE %, constraint %, column %); retrying with fallback values',
        new."id", failed_state,
        coalesce(nullif(failed_constraint, ''), '-'), coalesce(nullif(failed_column, ''), '-');
  end;

  begin
    insert into public.profiles (id, username, display_name)
    values (new."id", 'developer_' || left(hex, 12), 'Developer')
    on conflict do nothing;
    if not found then
      insert into public.profiles (id, username, display_name)
      values (new."id", 'developer_' || left(hex, 30), 'Developer');
    end if;
  exception
    when others then
      get stacked diagnostics failed_state      = returned_sqlstate,
                              failed_constraint = constraint_name,
                              failed_column     = column_name;
      raise warning 'handle_new_user: fallback profile for account % not created (SQLSTATE %, constraint %, column %); refusing to create the account without one',
        new."id", failed_state,
        coalesce(nullif(failed_constraint, ''), '-'), coalesce(nullif(failed_column, ''), '-');
      raise exception 'handle_new_user: no profile could be created for account %', new."id"
        using errcode = 'P0001';
  end;

  -- Checked, not assumed: a trigger that drops rows raises nothing above.
  if not exists (select 1 from public.profiles where id = new."id") then
    raise exception 'handle_new_user: no profile exists for account % after both attempts', new."id"
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function public.handle_new_user() from public;

create trigger on_auth_user_created after insert on better_auth."user"
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- The role the auth server connects as
--
-- It reaches `better_auth` and nothing else: no project, no file, no comment.
-- Neon's default role bypasses row level security, so the server must not use
-- it. Created without a login; the operator sets the password by hand, which
-- keeps it out of this repository:
--
--   alter role auth_service login password '…';
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'auth_service') then
    create role auth_service nologin;
  end if;
end;
$$;
alter role auth_service set statement_timeout = '10s';
grant usage on schema better_auth to auth_service;
grant select, insert, update, delete on all tables in schema better_auth to auth_service;
