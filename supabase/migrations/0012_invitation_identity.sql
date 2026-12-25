-- ---------------------------------------------------------------------------
-- Redemption, bound to an address the database itself can vouch for
--
-- `accept_project_invitation` read the caller's address from
-- `public.profiles`. The hosted database has no `email` column there — it was
-- declared in 0001, but `create table if not exists` cannot add a column to a
-- table that already exists, so a `profiles` created before that column was
-- written never received it. The function therefore raised
-- `42703 column "email" does not exist` on its first statement that touched
-- it, and no invitation could be redeemed at all.
--
-- The obvious repair is to add the column. It is the wrong one. `profiles` is
-- readable by collaborators —
--
--   create policy profiles_select_self_or_shared … using (
--     id = auth.uid() or exists (… shared project_members …))
--
-- so putting addresses there would hand every member of a shared project the
-- address of every other member. The column's absence is not the bug; reading
-- identity out of a mirror table was.
--
-- So the address comes from `auth.users`, which is where it actually lives,
-- and only from inside this function. Nothing is exposed: the function is
-- SECURITY DEFINER with a pinned `search_path`, it is callable only by
-- `authenticated`, and it returns a project id and nothing else. The frontend
-- gains no new reach into `auth`, and no address of anybody's ever crosses
-- the wire.
--
-- Three things get stricter along the way.
--
-- The address must be **confirmed**. `email_confirmed_at is not null` is the
-- database's own record that somebody proved they hold it; the previous check
-- would have accepted whatever string happened to sit in a profile row.
--
-- The token is hashed with the core `sha256()` rather than pgcrypto's
-- `digest()`. They produce identical bytes — verified against both the
-- extension and the browser's SubtleCrypto — but `digest()` lives in whatever
-- schema pgcrypto was installed into, and on Supabase that is usually
-- `extensions`, which this function's `search_path` does not include. The old
-- body would have failed on that line too, on a project where the extension
-- is not in `public`. `sha256()` has been core PostgreSQL since 11 and needs
-- no schema at all.
--
-- And `anon` loses EXECUTE, which it should never have had: 0004 revoked it
-- and the hosted database shows the grant present, so that revoke never
-- landed there. Harmless as it stands — the first guard rejects a caller with
-- no `auth.uid()` — and still a privilege with no reason to exist.
--
-- Nothing else changes. Expiry, revocation, single use, the role coming from
-- the stored row rather than from the caller, the membership upsert, the
-- activity entry, and one deliberately uninformative failure message for
-- every invitation-related refusal, so that nobody can probe which tokens
-- exist.
-- ---------------------------------------------------------------------------

create or replace function public.accept_project_invitation(raw_token text)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  hashed       text;
  claimed      public.project_invitations%rowtype;
  caller       uuid := auth.uid();
  caller_email text;
begin
  if caller is null then
    raise exception 'You must be signed in to accept an invitation';
  end if;
  if raw_token is null or raw_token !~ '^[0-9a-f]{64}$' then
    raise exception 'That invitation link is not valid';
  end if;

  /*
   * The address, from the only place that can vouch for it.
   *
   * `auth.uid()` comes from a token GoTrue signed, so the row this reaches is
   * the caller's and nobody else's. Nothing the client sent is consulted: an
   * address in the request would be a claim, and a claim is what an attacker
   * supplies.
   *
   * `email_confirmed_at` is the part worth having. Without it this would
   * accept an address somebody merely typed, and an invitation addressed to
   * a colleague could be redeemed by anyone willing to enter their address at
   * signup.
   */
  select u.email
    into caller_email
    from auth.users u
   where u.id = caller
     and u.email_confirmed_at is not null;

  /*
   * A distinct message, and deliberately so.
   *
   * It describes the caller's own account, which they can already see, and it
   * is raised before anything reads the invitations table — so it says
   * nothing about whether a token exists, which project it belongs to, or
   * whether it is still live. Every refusal that does depend on an
   * invitation shares the single message below.
   */
  if caller_email is null or btrim(caller_email) = '' then
    raise exception
      'Confirm your email address before accepting an invitation';
  end if;

  -- Core `sha256`, not pgcrypto's `digest`: identical bytes, no dependency on
  -- which schema an extension was installed into. See the note above.
  hashed := encode(sha256(convert_to(raw_token, 'UTF8')), 'hex');

  -- One statement claims the row: expiry, revocation and prior use are all
  -- checked in the WHERE clause, so a concurrent second call matches nothing.
  update public.project_invitations
     set accepted_at = now(),
         accepted_by = caller
   where token_hash = hashed
     and accepted_at is null
     and revoked_at is null
     and expires_at > now()
     -- Addressed to this account. A leaked link is useless to anyone else.
     and lower(email) = lower(caller_email)
  returning * into claimed;

  if claimed.id is null then
    -- Deliberately one message for every failure mode. Distinguishing
    -- "expired" from "already used" from "not yours" would let someone probe
    -- which tokens exist.
    raise exception 'That invitation is not valid, has expired, or has already been used';
  end if;

  -- The role comes from the stored row, never from the caller.
  insert into public.project_members (project_id, user_id, role)
  values (claimed.project_id, caller, claimed.role)
  on conflict (project_id, user_id) do update set role = excluded.role;

  insert into public.project_activity (project_id, actor_id, action, detail)
  values (claimed.project_id, caller, 'member.added',
          jsonb_build_object('subject', 'accepted an invitation'));

  -- A project id. Nothing about the invitation, the inviter, or any address.
  return claimed.project_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- The profile row every account depends on
--
-- `0010_profile_bootstrap` writes `public.profiles.email`, a column the hosted
-- database has never had. So 0010 is correct on a database built from these
-- files and would break account creation on the one that matters. This
-- section brings both to the hosted shape, forward-only; 0010 is not edited.
--
-- The hosted `profiles`, as read from that database:
--
--   id           uuid        not null   primary key, references auth.users
--   username     text        not null   unique, no default
--   display_name text
--   avatar_url   text
--   plan         text        not null   default 'free'  (free/pro/enterprise)
--   role         text        not null   default 'user'  (user/admin)
--   created_at   timestamptz not null   default now()
--   updated_at   timestamptz not null   default now()
--
-- `username` is the column that decides whether a signup works: NOT NULL with
-- no default, so a trigger that does not supply one cannot create a profile at
-- all. A database built from these migrations never received it, so it is
-- added here, only where it is missing, which on the hosted database is
-- never. `plan` and `role` are not added: nothing in this function or in the
-- application reads or writes them, and where they exist they have defaults.
--
-- The trigger itself is left alone. On the hosted database
-- `on_auth_user_created` already calls `handle_new_user()`, and on a database
-- built from these files 0001 and 0010 created it the same way. Replacing the
-- function is all it takes; dropping and recreating the trigger would need
-- ownership of `auth.users`, which belongs to `supabase_auth_admin`, and
-- would lock the table every sign-in touches, to arrive where it started.
-- ---------------------------------------------------------------------------

do $converge$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'profiles'
       and column_name = 'username'
  ) then
    alter table public.profiles add column username text;

    -- Only rows on a database that never had the column, so never the hosted
    -- one. Each gets `user_` and its whole id without hyphens: 37 characters,
    -- only a-z, 0-9 and underscore, and unique because the id is — so the
    -- constraints below cannot fail on the rows this writes. Not the
    -- trigger's `developer_` + 12 characters: twelve are not unique by
    -- construction, and a set-wide backfill has no second attempt.
    update public.profiles
       set username = 'user_' || replace(id::text, '-', '')
     where username is null;

    alter table public.profiles alter column username set not null;
    alter table public.profiles
      add constraint profiles_username_key unique (username);
  end if;
end;
$converge$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  -- The deployed fallback, deterministic and derived from the account id;
  -- and, only if another account already holds that, the same with 30
  -- characters of the id instead of 12 — still within the 40-character limit.
  fallback_short text := 'developer_' || left(replace(new.id::text, '-', ''), 12);
  fallback_long  text := 'developer_' || left(replace(new.id::text, '-', ''), 30);
  derived        text;
  chosen_name    text;
  base           text;
  candidate      text;
  attempt        integer := 0;
  inserted       integer;
  -- What a failure is reported with: identifiers only. Never MESSAGE_TEXT,
  -- PG_EXCEPTION_DETAIL, PG_EXCEPTION_HINT or PG_EXCEPTION_CONTEXT — any of
  -- them can carry the row being written (a name, a username derived from
  -- it, an avatar URL) or whatever another trigger chose to put there.
  failed_state      text;
  failed_constraint text;
  failed_column     text;
begin
  -- First attempt: the profile the person would expect. Its own block, so a
  -- failure here rolls back only this attempt and can be reported.
  begin
    -- The display name, in the deployed function's order. `nullif(btrim(…),
    -- '')` makes an empty or whitespace-only value fall through instead of
    -- being written.
    derived := nullif(
      btrim(
        coalesce(
          new.raw_user_meta_data ->> 'full_name',
          new.raw_user_meta_data ->> 'name',
          -- GitHub sends the login here when the account has no display name.
          new.raw_user_meta_data ->> 'user_name',
          new.raw_user_meta_data ->> 'preferred_username',
          ''
        )
      ),
      ''
    );
    if derived is null then
      derived := nullif(btrim(split_part(coalesce(new.email, ''), '@', 1)), '');
    end if;
    -- A clamp, not a rejection: a long name is truncated, not a failed signup.
    chosen_name := left(coalesce(derived, 'Developer'), 80);

    -- The username, as the deployed function makes it: from that same
    -- display name, lowercased; every run of anything outside a-z, 0-9 and
    -- underscore becomes one underscore; underscores trimmed from both ends;
    -- `developer` if nothing is left; at most 40 characters.
    base := regexp_replace(lower(chosen_name), '[^a-z0-9_]+', '_', 'g');
    base := btrim(base, '_');
    if base = '' then
      base := 'developer';
    end if;
    base := left(base, 40);

    -- Collisions, as deployed: the base, then base_1, base_2, …, the base cut
    -- short as needed so the whole stays within 40 characters.
    --
    -- One addition, for concurrency only: the insert is `on conflict do
    -- nothing`, so if another signup takes the same name between the check
    -- and the insert, this one moves on to the next number instead of
    -- failing. Without a race, the name chosen is the one the deployed
    -- function would choose. The loop always ends: every pass either returns
    -- or moves to a number not tried before, and there are finitely many
    -- profiles.
    loop
      if attempt = 0 then
        candidate := base;
      else
        candidate := left(base, 40 - char_length('_' || attempt)) || '_' || attempt;
      end if;

      if not exists (select 1 from public.profiles where username = candidate) then
        insert into public.profiles (id, username, display_name, avatar_url)
        values (new.id, candidate, chosen_name, new.raw_user_meta_data ->> 'avatar_url')
        on conflict do nothing;

        get diagnostics inserted = row_count;
        if inserted = 1 then
          return new;
        end if;
      end if;

      -- A profile for this account already exists: nothing to do.
      if exists (select 1 from public.profiles where id = new.id) then
        return new;
      end if;

      attempt := attempt + 1;
    end loop;
  exception
    when others then
      get stacked diagnostics failed_state      = returned_sqlstate,
                              failed_constraint = constraint_name,
                              failed_column     = column_name;
      -- To the database log. The account id, the SQLSTATE, and the names of
      -- the constraint and column involved, when there are any: enough to
      -- find the cause, nothing about the person.
      raise warning 'handle_new_user: profile for account % not created (SQLSTATE %, constraint %, column %); retrying with fallback values',
        new.id, failed_state,
        coalesce(nullif(failed_constraint, ''), '-'),
        coalesce(nullif(failed_column, ''), '-');
  end;

  -- Second attempt, as deployed: the deterministic username derived from the
  -- account id, with a display name that satisfies every constraint a
  -- working `profiles` enforces.
  --
  -- `on conflict do nothing` with no target, so a 12-character name another
  -- account already holds is not an error: nothing is inserted, and the
  -- 30-character name is tried. Anything else that fails here means the
  -- table itself is broken (a column gone, a privilege revoked, a new
  -- constraint) and no signup can succeed until it is fixed.
  begin
    insert into public.profiles (id, username, display_name)
    values (new.id, fallback_short, 'Developer')
    on conflict do nothing;

    if not exists (select 1 from public.profiles where id = new.id) then
      insert into public.profiles (id, username, display_name)
      values (new.id, fallback_long, 'Developer')
      on conflict (id) do nothing;
    end if;
  exception
    when others then
      -- This attempt's own diagnostics, not the first attempt's.
      get stacked diagnostics failed_state      = returned_sqlstate,
                              failed_constraint = constraint_name,
                              failed_column     = column_name;
      raise warning 'handle_new_user: fallback profile for account % not created (SQLSTATE %, constraint %, column %); refusing to create the account without one',
        new.id, failed_state,
        coalesce(nullif(failed_constraint, ''), '-'),
        coalesce(nullif(failed_column, ''), '-');

      -- A new error, not the original re-raised. The original's message,
      -- DETAIL and CONTEXT would travel to the caller — GoTrue — and so would
      -- its SQLSTATE, and a 23505 could be taken for "this already exists" by
      -- code that checks for it (how GoTrue treats it has not been tested).
      -- P0001 says only that this function refused.
      raise exception 'handle_new_user: no profile could be created for account %', new.id
        using errcode = 'P0001',
              detail  = format('SQLSTATE %s, constraint %s, column %s',
                               failed_state,
                               coalesce(nullif(failed_constraint, ''), '-'),
                               coalesce(nullif(failed_column, ''), '-'));
  end;

  -- The invariant, checked rather than assumed: every account has a profile.
  if not exists (select 1 from public.profiles where id = new.id) then
    raise exception 'handle_new_user: no profile exists for account % after both attempts', new.id
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

-- Now that nothing writes it, and nothing reads it. On the hosted database it
-- was never there, so this does nothing.
alter table public.profiles drop column if exists email;

-- ---------------------------------------------------------------------------
-- Who may call it
--
-- One role, named once, and everything else taken away by name.
--
-- `revoke … from public` is the one that matters most: PostgreSQL grants
-- EXECUTE on a new function to PUBLIC by default, which is how `anon` came to
-- hold it on the hosted database — 0004 revoked it and that revoke never
-- landed there. Revoking PUBLIC covers every role at once, so the two that
-- follow are redundant on a correctly built database. They are written out
-- anyway: a reader asking "can the service key call this?" should find the
-- answer in this file rather than infer it from a default, and a later
-- migration that grants to PUBLIC for some other reason should not silently
-- hand redemption back to the anonymous role.
--
-- `service_role` is refused rather than merely unmentioned. Nothing
-- server-side redeems invitations: the only caller in this codebase is the
-- browser, through `supabaseRepository.acceptInvitation`, carrying the
-- signed-in person's session. No edge function and no gateway path calls it.
-- And a `service_role` connection has no `auth.uid()`, so the first guard
-- would reject it even if it could call — the grant would be a privilege that
-- cannot be used, which is worse than none, because it reads like an intended
-- path to whoever maintains this next.
--
-- If an administrative flow ever needs to place somebody on a project without
-- their session, it should be its own function with its own argument and its
-- own audit trail. It must not borrow this one, whose entire security model is
-- that the caller is the person being added.
-- ---------------------------------------------------------------------------
revoke all on function public.accept_project_invitation(text) from public;
revoke all on function public.accept_project_invitation(text) from anon;
revoke all on function public.accept_project_invitation(text) from service_role;
grant execute on function public.accept_project_invitation(text) to authenticated;
