import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The three behaviours that used to read a member's address.
 *
 * Deleting the field from `ProjectMember` was deliberate: an empty string
 * would have left all three running and all three wrong — a guard that
 * matched nobody, and two activity messages that said " → admin" with a blank
 * where a person's name belongs. The compiler found every one of them; these
 * tests pin what each does instead.
 */

const createInvitation = vi.hoisted(() => vi.fn());
const setMemberRole = vi.hoisted(() => vi.fn());
const removeMember = vi.hoisted(() => vi.fn());
const record = vi.hoisted(() => vi.fn());

vi.mock('@/lib/repo', () => ({
  repositoryFor: () => ({ createInvitation, setMemberRole, removeMember }),
}));

vi.mock('@/stores/activityStore', () => ({
  recordActivity: (action: string, subject?: string) => record(action, subject),
}));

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
  addedAt: Date.now() - DAY,
  ...over,
});

beforeEach(() => {
  createInvitation.mockReset();
  setMemberRole.mockReset();
  removeMember.mockReset();
  record.mockReset();
  createInvitation.mockImplementation(async (input: Record<string, unknown>) => ({
    id: 'i1',
    projectId: 'p1',
    email: input.email,
    role: input.role,
    invitedBy: 'u1',
    createdAt: Date.now(),
    expiresAt: Date.now() + DAY,
    acceptedAt: null,
    revokedAt: null,
  }));
  useAuthStore.setState({
    user: { id: 'u1', email: 'amina@example.com', displayName: 'Amina' },
    localMode: false,
  } as never);
  useFileStore.setState({ projectId: 'p1', role: 'admin' } as never);
  useMemberStore.setState({
    projectId: 'p1',
    members: [member()],
    invitations: [],
    error: null,
    loading: false,
  } as never);
});

describe('inviting somebody', () => {
  it('still refuses your own address, which the session does know', async () => {
    await expect(useMemberStore.getState().invite('Amina@Example.com ', 'editor')).rejects.toThrow(
      /already a member/i,
    );
    expect(createInvitation).not.toHaveBeenCalled();
  });

  it('still refuses a second invitation to somebody already waiting', async () => {
    useMemberStore.setState({
      invitations: [
        {
          id: 'i0',
          projectId: 'p1',
          email: 'newcomer@example.com',
          role: 'editor',
          invitedBy: 'u1',
          createdAt: Date.now(),
          expiresAt: Date.now() + DAY,
          acceptedAt: null,
          revokedAt: null,
        },
      ],
    } as never);

    await expect(
      useMemberStore.getState().invite('newcomer@example.com', 'editor'),
    ).rejects.toThrow(/invitation waiting/i);
  });

  it('lets an invitation to an existing member through, for the database to settle', async () => {
    // The check that used to catch this needed the members' addresses, which
    // are not readable here. The database upserts the membership row rather
    // than duplicating it, so what is lost is an early message, not a
    // guarantee. Keeping the old check against an always-empty field would
    // have matched nothing while looking like it still worked.
    await expect(
      useMemberStore.getState().invite('bo@example.com', 'editor'),
    ).resolves.toContain('/invite');
    expect(createInvitation).toHaveBeenCalled();
  });
});

describe('what the activity log records', () => {
  it('names a person by name when their role changes', async () => {
    setMemberRole.mockResolvedValue(undefined);
    await useMemberStore.getState().setRole('u2', 'admin');

    expect(record).toHaveBeenCalledWith('member.role', 'Bo → admin');
  });

  it('names a person by name when they are removed', async () => {
    removeMember.mockResolvedValue(undefined);
    await useMemberStore.getState().remove('u2');

    expect(record).toHaveBeenCalledWith('member.removed', 'Bo');
  });

  it('falls back to the id for somebody not in the list', async () => {
    removeMember.mockResolvedValue(undefined);
    await useMemberStore.getState().remove('u9');

    expect(record).toHaveBeenCalledWith('member.removed', 'u9');
  });

  it('never writes an empty subject, which an empty address would have', async () => {
    setMemberRole.mockResolvedValue(undefined);
    removeMember.mockResolvedValue(undefined);
    await useMemberStore.getState().setRole('u2', 'admin');
    await useMemberStore.getState().remove('u2');

    for (const [, subject] of record.mock.calls) {
      expect(String(subject).trim()).not.toBe('');
      expect(String(subject)).not.toMatch(/^\s*→/);
    }
  });
});
