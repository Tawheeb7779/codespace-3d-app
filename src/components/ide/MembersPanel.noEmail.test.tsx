import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

/**
 * What the panel shows now that a member's address is not readable.
 *
 * The address is gone from `ProjectMember` because there is nowhere secure to
 * get it: the hosted `profiles` has no `email` column, and `auth.users` is not
 * reachable from a browser under any policy. The two places an address is
 * still legitimately known are unchanged and checked here — the signed-in
 * account reads its own from the session, and a pending invitation carries the
 * address it was sent to.
 *
 * The rest is about not leaving a hole where the line used to be. A member row
 * keeps two lines; the second one says something true.
 */

const listMembers = vi.hoisted(() => vi.fn());
const listInvitations = vi.hoisted(() => vi.fn());

vi.mock('@/lib/repo', () => ({
  repositoryFor: () => ({ listMembers, listInvitations }),
}));

vi.mock('@/lib/supabase', () => ({ isSupabaseConfigured: true, supabase: {} }));

const { MembersPanel } = await import('@/components/ide/MembersPanel');
const { useMemberStore } = await import('@/stores/memberStore');
const { useFileStore } = await import('@/stores/fileStore');
const { useAuthStore } = await import('@/stores/authStore');

const DAY = 24 * 60 * 60 * 1000;

const member = (over: Record<string, unknown> = {}) => ({
  id: 'm1',
  projectId: 'p1',
  userId: 'u2',
  displayName: 'Bo',
  role: 'editor' as const,
  addedAt: Date.now() - 3 * DAY,
  ...over,
});

beforeEach(() => {
  listMembers.mockReset();
  listInvitations.mockReset();
  listInvitations.mockResolvedValue([]);
  useAuthStore.setState({
    user: { id: 'u1', email: 'amina@example.com', displayName: 'Amina' },
    localMode: false,
  } as never);
  useFileStore.setState({
    projectId: 'p1',
    role: 'admin',
    meta: { id: 'p1', name: 'Alpha' },
  } as never);
  useMemberStore.setState({
    projectId: null,
    members: [],
    invitations: [],
    error: null,
    loading: false,
  } as never);
});

/** Load through the store, as the panel's own effect does. */
const loaded = async (members: ReturnType<typeof member>[]) => {
  listMembers.mockResolvedValue(members);
  await useMemberStore.getState().load('p1');
};

describe('another member’s row', () => {
  it('keeps a second line, and it is when they joined', async () => {
    await loaded([member()]);
    render(<MembersPanel />);

    expect(await screen.findByText('Bo')).toBeTruthy();
    expect(screen.getByText(/^Joined /)).toBeTruthy();
    expect(screen.getByText(/Joined 3d ago/)).toBeTruthy();
  });

  it('shows no address for them, because there is none to show', async () => {
    await loaded([member()]);
    render(<MembersPanel />);
    await screen.findByText('Bo');

    const shown = document.body.textContent ?? '';
    expect(shown).not.toContain('@example.org');
    expect(shown).not.toContain('bo@');
  });

  it('still offers the controls an administrator had', async () => {
    await loaded([member()]);
    render(<MembersPanel />);
    await screen.findByText('Bo');

    expect(screen.getByLabelText('Role for Bo')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove Bo' })).toBeTruthy();
  });

  it('names an unnamed member rather than showing an empty line', async () => {
    await loaded([member({ displayName: 'Unknown' })]);
    render(<MembersPanel />);

    expect(await screen.findByText('Unknown')).toBeTruthy();
  });
});

describe('the signed-in account', () => {
  it('still shows its own address, which comes from the session', async () => {
    // Not from `profiles`, so this never depended on the missing column.
    await loaded([]);
    render(<MembersPanel />);

    expect(await screen.findByText('amina@example.com')).toBeTruthy();
    expect(screen.getByText('(you)')).toBeTruthy();
  });
});

describe('a pending invitation', () => {
  it('still shows the address it was sent to', async () => {
    // From `project_invitations`, which has its own `email` column and is
    // untouched by any of this.
    listMembers.mockResolvedValue([]);
    listInvitations.mockResolvedValue([
      {
        id: 'i1',
        projectId: 'p1',
        email: 'newcomer@example.com',
        role: 'editor',
        invitedBy: 'u1',
        createdAt: Date.now(),
        expiresAt: Date.now() + DAY,
        acceptedAt: null,
        revokedAt: null,
      },
    ]);
    await useMemberStore.getState().load('p1');
    render(<MembersPanel />);

    expect(await screen.findByText('newcomer@example.com')).toBeTruthy();
  });
});
