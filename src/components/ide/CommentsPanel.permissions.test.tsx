import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

/**
 * Who is offered what, and what a comment looks like once its author has gone.
 *
 * Two defects are pinned here, and they are the same defect in two places: an
 * affordance offered on authorship alone, where the database also requires
 * write access. An author demoted to viewer saw an enabled Resolve button, and
 * any viewer on a public project saw a Reply link — both of which ended in a
 * refusal from Postgres after the person had already acted. The right gate is
 * the policy's own: `can_write_project and (author or administrator)` for
 * resolving and replying, authorship or administration alone for deleting, so
 * somebody demoted to viewer can still take their own words back.
 *
 * The rest is the deleted-account case. `author_id` is now
 * `on delete set null`, so a comment outlives its author instead of taking
 * other people's replies down with it, and the panel has to say so without
 * crediting anybody.
 */

const state = {
  canWrite: true,
  role: 'admin' as 'admin' | 'editor' | 'viewer',
};

vi.mock('@/lib/supabase', () => ({ supabase: null }));

vi.mock('@/stores/fileStore', () => ({
  useFileStore: (select: (s: { projectId: string; canWrite: () => boolean }) => unknown) =>
    select({ projectId: 'p1', canWrite: () => state.canWrite }),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: (select: (s: { user: { id: string; email: string } }) => unknown) =>
    select({ user: { id: 'u1', email: 'amina@example.com' } }),
}));

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: (
    select: (s: { activePath: string; revealLocation: () => void }) => unknown,
  ) => select({ activePath: 'src/main.ts', revealLocation: () => undefined }),
}));

vi.mock('@/stores/memberStore', () => ({
  useMemberStore: (select: (s: { members: unknown[] }) => unknown) =>
    select({
      members: [
        { userId: 'u1', email: 'amina@example.com', displayName: 'Amina', role: state.role },
        { userId: 'u2', email: 'bo@example.com', displayName: 'Bo', role: 'editor' },
      ],
    }),
}));

const { CommentsPanel } = await import('@/components/ide/CommentsPanel');
const { useCommentStore } = await import('@/stores/commentStore');

const comment = (over: Record<string, unknown>) => ({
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
  ...over,
});

/** Put the store in a loaded state with these comments and no fault. */
const loaded = (comments: ReturnType<typeof comment>[]) =>
  useCommentStore.setState({
    projectId: 'p1',
    comments,
    loading: false,
    fault: null,
    live: true,
    // The panel reads once on mount; with no Supabase client that read would
    // replace this state with the unconfigured fault.
    load: async () => undefined,
  } as never);

beforeEach(() => {
  state.canWrite = true;
  state.role = 'admin';
});

describe('resolving a thread', () => {
  it('is offered to an author who may write', () => {
    state.role = 'editor';
    loaded([comment({})]);
    render(<CommentsPanel />);

    expect(
      screen.getByRole('button', { name: 'Resolve this thread' }).hasAttribute('disabled'),
    ).toBe(false);
  });

  it('is not offered to an author who may no longer write', () => {
    // The case that produced a refusal: write access was taken away, the
    // button stayed enabled because the comment was still theirs.
    state.role = 'viewer';
    state.canWrite = false;
    loaded([comment({})]);
    render(<CommentsPanel />);

    expect(
      screen.getByRole('button', { name: 'Resolve this thread' }).hasAttribute('disabled'),
    ).toBe(true);
  });

  it('is not offered to an administrator with no write access either', () => {
    state.role = 'admin';
    state.canWrite = false;
    loaded([comment({ authorId: 'u2', authorName: 'Bo' })]);
    render(<CommentsPanel />);

    expect(
      screen.getByRole('button', { name: 'Resolve this thread' }).hasAttribute('disabled'),
    ).toBe(true);
  });

  it('is not offered on somebody else\'s thread to a plain editor', () => {
    state.role = 'editor';
    loaded([comment({ authorId: 'u2', authorName: 'Bo' })]);
    render(<CommentsPanel />);

    expect(
      screen.getByRole('button', { name: 'Resolve this thread' }).hasAttribute('disabled'),
    ).toBe(true);
  });
});

describe('replying', () => {
  it('is offered to somebody who may write', () => {
    loaded([comment({})]);
    render(<CommentsPanel />);

    expect(screen.getByRole('button', { name: 'Reply' })).toBeTruthy();
  });

  it('is not offered to a viewer who may read the discussion and add nothing', () => {
    state.role = 'viewer';
    state.canWrite = false;
    loaded([comment({})]);
    render(<CommentsPanel />);

    expect(screen.queryByRole('button', { name: 'Reply' })).toBeNull();
  });
});

describe('deleting', () => {
  it('stays available to an author who may no longer write', () => {
    // Deliberately not gated on write access: the delete policy is authorship
    // or administration, so somebody demoted to viewer can still take their
    // own words back. Gating all three affordances alike would be wrong here.
    state.role = 'viewer';
    state.canWrite = false;
    loaded([comment({})]);
    render(<CommentsPanel />);

    expect(screen.getByRole('button', { name: 'Delete this thread' })).toBeTruthy();
  });
});

describe('a comment whose author has been deleted', () => {
  it('is still shown, with its words intact', () => {
    loaded([comment({ authorId: null, authorName: 'Deleted account' })]);
    render(<CommentsPanel />);

    expect(screen.getByText('This branch is never taken.')).toBeTruthy();
    expect(screen.getByText('Deleted account')).toBeTruthy();
  });

  it('belongs to nobody, so a plain editor is offered no delete', () => {
    state.role = 'editor';
    loaded([comment({ authorId: null, authorName: 'Deleted account' })]);
    render(<CommentsPanel />);

    expect(screen.queryByRole('button', { name: 'Delete this thread' })).toBeNull();
  });

  it('can still be administered, which is what the policies allow', () => {
    state.role = 'admin';
    loaded([comment({ authorId: null, authorName: 'Deleted account' })]);
    render(<CommentsPanel />);

    expect(screen.getByRole('button', { name: 'Delete this thread' })).toBeTruthy();
  });

  it('keeps the replies under it readable and attributed', () => {
    // The whole point of `on delete set null`: one person leaving must not
    // erase the conversation the others had.
    loaded([
      comment({ authorId: null, authorName: 'Deleted account' }),
      comment({ id: 'c2', parentId: 'c1', authorId: 'u2', authorName: 'Bo', body: 'It is, when the flag is off.' }),
    ]);
    render(<CommentsPanel />);

    expect(screen.getByText('It is, when the flag is off.')).toBeTruthy();
    expect(screen.getByText('Bo')).toBeTruthy();
  });
});
