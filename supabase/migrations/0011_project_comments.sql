-- ---------------------------------------------------------------------------
-- Comments on a project's code
--
-- Additive only: one new table, its indexes and its policies. Nothing existing
-- is altered or dropped, so this migration cannot lose anybody's work and can
-- be applied to a live database without a window.
--
-- A comment is anchored to a path and, optionally, a line. It deliberately does
-- **not** reference `project_files`: a comment outlives the line it was written
-- about, and a foreign key to a file row would delete the conversation the
-- moment somebody renamed the file. The anchor is therefore a plain path, and a
-- comment whose file is gone is shown as orphaned rather than destroyed.
--
-- Threads are one level deep, by `parent_id`. Deeper nesting is a feature
-- nobody asks for in a code review and a rendering problem in a 264px panel.
--
-- Authorisation reuses the existing helpers — `can_read_project`,
-- `can_write_project`, `can_administer_project` — rather than restating the
-- membership rules. Restating them is how two places drift and one of them
-- becomes wrong.
--
-- ---------------------------------------------------------------------------
-- Deleting an account
--
-- Two things in the first version of this table made account deletion wrong,
-- and both were found by review before it was ever applied.
--
-- `author_id` cascaded. Removing one person's account deleted their comments,
-- and because `parent_id` cascades too, every reply under their threads went
-- with them — other people's words, destroyed by somebody else leaving. It is
-- now `on delete set null`: the comment stays, its author reads as an account
-- that is gone, and the conversation other people had remains legible. That
-- also matches what the application already expected; `toComment` has always
-- had a branch for a profile that did not join.
--
-- `resolved_by` was `on delete set null` while the pair constraint refused a
-- resolution without a resolver, so deleting anybody who had resolved a
-- thread aborted the deletion outright. The constraint now refuses only the
-- direction that is actually a hole in the record.
--
-- Deleting a comment on purpose still takes its replies. That is what closing
-- a thread out means, and it is a person's decision rather than a side effect
-- of an unrelated one.
--
-- ---------------------------------------------------------------------------
-- What this migration deliberately does not change
--
-- Reading follows the project, so the comments on a **public** project are
-- readable by any signed-in user, exactly as its code is. That is coherent,
-- it is not an accident, and it is not a change anybody made here — but it is
-- a product decision about privacy rather than a technical one, and it is
-- recorded here as an open question rather than quietly settled. Narrowing it
-- would mean deciding what a public project's conversation is for, which is
-- not a decision a migration should make on its own.
-- ---------------------------------------------------------------------------

create table if not exists public.project_comments (
  id          uuid        primary key default gen_random_uuid(),
  project_id  text        not null references public.projects (id) on delete cascade,
  -- The thread this reply belongs to. Null for a thread's first comment.
  --
  -- Still `cascade`: deleting a comment on purpose takes its replies, which is
  -- what deleting a thread means. That is a different act from an account
  -- going away, and only the second one is changed below.
  parent_id   uuid        references public.project_comments (id) on delete cascade,
  -- Null once the author's account is gone — see "Deleting an account" below.
  -- The insert policy requires `author_id = auth.uid()`, so a comment can
  -- never be *created* without an author, only emptied of one afterwards.
  --
  -- The foreign key is named rather than left to PostgreSQL, so the repair
  -- block further down can replace it by name on a database that already has
  -- the first version of this table.
  author_id   uuid,
  -- Where in the project. A path, not a file id: see the note above.
  path        text        not null default '',
  -- 1-based, or null for a comment about the file as a whole.
  line        integer,
  body        text        not null,
  -- Who was named, so a mention can be found without parsing every body.
  mentions    uuid[]      not null default '{}',
  resolved_at timestamptz,
  resolved_by uuid        references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),

  constraint project_comments_body_length check (char_length(body) between 1 and 4000),
  constraint project_comments_path_length check (char_length(path) <= 1024),
  constraint project_comments_line_positive check (line is null or line > 0),
  -- Bounded so one comment cannot notify an unbounded list.
  constraint project_comments_mention_count check (array_length(mentions, 1) is null
                                                   or array_length(mentions, 1) <= 50),
  -- A reply is part of its parent's thread and has no anchor of its own; a
  -- reply that could sit on a different line would make "thread" meaningless.
  constraint project_comments_reply_has_no_anchor check (parent_id is null or line is null),
  -- Only a thread's first comment can be resolved: resolving a single reply
  -- would leave a thread half-closed with no way to read which half.
  constraint project_comments_reply_unresolved check (parent_id is null or resolved_at is null),

  -- A resolver without a resolution is the hole worth refusing: a row that
  -- names who closed a thread that is not closed.
  --
  -- The reverse is now allowed, and the first version of this constraint
  -- refused it both ways — which made it impossible to delete an account.
  -- `resolved_by` is `on delete set null`, so removing the person who
  -- resolved a thread runs `update project_comments set resolved_by = null`,
  -- and PostgreSQL checks constraints on the row that update produces. With
  -- both directions forbidden that check failed, the foreign key action
  -- aborted, and the whole account deletion went with it. Verified, not
  -- reasoned: see `supabase/tests/comments_deletion.sql`.
  --
  -- So a resolved thread whose resolver has since left reads as resolved by
  -- an account that is gone, which is what happened.
  constraint project_comments_resolved_pair check (resolved_by is null or resolved_at is not null),

  constraint project_comments_author_fk
    foreign key (author_id) references public.profiles (id) on delete set null
);

-- ---------------------------------------------------------------------------
-- Repair, for a database that already has the first version of this table
--
-- `create table if not exists` does nothing where the table is already there,
-- so the two deletion fixes above would never reach a database that applied
-- the earlier version of this file. These statements bring such a table to the
-- shape declared above and are no-ops on one that was just created by it.
--
-- Each is safe to run repeatedly, and none of them touches a row's contents.
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'project_comments'
  ) then
    -- An author that may be emptied rather than cascaded.
    alter table public.project_comments alter column author_id drop not null;

    -- Replace whichever author foreign key is present — the unnamed one
    -- PostgreSQL generated for the first version, or this file's named one —
    -- with the `set null` action.
    alter table public.project_comments drop constraint if exists project_comments_author_id_fkey;
    alter table public.project_comments drop constraint if exists project_comments_author_fk;
    alter table public.project_comments
      add constraint project_comments_author_fk
      foreign key (author_id) references public.profiles (id) on delete set null;

    -- The pair constraint, in the one direction that is a real hole.
    alter table public.project_comments drop constraint if exists project_comments_resolved_pair;
    alter table public.project_comments
      add constraint project_comments_resolved_pair
      check (resolved_by is null or resolved_at is not null);
  end if;
end
$$;

-- The panel's main read: a project's threads, newest first.
create index if not exists project_comments_project_idx
  on public.project_comments (project_id, created_at desc);

-- The editor's read: what is on this file.
create index if not exists project_comments_path_idx
  on public.project_comments (project_id, path, line);

create index if not exists project_comments_thread_idx
  on public.project_comments (parent_id);

-- "What was I named in?", without scanning every body in the project.
create index if not exists project_comments_mentions_idx
  on public.project_comments using gin (mentions);

drop trigger if exists project_comments_touch on public.project_comments;
create trigger project_comments_touch
  before update on public.project_comments
  for each row execute function public.touch_updated_at();

alter table public.project_comments enable row level security;

-- Reading follows the project. A public project's comments are public, exactly
-- as its code is: a conversation about code somebody can already read is not a
-- separate secret, and pretending otherwise would be a false assurance.
drop policy if exists project_comments_select on public.project_comments;
create policy project_comments_select on public.project_comments
  for select to authenticated
  using (public.can_read_project(project_id));

-- Writing needs a role. A viewer on a public project may read the code and the
-- discussion and add neither.
--
-- `author_id = auth.uid()` is the part that matters most here: without it a
-- member could file a comment under a colleague's name, which is a forged
-- record in a conversation people make decisions from.
drop policy if exists project_comments_insert on public.project_comments;
create policy project_comments_insert on public.project_comments
  for insert to authenticated
  with check (
    public.can_write_project(project_id)
    and author_id = auth.uid()
  );

-- An author edits their own comment; an administrator may resolve a thread they
-- did not write, which is the whole point of resolving. Neither may change who
-- wrote it or move it to another project.
drop policy if exists project_comments_update on public.project_comments;
create policy project_comments_update on public.project_comments
  for update to authenticated
  using (
    public.can_write_project(project_id)
    and (author_id = auth.uid() or public.can_administer_project(project_id))
  )
  -- Parenthesised deliberately: `and` binds tighter than `or`, so without
  -- these brackets the clause reads "(may write and is the author) or is an
  -- administrator", which is a different and weaker rule than the `using`
  -- above.
  with check (
    public.can_write_project(project_id)
    and (author_id = auth.uid() or public.can_administer_project(project_id))
  );

drop policy if exists project_comments_delete on public.project_comments;
create policy project_comments_delete on public.project_comments
  for delete to authenticated
  using (
    author_id = auth.uid()
    or public.can_administer_project(project_id)
  );

-- ---------------------------------------------------------------------------
-- Authorship and project cannot be rewritten
--
-- The `with check` above constrains a row as it lands, but an update that keeps
-- `author_id = auth.uid()` false-to-true is not the only way to forge one: an
-- administrator passes `can_administer_project` and could otherwise reassign a
-- comment to somebody else, or move a thread into a project where different
-- people can read it. Neither is an edit; both are fabrication.
-- ---------------------------------------------------------------------------
create or replace function public.guard_comment_identity()
returns trigger
language plpgsql
as $$
begin
  -- Losing the author is the one permitted change, and only in that
  -- direction. It is what `author_id`'s `on delete set null` does when an
  -- account goes, and that action is an UPDATE like any other — a guard that
  -- refused it would have blocked account deletion just as surely as the pair
  -- constraint did. Going the other way is still forged authorship: nothing
  -- may fill a null author in, or move a comment from one person to another.
  if new.author_id is distinct from old.author_id
     and not (old.author_id is not null and new.author_id is null) then
    raise exception 'a comment cannot change author';
  end if;
  if new.project_id is distinct from old.project_id then
    raise exception 'a comment cannot move between projects';
  end if;
  if new.parent_id is distinct from old.parent_id then
    raise exception 'a comment cannot move between threads';
  end if;
  return new;
end;
$$;

drop trigger if exists project_comments_guard_identity on public.project_comments;
create trigger project_comments_guard_identity
  before update on public.project_comments
  for each row execute function public.guard_comment_identity();

-- ---------------------------------------------------------------------------
-- The grant the policies rest on
--
-- RLS is the authorization boundary; this only makes the table reachable at
-- all. A policy admits a statement, and a grant is what lets the statement be
-- attempted — without this every request fails with "permission denied" no
-- matter what the policies say.
-- ---------------------------------------------------------------------------
grant select, insert, update, delete on public.project_comments to authenticated;

-- And taken away from the signed-out role, which is the half this file was
-- missing.
--
-- Supabase grants new tables in `public` to `anon` by default, so a table that
-- says nothing about it is reachable by a visitor with no account. Every other
-- table here revokes it — 0001 for the original nine, then 0002, 0003, 0004,
-- 0006, 0008 and 0009 each for their own — and this one did not, which made
-- `project_comments` the only table in the schema an anonymous request could
-- address.
--
-- Nothing was exposed by it: the policies are `to authenticated`, so a
-- signed-out read returned an empty list and a signed-out write matched no
-- rows. Measured against the hosted database rather than assumed. But it is
-- the layer underneath the policies, every sibling table has it, and without
-- it a single policy written `to public` by mistake would be the whole
-- difference between a bug and a breach.
revoke all on public.project_comments from anon;

-- ---------------------------------------------------------------------------
-- Realtime
--
-- The panel listens for inserts and updates rather than polling. Adding the
-- table to the publication is what makes that possible; RLS still decides what
-- each subscriber is allowed to receive, so this widens nothing.
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'project_comments'
    ) then
      alter publication supabase_realtime add table public.project_comments;
    end if;
  end if;
end
$$;
