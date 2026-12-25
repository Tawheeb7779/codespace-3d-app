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

## Copying accounts

```bash
SOURCE_DATABASE_URL='…' TARGET_DATABASE_URL='…' node scripts/neon/import-users.mjs
```

That is a rehearsal: it writes, compares every row with the source, and rolls
back. `--commit` keeps the result. The source is only ever read, in a read-only
transaction. Anything it cannot carry stops the run and is listed by id.

Passwords keep working: Supabase's bcrypt hashes are copied as they are and
checked as bcrypt. Sessions do not carry over, so everybody signs in once more.
