import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createDatabase, type Database } from './harness';

let db: Database;
beforeAll(async () => void (db = await createDatabase()));
afterAll(async () => db?.drop());

const insert = 'insert into better_auth."user" ("id","name","email","emailVerified") values ($1,$2,$3,true)';
const add = (client: pg.ClientBase, name: string, id = randomUUID()) => client.query(insert, [id, name, `${id}@example.test`]).then(() => id);
const username = async (client: pg.ClientBase | pg.Pool, id: string) =>
  (await client.query('select username from public.profiles where id = $1', [id])).rows[0]?.username as string | undefined;

/** Run against a deliberately broken table, then undo it. */
async function broken<T>(change: string, body: (client: pg.PoolClient, notices: string[]) => Promise<T>): Promise<T> {
  const client = await db.admin.connect();
  const notices: string[] = [];
  const listen = (notice: { message?: string; detail?: string; hint?: string }) => notices.push([notice.message, notice.detail, notice.hint].join(' '));
  client.on('notice', listen);
  try {
    await client.query('begin');
    await client.query(change);
    await client.query('savepoint before');
    return await body(client, notices);
  } finally {
    await client.query('rollback');
    client.off('notice', listen);
    client.release();
  }
}
const refused = (client: pg.PoolClient, name: string, id = randomUUID()) =>
  client.query(insert, [id, name, `${id}@example.test`]).then(() => null, async (error: pg.DatabaseError) => {
    await client.query('rollback to savepoint before');
    return { code: error.code, text: [error.message, error.detail, error.hint, error.where].join(' '), left: (await client.query('select 1 from better_auth."user" where id = $1', [id])).rowCount };
  });

describe('usernames', () => {
  it('follow the deployed rules', async () => {
    const client = await db.admin.connect();
    try {
      const made: Record<string, string | undefined> = {};
      for (const name of ['Bo Lindqvist', '__.. Mixed   CASE --__', 'Ada _ Lovelace', 'محمد', 'q'.repeat(45), '   ']) made[name] = await username(client, await add(client, name));
      expect(made['Bo Lindqvist']).toBe('bo_lindqvist');
      expect(made['__.. Mixed   CASE --__']).toBe('mixed_case');
      expect(made['Ada _ Lovelace']).toBe('ada___lovelace');
      expect(made['محمد']).toBe('developer');
      expect(made['q'.repeat(45)]).toBe('q'.repeat(40));
      expect(await username(client, await add(client, 'q'.repeat(45)))).toBe(`${'q'.repeat(38)}_1`);
      expect(await username(client, await add(client, 'سارة'))).toBe('developer_1');
    } finally {
      client.release();
    }
  });

  it('are given out once each when two people with one name sign up at the same moment', async () => {
    const [first, second] = [await db.admin.connect(), await db.admin.connect()];
    try {
      await first.query('begin');
      const a = await add(first, 'Same Moment');
      // The second waits on the first's uncommitted row.
      const waiting = add(second, 'Same Moment');
      const early = await Promise.race([waiting.then(() => 'done'), new Promise((resolve) => setTimeout(() => resolve('waiting'), 300))]);
      expect(early).toBe('waiting');
      await first.query('commit');
      expect([await username(first, a), await username(second, await waiting)]).toEqual(['same_moment', 'same_moment_1']);
    } finally {
      first.release();
      second.release();
    }
  });
});

describe('an account always has a profile', () => {
  it('falls back to the id when the profile somebody would expect is refused', async () => {
    const id = 'dddddddd-1111-4000-8000-000000000001';
    await broken(`alter table public.profiles add constraint t check (display_name <> 'Amina Bello') not valid`, async (client, notices) => {
      await add(client, 'Amina Bello', id);
      expect(await username(client, id)).toBe('developer_dddddddd1111');
      expect(notices.join()).toContain('SQLSTATE 23514, constraint t');
      // Same first twelve characters: the longer form.
      const twin = 'dddddddd-1111-4000-8000-000000000002';
      await add(client, 'Amina Bello', twin);
      expect(await username(client, twin)).toBe('developer_dddddddd111140008000000000000000'.slice(0, 40));
    });
  });

  it('is refused, with nothing left behind and nothing personal said, when no profile can be written', async () => {
    await broken(
      `create function pg_temp.leaky() returns trigger language plpgsql as $f$ begin
         raise exception 'rejected % / %', new.display_name, new.username using detail = row_to_json(new)::text; end $f$;
       create trigger t before insert on public.profiles for each row execute function pg_temp.leaky()`,
      async (client, notices) => {
        const reply = await refused(client, 'Amina Bello');
        expect(reply).toMatchObject({ code: 'P0001', left: 0 });
        expect(`${reply?.text} ${notices.join()}`).not.toMatch(/amina|bello|rejected|example\.test/i);
      },
    );
  });

  it('is refused rather than created bare when something silently drops the row', async () => {
    await broken(
      `create function pg_temp.dropper() returns trigger language plpgsql as $f$ begin return null; end $f$;
       create trigger t before insert on public.profiles for each row execute function pg_temp.dropper()`,
      async (client) => expect(await refused(client, 'Vanishing')).toMatchObject({ code: 'P0001', left: 0 }),
    );
  });

  it('gives an answer, not an endless loop, when a different unique index keeps refusing the row', async () => {
    await broken('create unique index t on public.profiles ((plan)) where display_name = $$Stuck$$', async (client) => {
      await add(client, 'Stuck');
      const id = await add(client, 'Stuck');
      expect(await username(client, id)).toMatch(/^developer_[0-9a-f]{12}$/);
    });
  });

  it('leaves with the account', async () => {
    const client = await db.admin.connect();
    try {
      const id = await add(client, 'Going');
      await client.query('delete from better_auth."user" where id = $1', [id]);
      expect(await username(client, id)).toBeUndefined();
    } finally {
      client.release();
    }
  });
});
