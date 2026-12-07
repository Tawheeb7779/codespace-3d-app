import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * How the store behaves when the comments table is not there.
 *
 * The hosted database is missing `project_comments` — migration 0011 has not
 * been applied — so this is not a hypothetical path. What it has to get right
 * is a set of things that conflict: report the absence clearly, keep it
 * distinguishable from a refusal, stop making a request that cannot succeed,
 * and still let somebody get comments the moment the table appears without
 * reloading the application.
 *
 * The last two are the pair worth testing hardest. Caching the verdict is what
 * stops the request storm; forgetting it on demand is what makes recovery
 * possible. Either one alone is a bug.
 */

const listComments = vi.hoisted(() => vi.fn());
const client = vi.hoisted(() => ({ present: true }));

vi.mock('@/lib/supabase', () => ({
  get supabase() {
    return client.present
      ? {
          channel: () => ({
            on() {
              return this;
            },
            subscribe() {
              return this;
            },
            unsubscribe: () => Promise.resolve('ok'),
          }),
        }
      : null;
  },
}));

vi.mock('@/lib/collab/comments', async () => {
  const real = await vi.importActual<typeof import('@/lib/collab/comments')>(
    '@/lib/collab/comments',
  );
  return { ...real, listComments };
});

import { forgetSettledComments, useCommentStore } from '@/stores/commentStore';
import { commentsError } from '@/lib/collab/commentsFault';

const MISSING_TABLE = {
  code: 'PGRST205',
  message: "Could not find the table 'public.project_comments' in the schema cache",
};

const comment = {
  id: 'c1',
  projectId: 'p1',
  parentId: null,
  authorId: 'u1',
  authorName: 'Amina',
  path: 'src/main.ts',
  line: 3,
  body: 'This branch is never taken.',
  mentions: [],
  resolvedAt: null,
  createdAt: 1,
};

/**
 * A fresh project id per test, and no remembered verdict carried into it.
 *
 * Both, deliberately. The id keeps the tests independent of each other's
 * projects; `forgetSettledComments` keeps them independent of each other's
 * order, which a suite that shared module state would not be.
 */
let project = 0;
const nextProject = () => `p-${(project += 1)}`;

beforeEach(() => {
  client.present = true;
  listComments.mockReset();
  useCommentStore.getState().leave();
  forgetSettledComments();
});

afterEach(() => vi.restoreAllMocks());

describe('when the comments table is there', () => {
  it('loads them, with no fault', async () => {
    listComments.mockResolvedValue([comment]);
    await useCommentStore.getState().load(nextProject());

    const state = useCommentStore.getState();
    expect(state.comments).toHaveLength(1);
    expect(state.fault).toBeNull();
    expect(state.loading).toBe(false);
    expect(state.threads()).toHaveLength(1);
  });
});

describe('when the table is missing', () => {
  it('reports an unavailable state rather than the database\'s words', async () => {
    listComments.mockRejectedValue(commentsError(MISSING_TABLE));
    await useCommentStore.getState().load(nextProject());

    const { fault } = useCommentStore.getState();
    expect(fault?.kind).toBe('unavailable');
    expect(fault?.message).not.toContain('schema cache');
    expect(fault?.message).toContain('remain available');
  });

  it('does not pretend the list loaded empty', async () => {
    listComments.mockRejectedValue(commentsError(MISSING_TABLE));
    await useCommentStore.getState().load(nextProject());

    const state = useCommentStore.getState();
    expect(state.comments).toEqual([]);
    // An empty list with no fault is "no comments yet", which would be a lie.
    expect(state.fault).not.toBeNull();
  });

  /** The request storm this was written to stop. */
  it('asks once, however many times the panel mounts', async () => {
    listComments.mockRejectedValue(commentsError(MISSING_TABLE));
    const id = nextProject();

    await useCommentStore.getState().load(id);
    await useCommentStore.getState().load(id);
    await useCommentStore.getState().load(id);

    expect(listComments).toHaveBeenCalledTimes(1);
    expect(useCommentStore.getState().fault?.kind).toBe('unavailable');
  });

  it('still shows the state when it answers from what it remembers', async () => {
    listComments.mockRejectedValue(commentsError(MISSING_TABLE));
    const id = nextProject();
    await useCommentStore.getState().load(id);
    useCommentStore.getState().leave();

    await useCommentStore.getState().load(id);
    expect(useCommentStore.getState().fault?.kind).toBe('unavailable');
    expect(useCommentStore.getState().loading).toBe(false);
  });

  it('does not open a change-event subscription it cannot use', async () => {
    listComments.mockRejectedValue(commentsError(MISSING_TABLE));
    await useCommentStore.getState().load(nextProject());
    expect(useCommentStore.getState().live).toBe(false);
  });
});

describe('when the read is refused', () => {
  const DENIED = { code: '42501', message: 'permission denied for table project_comments' };

  it('is a distinct state from a missing table', async () => {
    listComments.mockRejectedValue(commentsError(DENIED));
    await useCommentStore.getState().load(nextProject());

    const { fault } = useCommentStore.getState();
    expect(fault?.kind).toBe('forbidden');
    expect(fault?.message).toMatch(/do not have access/i);
    expect(fault?.message).not.toContain('project_comments');
  });

  it('is asked again on the next mount, because the answer can change', async () => {
    listComments.mockRejectedValue(commentsError(DENIED));
    const id = nextProject();

    await useCommentStore.getState().load(id);
    await useCommentStore.getState().load(id);

    // Signing in again, or being granted a role, changes this answer — so
    // unlike a missing table it is not remembered.
    expect(listComments).toHaveBeenCalledTimes(2);
  });
});

describe('when the request never arrives', () => {
  it('is reported as a connection problem, and retried on the next mount', async () => {
    listComments.mockRejectedValue(commentsError(new TypeError('Failed to fetch')));
    const id = nextProject();

    await useCommentStore.getState().load(id);
    expect(useCommentStore.getState().fault?.kind).toBe('offline');

    await useCommentStore.getState().load(id);
    expect(listComments).toHaveBeenCalledTimes(2);
  });
});

describe('a deployment with no shared backend', () => {
  it('says so without making a request', async () => {
    client.present = false;
    await useCommentStore.getState().load(nextProject());

    expect(listComments).not.toHaveBeenCalled();
    expect(useCommentStore.getState().fault?.kind).toBe('unconfigured');
  });
});

describe('recovering once the service exists', () => {
  it('reads again when asked to, and clears the state', async () => {
    listComments.mockRejectedValue(commentsError(MISSING_TABLE));
    const id = nextProject();
    await useCommentStore.getState().load(id);
    expect(useCommentStore.getState().fault?.kind).toBe('unavailable');

    // The migration has been applied.
    listComments.mockReset();
    listComments.mockResolvedValue([comment]);
    await useCommentStore.getState().recheck();

    const state = useCommentStore.getState();
    expect(state.fault).toBeNull();
    expect(state.comments).toHaveLength(1);
    expect(listComments).toHaveBeenCalledTimes(1);
  });

  it('keeps the unavailable state when the table is still missing', async () => {
    listComments.mockRejectedValue(commentsError(MISSING_TABLE));
    const id = nextProject();
    await useCommentStore.getState().load(id);
    await useCommentStore.getState().recheck();

    // Two reads, not a loop: one on mount and one for the button press.
    expect(listComments).toHaveBeenCalledTimes(2);
    expect(useCommentStore.getState().fault?.kind).toBe('unavailable');
  });

  it('does nothing when no project is open', async () => {
    useCommentStore.getState().leave();
    await useCommentStore.getState().recheck();
    expect(listComments).not.toHaveBeenCalled();
  });
});

describe('leaving a project', () => {
  it('clears the fault, so the next project starts clean', async () => {
    listComments.mockRejectedValue(commentsError(MISSING_TABLE));
    await useCommentStore.getState().load(nextProject());
    useCommentStore.getState().leave();

    const state = useCommentStore.getState();
    expect(state.fault).toBeNull();
    expect(state.projectId).toBeNull();
    expect(state.comments).toEqual([]);
  });
});
