# Hosted migration state

What is known about which files in `supabase/migrations/` have been applied to
the hosted project (`awgdurlvfqxtdadpuzse`), and how it is known.

Recorded 2026-12-16. This is a record, not a ledger: nothing here was written
to the database, and nothing in the database reads it.

## Why this file exists

The hosted database has **no project migration ledger**.
`supabase_migrations.schema_migrations` does not exist there; the only
migration tables are Supabase's own (`auth.schema_migrations`,
`realtime.schema_migrations`, `storage.migrations`). So no tool can say which of
these files have run, and the schema shows that it was not built by running
them in order. Three findings point that way:

- `profiles` has no `email` column, which 0001 declares, and has `username`,
  `plan` and `role`, which no migration declares.
- `anon` holds EXECUTE on `accept_project_invitation`, which 0004 revokes.
- The deployed `handle_new_user()` is not the one 0010 installs.

Until a ledger exists, this file is the only account of what was applied.

## Rules while there is no ledger

- **Never** `supabase db push`, `supabase db reset` or `supabase migration
  repair` against this project. With no ledger, `db push` treats every file as
  pending and would re-run all of them, 0009 and 0010 included. Re-running 0010
  on the hosted shape stops new accounts from getting a profile.
- Never create `supabase_migrations.schema_migrations` by hand.
- A migration is applied one file at a time, by its owner, in one transaction:
  `psql "$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -f supabase/migrations/<file>`.
- Every application is recorded below in the same change: date, who ran it,
  the file's SHA-256, how it was run, and what was checked afterwards.

## How to read the status

Existence of a table or a function is **not** proof that a migration file was
applied. A file contains many statements (columns, constraints, grants,
policies, triggers, function bodies), and any of them may have been created by
something else, changed later, or never run. The three statuses mean:

| Status | Meaning |
|---|---|
| **Applied** | Someone reported running the complete file successfully, and what was checked afterwards agrees. |
| **Partial evidence** | Some of the file's effects are confirmed present. That does not establish that the file ran, nor that its other statements are in effect, and some are confirmed **not** in effect. |
| **Unknown** | Nothing establishes that the file ran. Where some of its effects are confirmed absent, that is noted; it still cannot say whether the file never ran or ran and was undone. |

Where each piece of evidence came from:

- **[probe]** A read through the public REST API with the publishable key. The
  error code says whether a table or column exists (`42501` permission denied =
  it exists; `PGRST205` / `42703` = it does not). Reads nothing else.
- **[operator]** A read-only query the project owner ran in the SQL editor and
  reported back.
- **[report]** The project owner's report that a statement or file was
  executed.

## Status

### Applied

| File | Evidence | Not yet confirmed |
|---|---|---|
| `0011_project_comments.sql` | [report] Executed by the project owner. [operator] `project_comments` exists, RLS on, exactly 4 policies, 12 columns, in `supabase_realtime`. [probe] `anon` is refused (`42501`). | The indexes, the `project_comments_touch` and `project_comments_guard_identity` triggers, the body of `guard_comment_identity()`, the grants to `authenticated`. **Revision:** most likely the text at commit `6870087` (SHA-256 `c9c0d800…`), going by when it was applied. The file now in the repository (`a66e429`, SHA-256 `731ecf0e…`) adds one statement, `revoke all on public.project_comments from anon;`, which the owner ran separately afterwards [report]. Which text was run should be confirmed by whoever ran it. |

### Partial evidence

| File | Confirmed present | Confirmed **not** in effect | Unknown |
|---|---|---|---|
| `0001_init.sql` | [probe] All nine tables exist. [operator] `on_auth_user_created` on `auth.users`, enabled, calling `handle_new_user`. | [operator] `profiles` does not have the shape 0001 declares: no `email`, a nullable `display_name`, and `username`/`plan`/`role` columns no migration declares. No `profiles_display_name_length` constraint. The deployed `handle_new_user()` is not 0001's. | The helper functions (`can_read_project`, `can_write_project`, `project_role`, …), the policies, the grants, the other triggers. |
| `0003_workspaces.sql` | [probe] `workspaces` exists. | — | Its columns, policies and trigger. |
| `0004_invitations.sql` | [probe] `project_invitations` exists with all nine columns redemption uses. [operator] `accept_project_invitation(text)`: owned by `postgres`, SECURITY DEFINER, `search_path = public, pg_temp`, returns `text`, body reads `profiles.email` as 0004's does. | [operator] `anon` has EXECUTE on the function. 0004 revokes it from PUBLIC and grants only `authenticated`. | `guard_invitation_update()` and its trigger, the table's policies and grants. |
| `0008_ai_requests.sql` | [probe] `ai_requests` exists. | — | Its columns, policies and grants. |

### Unknown

| File | What is known |
|---|---|
| `0002_github_remote.sql` | Nothing. Its tables are in the `private` schema, which the REST API does not expose. |
| `0005_editor_saves.sql` | Nothing. Not inspected. |
| `0006_restore_project_insert_policy.sql` | Nothing. Not inspected. |
| `0007_project_select_on_new_row.sql` | Nothing. Not inspected. |
| `0009_container_workspaces.sql` | **Its effect is absent:** [probe] `container_workspaces` does not exist (`PGRST205`). Not a decided migration either; whether it should ever run is an open product decision. |
| `0010_profile_bootstrap.sql` | **Its main effect is absent:** [operator] the deployed `handle_new_user()` writes `username` and does not write `email`; 0010's writes `email`. [operator] All five accounts have profiles, which is consistent with 0010's backfill having run and equally with it never having been needed. **Must not be run against the hosted database:** it writes `profiles.email`, which does not exist there. |

### Pending

| File | State |
|---|---|
| `0012_invitation_identity.sql` | Not applied. Under review. Its SHA-256 is recorded here when it is. |

## File checksums (as of this record)

So a later record can say exactly which text ran.

| File | SHA-256 |
|---|---|
| `0001_init.sql` | `12d558b2fb187c6a6b532db230701b7bbc27d326e06a537222565c68e2b998de` |
| `0002_github_remote.sql` | `6344e48832cef0b42d396350cfa6a9a191d5976e6c9784ebe0c396832bf5d6c4` |
| `0003_workspaces.sql` | `b1d1282e5dfcecb5a264bc53c33baf56700233f4b18d8e5d39423748d3c596f8` |
| `0004_invitations.sql` | `28de4839fcad640c78b06961971cf0118f231c826cc55198a5b0ec3d7b37899f` |
| `0005_editor_saves.sql` | `956094096adde5a53b44009a2e24320d8d91016ae3cdc34249703684a821578f` |
| `0006_restore_project_insert_policy.sql` | `6b221d56186e7f509398597f818845cae71d5f94bc377e87482f2423a53347ac` |
| `0007_project_select_on_new_row.sql` | `997801f7248109fbbe5fbda1b6ffab9b2f31c5616820dc0ad95ebbe618a3a747` |
| `0008_ai_requests.sql` | `04caa632f3f0e19e11d81667cfacaf2d971abbd17bccc1e5a66cca906cfb0650` |
| `0009_container_workspaces.sql` | `cbd7774afc62719f20b3d7309fe9e164572c25f88aaea6c30bfece99adbe7069` |
| `0010_profile_bootstrap.sql` | `b99a05dda8296fd112087010d7d8ed27b9374f99726651206d0eefd1cb3235f3` |
| `0011_project_comments.sql` (repository) | `731ecf0e652aecc83b9aab86c4f577b808afe21a6ac281ac2a658d6b17c558cc` |
| `0011_project_comments.sql` (at `6870087`, likely applied) | `c9c0d80097d3509d94d829c13791bf458ae386427dd4cb801d5894c614856df5` |

## Turning "partial" and "unknown" into answers

Without changing anything, a read-only comparison settles most of the table
above. Run the same catalogue queries against a scratch database built from
these files and against the hosted one, and compare. Per object:

- tables and columns, with types, nullability and defaults
  (`information_schema.columns`);
- constraints (`pg_get_constraintdef`);
- functions: owner, security, `search_path`, ACL, and `md5(prosrc)`;
- triggers (`pg_trigger`), policies (`pg_policies`), table grants
  (`information_schema.role_table_grants`).

Where a migration's every object matches, it moves to **applied (by
comparison)**; where anything differs, the difference is the drift to decide
about. A schema-only dump (`supabase db dump --schema-only`, or `pg_dump
--schema-only` with a read-only role) kept beside this file is the same evidence
in one piece.

Establishing a real ledger afterwards, whether by the CLI's own tooling or by a
baseline migration built from that dump, is a separate decision, and is not
made here.

## Applications

None recorded since this file was created.

<!--
Template:

### <file> — <YYYY-MM-DD>
- Run by:
- SHA-256 of the text run:
- How: psql -1 -v ON_ERROR_STOP=1 -f … (direct connection, role postgres)
- Checked afterwards:
-->
