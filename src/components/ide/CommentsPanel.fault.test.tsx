import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * What the person actually sees when the comments table is not there.
 *
 * The hosted database is missing `project_comments`, so before this the panel
 * rendered PostgREST's own sentence — "Could not find the table
 * 'public.project_comments' in the schema cache" — in a red box, with a Retry
 * button that could not work. These tests hold the replacement to the things
 * that matter about it and are easy to get wrong in the other direction:
 *
 *   - the database's words are not on screen, and neither is a SQL identifier;
 *   - a refusal still reads as a refusal, not as "not configured yet";
 *   - no composer is offered for comments that cannot be stored;
 *   - the rest of the workspace is untouched by the failure;
 *   - and the state clears the moment the table exists, without a reload.
 */

const listComments = vi.hoisted(() => vi.fn());

vi.mock('@/lib/supabase', () => ({
  supabase: {
    channel: () => ({
      on() {
        return this;
      },
      subscribe() {
        return this;
      },
      unsubscribe: () => Promise.resolve('ok'),
    }),
  },
}));

vi.mock('@/lib/collab/comments', async () => {
  const real = await vi.importActual<typeof import('@/lib/collab/comments')>(
    '@/lib/collab/comments',
  );
  return { ...real, listComments };
});

/** The stores the panel reads, each answering one fixed state. */
const fileState = { projectId: 'p1', canWrite: () => true };
vi.mock('@/stores/fileStore', () => ({
  useFileStore: (select: (s: typeof fileState) => unknown) => select(fileState),
}));

const authState = { user: { id: 'u1', email: 'amina@example.com' } };
vi.mock('@/stores/authStore', () => ({
  useAuthStore: (select: (s: typeof authState) => unknown) => select(authState),
}));

const editorState = { activePath: 'src/main.ts', revealLocation: vi.fn() };
vi.mock('@/stores/editorStore', () => ({
  useEditorStore: (select: (s: typeof editorState) => unknown) => select(editorState),
}));

const memberState = {
  members: [{ userId: 'u1', email: 'amina@example.com', displayName: 'Amina', role: 'admin' }],
};
vi.mock('@/stores/memberStore', () => ({
  useMemberStore: (select: (s: typeof memberState) => unknown) => select(memberState),
}));

const { CommentsPanel } = await import('@/components/ide/CommentsPanel');
const { forgetSettledComments, useCommentStore } = await import('@/stores/commentStore');
const { commentsError } = await import('@/lib/collab/commentsFault');

const MISSING_TABLE = {
  code: 'PGRST205',
  message: "Could not find the table 'public.project_comments' in the schema cache",
};
const DENIED = { code: '42501', message: 'permission denied for table project_comments' };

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
  createdAt: Date.now(),
};

/**
 * The editor the panel sits beside.
 *
 * Rendered as a sibling so "comments failed" and "the workspace still works"
 * are checked in one tree: if the panel threw, this would not be on screen.
 */
function Workspace() {
  return (
    <div>
      <div data-testid="editor">src/main.ts</div>
      <CommentsPanel />
    </div>
  );
}

beforeEach(() => {
  listComments.mockReset();
  // Each test starts with no remembered verdict, so the order these run in
  // cannot decide what the first read returns.
  useCommentStore.getState().leave();
  forgetSettledComments();
});

describe('when the comments table is there', () => {
  it('shows the comments, and a box to add one', async () => {
    listComments.mockResolvedValue([comment]);
    render(<Workspace />);

    expect(await screen.findByText('This branch is never taken.')).toBeTruthy();
    expect(screen.getByPlaceholderText(/Comment on main\.ts/i)).toBeTruthy();
  });
});

describe('when the comments table is missing', () => {
  beforeEach(() => listComments.mockRejectedValue(commentsError(MISSING_TABLE)));

  it('says comments are unavailable and the workspace is not', async () => {
    render(<Workspace />);

    expect(await screen.findByText('Comments are unavailable')).toBeTruthy();
    expect(screen.getByText(/not configured yet/i)).toBeTruthy();
    expect(screen.getByText(/remain available/i)).toBeTruthy();
  });

  it('puts none of the database on screen', async () => {
    render(<Workspace />);
    await screen.findByText('Comments are unavailable');

    const shown = document.body.textContent ?? '';
    expect(shown).not.toContain('schema cache');
    expect(shown).not.toContain('project_comments');
    expect(shown).not.toContain('PGRST205');
  });

  it('leaves the editor alongside it working', async () => {
    render(<Workspace />);
    await screen.findByText('Comments are unavailable');

    // The panel did not take the tree down with it.
    expect(screen.getByTestId('editor').textContent).toBe('src/main.ts');
  });

  it('offers no box for a comment it cannot store', async () => {
    render(<Workspace />);
    await screen.findByText('Comments are unavailable');

    expect(screen.queryByPlaceholderText(/Comment on/i)).toBeNull();
  });

  it('is not presented as an error the reader caused', async () => {
    render(<Workspace />);
    await screen.findByText('Comments are unavailable');

    // `ErrorState` is the red alert box; an unprovisioned service is not that.
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('recovers when the table appears, without a reload', async () => {
    render(<Workspace />);
    await screen.findByText('Comments are unavailable');

    // The migration has been applied.
    listComments.mockReset();
    listComments.mockResolvedValue([comment]);
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));

    expect(await screen.findByText('This branch is never taken.')).toBeTruthy();
    expect(screen.queryByText('Comments are unavailable')).toBeNull();
    expect(screen.getByPlaceholderText(/Comment on main\.ts/i)).toBeTruthy();
  });
});

describe('when the read is refused', () => {
  it('reads as a refusal, not as a service nobody set up', async () => {
    listComments.mockRejectedValue(commentsError(DENIED));
    render(<Workspace />);

    expect(await screen.findByText('Comments are not yours to read')).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByText(/not configured yet/i)).toBeNull();
    expect(document.body.textContent).not.toContain('project_comments');
  });

  it('offers a retry, because signing in again changes the answer', async () => {
    listComments.mockRejectedValue(commentsError(DENIED));
    render(<Workspace />);
    await screen.findByText('Comments are not yours to read');

    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});

describe('when something else fails', () => {
  it('says so without showing the SQL, and keeps the editor up', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    listComments.mockRejectedValue(
      commentsError({ code: '23505', message: 'duplicate key value violates unique constraint' }),
    );
    render(<Workspace />);

    expect(await screen.findByText('Comments could not be loaded')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('editor')).toBeTruthy());
    expect(document.body.textContent).not.toContain('duplicate key');
  });
});
