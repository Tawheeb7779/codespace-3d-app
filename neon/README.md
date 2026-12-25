# Neon and Better Auth

The database and sign-in that will replace Supabase. The live site does not use
any of this yet.

| | |
|---|---|
| `neon/migrations/` | Schema, applied in order by `npm run neon:migrate` |
| `server/`, `api/auth.ts` | Better Auth, served from `/api/auth` |
| `scripts/neon/import-users.mjs` | Copies accounts from Supabase, keeping every id |
| `tests/neon/` | `npm run test:neon`: all of the above against real PostgreSQL |

## Setting up a Neon project

1. Create a project on PostgreSQL 18, apart from anything in production.
2. Apply the schema with the **direct** connection string (no `-pooler` in the
   host):

   ```bash
   MIGRATION_DATABASE_URL='…' npm run neon:migrate
   ```

3. Give the auth server its own login. The project's owner role ignores row
   level security, so the server must not use it. In Neon's SQL editor:

   ```sql
   alter role auth_service login password '…';
   ```

4. Set the variables listed in `.env.example` in Vercel, for **Preview** only.
   `AUTH_DATABASE_URL` is the pooled host with the `auth_service` role.
5. Register these redirect addresses with Google and GitHub:

   ```
   {BETTER_AUTH_URL}/api/auth/callback/google
   {BETTER_AUTH_URL}/api/auth/callback/github
   ```

When the Data API is enabled later, leave **default grants off**. They let
every signed-in person write to every table in `public`.

## Putting a deployment on this backend

Set `VITE_NEON_DATA_API_URL` to the Data API address and build. The Supabase
settings are then ignored, so a deployment is on one or the other. Set it for
Preview only.

Editing the same file together, presence and live comment updates have no
replacement yet and say so. Editing alone, saving, comments and invitations do
not need them.

## Testing the whole application

`npm run test:neon` also drives the built application in Chromium when
`POSTGREST_BIN` names a [PostgREST](https://github.com/PostgREST/postgrest/releases)
binary, which stands in for the Data API. Without it that suite is skipped, and
the run says so. Its project tables come from `supabase/migrations`, which
differ from the hosted database.

## Reading the hosted schema

`scripts/neon/inspect-source.sql` returns the structure of the Supabase database
as one JSON value, with counts and no personal data. The project tables on Neon
are written from its answer, because the files in `supabase/migrations` are
known to differ from it.

## Copying accounts

```bash
SOURCE_DATABASE_URL='…' TARGET_DATABASE_URL='…' node scripts/neon/import-users.mjs
```

That is a rehearsal: it writes, compares every row with the source, and rolls
back. `--commit` keeps the result. The source is only ever read, in a read-only
transaction. Anything it cannot carry stops the run and is listed by id.

Passwords keep working: Supabase's bcrypt hashes are copied as they are and
checked as bcrypt. Sessions do not carry over, so everybody signs in once more.
