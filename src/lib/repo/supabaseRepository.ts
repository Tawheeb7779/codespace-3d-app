import { requireSupabase, supabaseHost } from '@/lib/supabase';
import {
  classifyDatabaseError,
  describeDatabaseError,
  describeRowPolicyRefusal,
  type DatabaseError,
} from '@/lib/repo/errors';
import type { PendingInvitation } from '@/lib/invitations';
import type {
  ActivityAction,
  ActivityEvent,
  MemberRole,
  ProjectMember,
  ProjectMeta,
  ProjectStatus,
  ProjectVisibility,
  TemplateId,
  Workspace,
} from '@/types';
import type { Repo } from '@/lib/vcs';
import type { ProjectRepository } from '@/lib/repo/types';
import { probeIdentity } from '@/lib/repo/identityProbe';
import { describeSession, summariseSession } from '@/lib/sessionDiagnostics';

/**
 * Supabase-backed persistence.
 *
 * Every query relies on row level security to scope results — the client never
 * filters by user id for authorization purposes, because a client side filter
 * is not a security control. `owner_id` appears in `listProjects` only as an
 * index hint for the owner's own dashboard view; shared projects arrive through
 * the membership policies.
 */

interface ProjectRow {
  id: string;
  owner_id: string;
  name: string;
  description: string | null;
  template: string;
  language: string | null;
  visibility: string;
  status: string;
  starred: boolean;
  dirs: string[] | null;
  created_at: string;
  updated_at: string;
}

const rowToMeta = (row: ProjectRow): ProjectMeta => ({
  id: row.id,
  ownerId: row.owner_id,
  name: row.name,
  description: row.description ?? '',
  template: row.template as TemplateId,
  language: row.language ?? 'Plain Text',
  visibility: row.visibility as ProjectVisibility,
  status: row.status as ProjectStatus,
  starred: row.starred,
  createdAt: new Date(row.created_at).getTime(),
  updatedAt: new Date(row.updated_at).getTime(),
});

/**
 * An embedded profile arrives as an object for a to-one relation, but the
 * generated types describe it as an array. Accept both rather than asserting
 * one and being wrong on the other.
 */
type Embedded<T> = T | T[] | null;

function one<T>(value: Embedded<T>): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

interface MemberRow {
  id: string;
  project_id: string;
  user_id: string;
  role: string;
  created_at: string;
  profiles: Embedded<{ display_name: string | null }>;
}

const rowToMember = (row: MemberRow): ProjectMember => {
  const profile = one(row.profiles);
  return {
    id: row.id,
    projectId: row.project_id,
    userId: row.user_id,
    displayName: profile?.display_name ?? 'Unknown',
    role: row.role as MemberRole,
    addedAt: new Date(row.created_at).getTime(),
  };
};

interface InvitationRow {
  id: string;
  project_id: string;
  email: string;
  role: string;
  invited_by: string;
  created_at: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
}

const rowToInvitation = (row: InvitationRow): PendingInvitation => ({
  id: row.id,
  projectId: row.project_id,
  email: row.email,
  role: row.role as MemberRole,
  invitedBy: row.invited_by,
  createdAt: new Date(row.created_at).getTime(),
  expiresAt: new Date(row.expires_at).getTime(),
  acceptedAt: row.accepted_at ? new Date(row.accepted_at).getTime() : null,
  revokedAt: row.revoked_at ? new Date(row.revoked_at).getTime() : null,
});

interface ActivityRow {
  id: string;
  project_id: string;
  actor_id: string | null;
  action: string;
  detail: { subject?: string } | null;
  created_at: string;
  profiles: Embedded<{ display_name: string | null }>;
}

const rowToActivity = (row: ActivityRow): ActivityEvent => ({
  id: row.id,
  projectId: row.project_id,
  actorId: row.actor_id ?? '',
  actorName: one(row.profiles)?.display_name ?? 'Someone',
  action: row.action as ActivityAction,
  subject: row.detail?.subject ?? '',
  createdAt: new Date(row.created_at).getTime(),
});

interface WorkspaceRow {
  id: string;
  owner_id: string;
  name: string;
  description: string | null;
  project_ids: string[] | null;
  pinned: boolean;
  created_at: string;
  updated_at: string;
  opened_at: string;
}

const rowToWorkspace = (row: WorkspaceRow): Workspace => ({
  id: row.id,
  ownerId: row.owner_id,
  name: row.name,
  description: row.description ?? '',
  projectIds: row.project_ids ?? [],
  pinned: row.pinned,
  createdAt: new Date(row.created_at).getTime(),
  updatedAt: new Date(row.updated_at).getTime(),
  openedAt: new Date(row.opened_at).getTime(),
});

/**
 * Raise a failure the user can act on, and put the database's words where
 * they are useful.
 *
 * They used to be appended to the thrown message, "for whoever is reading
 * logs" — but five panels render that message, so what the logs got the reader
 * got too: `permission denied for table project_members (42501)`, or a schema
 * cache sentence naming a table they have never heard of. That is no use to
 * them and it describes the schema to anybody who can make a request fail.
 *
 * So the raw text goes to the console, which is where a person reading logs
 * actually looks, and the thrown message is the explanation alone. Nothing is
 * discarded: a failure this cannot place still logs its sentence and still
 * says in the message that the details are in the console, rather than
 * pretending the request succeeded or going quiet.
 */
function fail(context: string, error: DatabaseError | null): never {
  const explanation = describeDatabaseError(error);
  const detail = `${error?.message ?? 'unknown error'}${error?.code ? ` (${error.code})` : ''}`;
  console.error(`[database] ${context}: ${detail}`);
  throw new Error(
    explanation
      ? `${context}: ${explanation}`
      : `${context}. The details are in the browser console.`,
  );
}

/**
 * Assert that a write actually changed something.
 *
 * PostgREST reports no error when row level security simply makes the target
 * row invisible: the statement matches nothing and returns 200. Without this,
 * every authorization denial reached the UI as a success — the rename appeared
 * to work, the member appeared to be removed, and nothing had happened. Writes
 * that legitimately may match nothing do not call this.
 */
function assertChanged(rows: unknown[] | null, context: string): void {
  if (rows && rows.length) return;
  throw new Error(`${context}. It may have been deleted, or you may not have permission.`);
}

/** How many paths to name before the message stops being readable. */
const NAMED_PATHS = 5;

/**
 * Assert that every file the save sent actually came back.
 *
 * The same silence as {@link assertChanged}, but per row: a policy can accept
 * some paths and refuse others, and reporting "saved" for a partial write is
 * how a single file goes missing while the rest of the project looks fine.
 * Naming the paths is the point — it tells the operator which rows the policy
 * refused instead of leaving them to guess.
 */
function assertWrote(written: string[], expected: string[]): void {
  const landed = new Set(written);
  const missing = expected.filter((path) => !landed.has(path));
  if (!missing.length) return;
  const named = missing.slice(0, NAMED_PATHS).join(', ');
  const rest = missing.length > NAMED_PATHS ? ` and ${missing.length - NAMED_PATHS} more` : '';
  throw new Error(
    `${missing.length} of ${expected.length} files were not saved: ${named}${rest}. ` +
      'The database accepted the request but stored nothing, which is what a row ' +
      'level security policy does when it refuses a write. Your changes are still ' +
      'open in the editor.',
  );
}

/**
 * Assert that a project's files actually came back.
 *
 * The read half of {@link assertWrote}, and it is the same silence for the same
 * reason. Row level security does not error when it refuses a read: it filters
 * the rows and PostgREST answers 200 with `[]`. So a project whose
 * `project_files` policy does not admit the caller loaded as a project with no
 * files, the workspace opened on nothing, and the user's work was gone with
 * nothing on screen having said anything went wrong — which is the complaint
 * this guard exists for, arriving from the opposite direction to the save bug.
 *
 * Every project this application creates is created with files: a template
 * always ships at least one, and `createProject` writes them under
 * `assertWrote`. So zero rows is not a description of a project, it is a
 * description of a read.
 *
 * The honest limit: a user who deleted every file in a project would reach this
 * too, and would be told to check a policy that is fine. That is the trade
 * taken deliberately — such a project cannot be created and has no reason to
 * exist, the message says what to look at either way, and being stopped is
 * recoverable where being shown an empty editor over real work is not.
 */
function assertLoaded(paths: string[], project: { id: string; name: string }): void {
  if (paths.length) return;
  throw new Error(
    `${project.name} came back with no files. The database returned the project but none of ` +
      'its rows, which is what a row level security policy does when it refuses a read — ' +
      `check the \`project_files\` SELECT policy for project ${project.id} on ` +
      `${supabaseHost()}. Nothing has been changed or lost by this; the rows were simply ` +
      'not returned.',
  );
}

export const supabaseRepository: ProjectRepository = {
  kind: 'supabase',

  async listProjects() {
    const client = requireSupabase();
    const { data, error } = await client
      .from('projects')
      .select('*')
      .order('updated_at', { ascending: false });
    if (error) fail('Could not load projects', error);
    return (data as ProjectRow[]).map(rowToMeta);
  },

  async getProject(id) {
    const client = requireSupabase();
    const { data, error } = await client.from('projects').select('*').eq('id', id).maybeSingle();
    if (error) fail('Could not load project', error);
    if (!data) return null;
    const { data: fileRows, error: fileError } = await client
      .from('project_files')
      .select('path, content')
      .eq('project_id', id);
    if (fileError) fail('Could not load project files', fileError);
    const files: Record<string, string> = {};
    for (const row of (fileRows ?? []) as Array<{ path: string; content: string }>) {
      files[row.path] = row.content;
    }
    const row = data as ProjectRow;
    assertLoaded(Object.keys(files), { id: row.id, name: row.name });
    return { ...rowToMeta(row), files, dirs: row.dirs ?? [] };
  },

  /**
   * Create a project owned by whoever is signed in.
   *
   * `owner_id` comes from the live session rather than from application state,
   * because the row policy compares it against `auth.uid()` — the session *is*
   * the authority on what will pass. Reading it from a store that a stale sign
   * in, a restored tab or a second account could have left behind is how a
   * client ends up asking the database to create a row for somebody else.
   */
  async createProject(project) {
    const client = requireSupabase();
    const { data: session } = await client.auth.getSession();
    const ownerId = session.session?.user?.id;
    if (!ownerId) {
      throw new Error('Your session has expired. Sign in again to create a project.');
    }

    const { data, error } = await client
      .from('projects')
      .insert({
        id: project.id,
        owner_id: ownerId,
        name: project.name,
        description: project.description,
        template: project.template,
        language: project.language,
        visibility: project.visibility,
        status: project.status,
        starred: project.starred,
        dirs: project.dirs,
      })
      .select()
      .single();
    if (error) {
      if (classifyDatabaseError(error) === 'not-authorized') {
        // The row carried this session's own id, so ask the database who it
        // thinks the caller is. That is the one question whose answer decides
        // whether this is a session problem or a projects-table problem.
        const finding = await probeIdentity(client, ownerId);
        // The claims are the independent measurement. `owner_id` was taken from
        // the session, so reporting it back as a match proves only that the
        // client is self-consistent; PostgREST reads the role and subject from
        // the token itself, and those are what the policy is evaluated against.
        const claims = summariseSession(
          describeSession(session.session, supabaseHost()),
        );
        throw new Error(
          `Could not create project. ${describeRowPolicyRefusal({
            sessionUserId: ownerId,
            rowOwnerId: ownerId,
            host: supabaseHost(),
          })} ${claims} ${finding.detail} — ${error.message} (${error.code})`,
        );
      }
      fail('Could not create project', error);
    }

    const rows = Object.entries(project.files).map(([path, content]) => ({
      project_id: project.id,
      path,
      content,
    }));
    if (rows.length) {
      const { error: fileError } = await client.from('project_files').insert(rows);
      if (fileError) fail('Could not write project files', fileError);
    }
    return { ...rowToMeta(data as ProjectRow), files: project.files, dirs: project.dirs };
  },

  async updateProject(id, patch) {
    const client = requireSupabase();
    const row: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.name !== undefined) row.name = patch.name;
    if (patch.description !== undefined) row.description = patch.description;
    if (patch.starred !== undefined) row.starred = patch.starred;
    if (patch.status !== undefined) row.status = patch.status;
    if (patch.visibility !== undefined) row.visibility = patch.visibility;
    if (patch.language !== undefined) row.language = patch.language;
    const { data, error } = await client.from('projects').update(row).eq('id', id).select('id');
    if (error) fail('Could not update project', error);
    assertChanged(data, 'That project was not updated');
  },

  /**
   * One row per file, so a save writes only what changed.
   *
   * Upserting the whole tree on every autosave was the original shape, and on
   * a real project it meant hundreds of row writes per typing pause — cost and
   * write amplification for no gain. Deletions are still reconciled against
   * what the server actually holds rather than against the editor's belief,
   * which keeps a failed earlier save from stranding a row forever.
   */
  async saveFiles(id, files, dirs, changed) {
    const client = requireSupabase();
    const { data: existing, error: readError } = await client
      .from('project_files')
      .select('path')
      .eq('project_id', id);
    if (readError) fail('Could not read existing files', readError);

    const known = new Set((existing ?? []).map((r) => (r as { path: string }).path));
    const nextPaths = new Set(Object.keys(files));
    const removed = [...known].filter((p) => !nextPaths.has(p));

    if (removed.length) {
      const { error } = await client
        .from('project_files')
        .delete()
        .eq('project_id', id)
        .in('path', removed);
      if (error) fail('Could not delete removed files', error);
    }

    const write = Object.entries(files).filter(
      // A path the editor never touched but the server has never seen has to be
      // written too, or a file created while an earlier save was in flight
      // would be dropped.
      ([path]) => !changed || changed.has(path) || !known.has(path),
    );
    const rows = write.map(([path, content]) => ({
      project_id: id,
      path,
      content,
      updated_at: new Date().toISOString(),
    }));
    if (rows.length) {
      // Ask for the paths back and check them. This is the same guard the rest
      // of this file applies with `assertChanged`, and the file rows — the ones
      // actually carrying the user's work — were the only write without it: a
      // policy that silently matched nothing returned 200 with no rows, the
      // editor called it a save, and the work was gone on the next reload.
      //
      // Asking for a representation is safe here in a way it was not for
      // `projects`: `project_files_select` is `can_read_project(project_id)`,
      // which is answerable from a project row that already exists, rather than
      // from the row the same statement is inserting.
      const { data: written, error } = await client
        .from('project_files')
        .upsert(rows, { onConflict: 'project_id,path' })
        .select('path');
      if (error) fail('Could not save files', error);
      assertWrote(
        (written ?? []).map((row) => (row as { path: string }).path),
        rows.map((row) => row.path),
      );
    }

    const { data: metaRows, error: metaError } = await client
      .from('projects')
      .update({ dirs, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('id');
    if (metaError) fail('Could not update project metadata', metaError);
    assertChanged(metaRows, 'The folder list was not saved');
  },

  async deleteProject(id) {
    const client = requireSupabase();
    // project_files and project_vcs cascade from the projects row.
    const { data, error } = await client.from('projects').delete().eq('id', id).select('id');
    if (error) fail('Could not delete project', error);
    assertChanged(data, 'That project was not deleted');
  },

  async loadVcs(id) {
    const client = requireSupabase();
    const { data, error } = await client
      .from('project_vcs')
      .select('snapshot')
      .eq('project_id', id)
      .maybeSingle();
    if (error) fail('Could not load version history', error);
    return (data?.snapshot as Repo | undefined) ?? null;
  },

  async saveVcs(id, repo) {
    const client = requireSupabase();
    const { error } = await client
      .from('project_vcs')
      .upsert({ project_id: id, snapshot: repo, updated_at: new Date().toISOString() });
    if (error) fail('Could not save version history', error);
  },

  /**
   * The remote lives in its own table so row level security can treat it
   * separately: reading it needs membership, connecting it needs admin, and
   * recording a push needs write access. The commit-to-SHA map and the synced
   * tree ride along in `project_vcs`, since they are local bookkeeping rather
   * than shared configuration.
   */
  async loadRemote(id) {
    const client = requireSupabase();
    const { data, error } = await client
      .from('project_remotes')
      .select('owner, repo, repo_id, default_branch, branch, last_fetched_sha, last_synced_sha, last_fetched_at, tracking')
      .eq('project_id', id)
      .maybeSingle();
    if (error) fail('Could not load the connected repository', error);
    if (!data) return null;
    const tracking = (data.tracking ?? {}) as {
      syncedTree?: Record<string, string> | null;
      pushedUpTo?: string | null;
      merging?: { sha: string; tree: Record<string, string> } | null;
      commitShas?: Record<string, string>;
    };
    return {
      provider: 'github',
      owner: data.owner as string,
      repo: data.repo as string,
      repoId: Number(data.repo_id),
      defaultBranch: data.default_branch as string,
      branch: data.branch as string,
      lastFetchedSha: (data.last_fetched_sha as string | null) ?? null,
      lastSyncedSha: (data.last_synced_sha as string | null) ?? null,
      lastFetchedAt: data.last_fetched_at ? Date.parse(data.last_fetched_at as string) : null,
      syncedTree: tracking.syncedTree ?? null,
      pushedUpTo: tracking.pushedUpTo ?? null,
      merging: tracking.merging ?? null,
      commitShas: tracking.commitShas ?? {},
    };
  },

  async saveRemote(id, remote) {
    const client = requireSupabase();
    const { error } = await client.from('project_remotes').upsert({
      project_id: id,
      provider: remote.provider,
      owner: remote.owner,
      repo: remote.repo,
      repo_id: remote.repoId,
      default_branch: remote.defaultBranch,
      branch: remote.branch,
      last_fetched_sha: remote.lastFetchedSha,
      last_synced_sha: remote.lastSyncedSha,
      last_fetched_at: remote.lastFetchedAt ? new Date(remote.lastFetchedAt).toISOString() : null,
      tracking: {
        syncedTree: remote.syncedTree,
        pushedUpTo: remote.pushedUpTo,
        merging: remote.merging,
        commitShas: remote.commitShas,
      },
      updated_at: new Date().toISOString(),
    });
    if (error) fail('Could not save the connected repository', error);
  },

  async clearRemote(id) {
    const client = requireSupabase();
    const { error } = await client.from('project_remotes').delete().eq('project_id', id);
    if (error) fail('Could not disconnect the repository', error);
  },

  // -- Membership -----------------------------------------------------------
  //
  // No query here filters by user for authorization: the membership policies
  // decide what comes back. A write that the caller is not entitled to make is
  // rejected by Postgres, not by this file.

  async listMembers(projectId) {
    const client = requireSupabase();
    const { data, error } = await client
      .from('project_members')
      /*
       * Not `profiles (email, display_name)`.
       *
       * The hosted database has no `profiles.email`: `0001_init.sql` declares
       * it, but `create table if not exists` cannot add a column to a table
       * that already exists, so a `profiles` created before the column was
       * written never received it. Asking for it made this read fail with
       * `42703 column profiles_1.email does not exist` — the members panel
       * broken on the deployment that matters, while every local database and
       * fixture had the column and the suite stayed green.
       */
      .select('id, project_id, user_id, role, created_at, profiles (display_name)')
      .eq('project_id', projectId)
      .order('created_at', { ascending: true });
    if (error) fail('Could not load members', error);
    return (data as unknown as MemberRow[]).map(rowToMember);
  },

  async roleFor(projectId, userId) {
    const client = requireSupabase();
    const { data, error } = await client
      .from('project_members')
      .select('role')
      .eq('project_id', projectId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) fail('Could not read your role on this project', error);
    return (data?.role as MemberRole | undefined) ?? null;
  },

  async addMember(member) {
    const client = requireSupabase();
    const { error } = await client.from('project_members').insert({
      project_id: member.projectId,
      user_id: member.userId,
      role: member.role,
    });
    if (error) fail('Could not add that member', error);
    return member;
  },

  async setMemberRole(projectId, userId, role) {
    const client = requireSupabase();
    const { data, error } = await client
      .from('project_members')
      .update({ role })
      .eq('project_id', projectId)
      .eq('user_id', userId)
      .select('id');
    if (error) fail('Could not change that role', error);
    assertChanged(data, 'That role was not changed');
  },

  async removeMember(projectId, userId) {
    const client = requireSupabase();
    const { data, error } = await client
      .from('project_members')
      .delete()
      .eq('project_id', projectId)
      .eq('user_id', userId)
      .select('id');
    if (error) fail('Could not remove that member', error);
    assertChanged(data, 'That person was not removed');
  },

  // -- Invitations ----------------------------------------------------------

  async listInvitations(projectId) {
    const client = requireSupabase();
    const { data, error } = await client
      .from('project_invitations')
      .select('id, project_id, email, role, invited_by, created_at, expires_at, accepted_at, revoked_at')
      .eq('project_id', projectId)
      .order('created_at', { ascending: false });
    if (error) fail('Could not load invitations', error);
    return (data as InvitationRow[]).map(rowToInvitation);
  },

  async createInvitation({ projectId, tokenHash, email, role, invitedBy }) {
    const client = requireSupabase();
    const { data, error } = await client
      .from('project_invitations')
      .insert({
        project_id: projectId,
        // Only the hash. The raw token never leaves the browser.
        token_hash: tokenHash,
        email,
        role,
        invited_by: invitedBy,
      })
      .select('id, project_id, email, role, invited_by, created_at, expires_at, accepted_at, revoked_at')
      .single();
    if (error) fail('Could not create the invitation', error);
    return rowToInvitation(data as InvitationRow);
  },

  async revokeInvitation(id) {
    const client = requireSupabase();
    const { data, error } = await client
      .from('project_invitations')
      .update({ revoked_at: new Date().toISOString() })
      .eq('id', id)
      .select('id');
    if (error) fail('Could not revoke the invitation', error);
    assertChanged(data, 'That invitation was not revoked');
  },

  async acceptInvitation(rawToken) {
    const client = requireSupabase();
    // A SECURITY DEFINER function: the caller is not a member yet, so no
    // policy could let them read the invitation or create their membership.
    const { data, error } = await client.rpc('accept_project_invitation', {
      raw_token: rawToken,
    });
    if (error) fail('Could not accept the invitation', error);
    if (typeof data !== 'string') {
      throw new Error('That invitation is not valid, has expired, or has already been used.');
    }
    return data;
  },

  // -- Activity -------------------------------------------------------------

  async listActivity(projectId, limit) {
    const client = requireSupabase();
    const { data, error } = await client
      .from('project_activity')
      .select('id, project_id, actor_id, action, detail, created_at, profiles (display_name)')
      .eq('project_id', projectId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) fail('Could not load activity', error);
    return (data as unknown as ActivityRow[]).map(rowToActivity);
  },

  async recordActivity(event) {
    const client = requireSupabase();
    const { error } = await client.from('project_activity').insert({
      project_id: event.projectId,
      actor_id: event.actorId,
      action: event.action,
      // The subject is already redacted and bounded by `lib/activity`.
      detail: { subject: event.subject },
    });
    if (error) fail('Could not record activity', error);
  },

  // -- Workspaces -----------------------------------------------------------

  async listWorkspaces() {
    const client = requireSupabase();
    const { data, error } = await client
      .from('workspaces')
      .select('*')
      .order('opened_at', { ascending: false });
    if (error) fail('Could not load workspaces', error);
    return (data as unknown as WorkspaceRow[]).map(rowToWorkspace);
  },

  async saveWorkspace(workspace) {
    const client = requireSupabase();
    const { error } = await client.from('workspaces').upsert({
      id: workspace.id,
      owner_id: workspace.ownerId,
      name: workspace.name,
      description: workspace.description,
      project_ids: workspace.projectIds,
      pinned: workspace.pinned,
      opened_at: new Date(workspace.openedAt).toISOString(),
      updated_at: new Date().toISOString(),
    });
    if (error) fail('Could not save the workspace', error);
  },

  async deleteWorkspace(id) {
    const client = requireSupabase();
    const { error } = await client.from('workspaces').delete().eq('id', id);
    if (error) fail('Could not delete the workspace', error);
  },
};
