import { create } from 'zustand';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { database, realtime } from '@/lib/cloud';
import {
  addComment,
  deleteComment,
  editComment,
  listComments,
  setResolved,
  toThreads,
  type Comment,
  type CommentThread,
} from '@/lib/collab/comments';
import {
  classifyCommentsError,
  unconfiguredFault,
  type CommentsFault,
} from '@/lib/collab/commentsFault';

/**
 * A project's conversation, kept current by the database rather than by a timer.
 *
 * The list is read once when a project opens and then maintained from Postgres
 * change events. There is no interval: polling a comments table every few
 * seconds is a query per tab per tick forever, and it is still slower than a
 * push. RLS applies to the stream exactly as it applies to the read, so a
 * subscriber is only sent rows they could have selected.
 *
 * **A dropped subscription is reported, not hidden.** If the channel fails, the
 * list on screen is a snapshot with no way to know what it is missing, and
 * `live` says so — a stale thread that looks current is how somebody replies to
 * a question that was answered ten minutes ago.
 */

interface CommentState {
  projectId: string | null;
  comments: Comment[];
  loading: boolean;
  /** Why comments are not showing, classified. Null when they are fine. */
  fault: CommentsFault | null;
  /** True only while change events are actually arriving. */
  live: boolean;

  load: (projectId: string) => Promise<void>;
  /**
   * Forget a settled verdict and read again.
   *
   * The recovery path for the case this was written for: once the comments
   * table exists, somebody with the panel already open needs a way to get
   * comments without reloading the application. It is a button, not a timer —
   * see `load` for why.
   */
  recheck: () => Promise<void>;
  leave: () => void;
  post: (input: {
    authorId: string;
    body: string;
    path?: string;
    line?: number | null;
    parentId?: string | null;
    mentions?: string[];
  }) => Promise<void>;
  edit: (id: string, body: string) => Promise<void>;
  resolve: (id: string, resolverId: string, resolved: boolean) => Promise<void>;
  remove: (id: string) => Promise<void>;
  threads: () => CommentThread[];
  /** Threads anchored to one file. */
  threadsFor: (path: string) => CommentThread[];
  /** Threads where this person was named. */
  mentioning: (userId: string) => CommentThread[];
}

let channel: RealtimeChannel | null = null;

function stopChannel() {
  if (!channel) return;
  void channel.unsubscribe();
  channel = null;
}

/**
 * Projects whose comments have already been found to be unavailable.
 *
 * The panel reads on mount, and it mounts whenever somebody opens the sidebar
 * or switches tab. Against a backend with no comments table that is a failing
 * request every time, each one logging and each one producing the same
 * verdict — noise in the console and in the network panel that tells nobody
 * anything new. A settled verdict is remembered instead, and only a verdict
 * that could not change: a permission error or a dropped connection is not
 * cached, because those plausibly differ on the next try.
 *
 * Deliberately not a retry timer. Polling a table that does not exist until
 * somebody applies a migration is a request every few seconds forever, and
 * the migration lands on a human's schedule, not a poll interval.
 */
const settled = new Map<string, CommentsFault>();

/**
 * Forget every remembered verdict.
 *
 * For tests. The map is module state that deliberately outlives the store's
 * own `leave()` — that is what stops the request storm across remounts — which
 * also means one test's verdict would otherwise decide the next test's first
 * read, and a suite whose result depends on its order is not evidence of
 * anything. There is no production caller: the two faults that are remembered
 * depend on the deployment, not on who is signed in.
 */
export function forgetSettledComments() {
  settled.clear();
}

export const useCommentStore = create<CommentState>()((set, get) => ({
  projectId: null,
  comments: [],
  loading: false,
  fault: null,
  live: false,

  async load(projectId) {
    stopChannel();

    const known = settled.get(projectId);
    if (known) {
      set({ projectId, loading: false, fault: known, comments: [], live: false });
      return;
    }

    set({ projectId, loading: true, fault: null, comments: [], live: false });

    if (!database()) {
      const fault = unconfiguredFault();
      settled.set(projectId, fault);
      set({ loading: false, fault });
      return;
    }

    try {
      const comments = await listComments(projectId);
      // A second project may have been opened while this read was in flight.
      if (get().projectId !== projectId) return;
      set({ comments, loading: false, fault: null });
    } catch (error) {
      const fault = classifyCommentsError(error);
      // Remembered only when asking again could not give a different answer.
      if (!fault.retryable) settled.set(projectId, fault);
      if (get().projectId !== projectId) return;
      set({ loading: false, fault });
      return;
    }

    /*
     * Maintained by change events from here on.
     *
     * An insert or update arrives without the profile join, so the author's
     * name is not in it — the row is merged over what is already known, and a
     * name that was never known shows as "Someone" rather than as a guess.
     */
    const live = realtime();
    if (!live) return;
    channel = live
      .channel(`comments:${projectId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'project_comments', filter: `project_id=eq.${projectId}` },
        (payload) => {
          if (get().projectId !== projectId) return;
          const row = (payload.new ?? payload.old) as { id?: string } | null;
          if (!row?.id) return;

          if (payload.eventType === 'DELETE') {
            set((state) => ({
              comments: state.comments.filter(
                (comment) => comment.id !== row.id && comment.parentId !== row.id,
              ),
            }));
            return;
          }

          // Re-read rather than reconstruct: the event carries raw columns and
          // no author name, and inventing one is exactly what this must not do.
          void listComments(projectId)
            .then((comments) => {
              if (get().projectId === projectId) set({ comments });
            })
            .catch((error: unknown) => {
              // Previously discarded. A read that starts failing mid-session
              // — the table dropped, the grant revoked — left the panel
              // showing a list that had quietly stopped being current, which
              // is the one outcome worse than an error.
              const fault = classifyCommentsError(error);
              if (fault.retryable) return;
              settled.set(projectId, fault);
              stopChannel();
              if (get().projectId === projectId) set({ fault, comments: [], live: false });
            });
        },
      )
      .subscribe((status) => {
        if (get().projectId !== projectId) return;
        if (status === 'SUBSCRIBED') set({ live: true });
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          set({ live: false });
        }
      });
  },

  async recheck() {
    const projectId = get().projectId;
    if (!projectId) return;
    settled.delete(projectId);
    await get().load(projectId);
  },

  leave() {
    stopChannel();
    set({ projectId: null, comments: [], loading: false, fault: null, live: false });
  },

  async post(input) {
    const projectId = get().projectId;
    if (!projectId) throw new Error('No project is open.');
    const comment = await addComment({ ...input, projectId });
    // Shown at once rather than waiting for the round trip: the change event
    // will arrive and replace it with the same row.
    set((state) =>
      state.comments.some((existing) => existing.id === comment.id)
        ? state
        : { comments: [...state.comments, comment] },
    );
  },

  async edit(id, body) {
    await editComment(id, body);
    set((state) => ({
      comments: state.comments.map((comment) =>
        comment.id === id ? { ...comment, body: body.trim() } : comment,
      ),
    }));
  },

  async resolve(id, resolverId, resolved) {
    await setResolved(id, resolverId, resolved);
    set((state) => ({
      comments: state.comments.map((comment) =>
        comment.id === id ? { ...comment, resolvedAt: resolved ? Date.now() : null } : comment,
      ),
    }));
  },

  async remove(id) {
    await deleteComment(id);
    set((state) => ({
      // A thread's replies go with it, as the foreign key does in the database.
      comments: state.comments.filter(
        (comment) => comment.id !== id && comment.parentId !== id,
      ),
    }));
  },

  threads: () => toThreads(get().comments),

  threadsFor: (path) => toThreads(get().comments).filter((thread) => thread.root.path === path),

  mentioning: (userId) =>
    toThreads(get().comments).filter(
      (thread) =>
        thread.root.mentions.includes(userId) ||
        thread.replies.some((reply) => reply.mentions.includes(userId)),
    ),
}));
