import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_PROVIDER,
  ProviderError,
  readApiKey,
  writeApiKey,
  type ChatMessage,
  type ProviderConfig,
  type ProviderErrorKind,
} from '@/lib/ai/provider';
import { runAgent, type AgentActivity, type UsageTally } from '@/lib/ai/agent';
import type { ToolContext } from '@/lib/ai/tools';
import { useFileStore } from '@/stores/fileStore';
import { useEditorStore } from '@/stores/editorStore';
import { useTerminalStore, ENVIRONMENT_LABEL } from '@/stores/terminalStore';
import { useCheckStore } from '@/stores/checkStore';
import { execute, type ShellSession } from '@/lib/shell';
import { createShellHost } from '@/lib/shellHost';
import { useGitStore } from '@/stores/gitStore';
import { useProjectStore } from '@/stores/projectStore';
import { usePreviewStore } from '@/stores/previewStore';
import { useUIStore } from '@/stores/uiStore';
import { buildPreview } from '@/lib/preview';
import { unifiedDiff } from '@/lib/diff';
import { headContent as vcsHeadContent } from '@/lib/vcs';
import { isSensitivePath, readableFiles } from '@/lib/vfs';
import { hostedAiAvailable, hostedResolverFor } from '@/lib/ai/hosted';
import { useAgentStore, projectContextHeader, readCache } from '@/stores/agentStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { recordActivity } from '@/stores/activityStore';
import {
  workspaceCheck,
  workspaceConnected,
  workspaceGit,
} from '@/lib/ai/workspaceBridge';
import { WIDE_CHANGE_THRESHOLD } from '@/lib/ai/approval';
import {
  buildContextSections,
  DEFAULT_CONTEXT,
  renderContextSections,
  type ContextChoices,
  type ContextSection,
  type ContextSource,
} from '@/lib/ai/contextControl';
import { workflowById, type WorkflowId } from '@/lib/ai/workflows';
import { workspaceSyncFor } from '@/lib/terminal/fileStoreSync';
import { errorMessage, uid } from '@/lib/utils';

export interface AssistantMessage {
  id: string;
  role: 'user' | 'assistant' | 'error';
  text: string;
  activities: AgentActivity[];
  timestamp: number;
}

interface AiState {
  provider: ProviderConfig;
  apiKeyPresent: boolean;
  /**
   * Session-scoped approval for irreversible tool calls: deleting a file, or
   * running a destructive shell command. Deliberately not persisted, so it
   * resets to off every time the app loads.
   */
  allowDestructive: boolean;
  messages: AssistantMessage[];
  transcript: ChatMessage[];
  running: boolean;
  error: string | null;
  /**
   * What kind of failure the last error was, when the provider said.
   *
   * A rate limit is not a bad key and neither is an outage; the panel can only
   * tell the user what to do next if it knows which one happened.
   */
  errorKind: ProviderErrorKind | null;
  retryAt: number | null;
  /**
   * Set while a transient provider failure is being waited out.
   *
   * Distinct from `error`: nothing has failed yet. The panel says so rather
   * than showing the same "Working…" it shows for real progress, because a
   * silent four-second pause is indistinguishable from a hang.
   */
  retrying: { attempt: number; delayMs: number; kind: ProviderErrorKind } | null;
  /** The prompt of the last turn, so a failed task can be retried as sent. */
  lastPrompt: string | null;
  /** Whether {@link lastPrompt} was launched as a read-only turn, so Retry is too. */
  lastReadOnly: boolean;
  /**
   * What the last completed turn cost, as the provider reported it.
   *
   * Null when no turn has finished, and a tally whose `reported` is short of
   * `steps` when the provider only volunteered usage for some of the calls —
   * which the panel shows as a floor rather than a total. Nothing here is
   * estimated from message lengths.
   */
  usage: UsageTally | null;
  /**
   * What the user chose to send. These narrow what leaves the browser; they
   * can never widen it, because protected paths are filtered before this is
   * consulted.
   */
  context: ContextChoices;
  /** Text selected in the editor, mirrored here for workflows to quote. */
  selection: string;

  setProvider: (patch: Partial<ProviderConfig>) => void;
  setApiKey: (key: string) => void;
  setAllowDestructive: (allowed: boolean) => void;
  send: (prompt: string, options?: { readOnly?: boolean }) => Promise<void>;
  /** Run a named workflow through the same agent loop as a typed request. */
  runWorkflow: (id: WorkflowId) => Promise<void>;
  setContextSource: (source: ContextSource, enabled: boolean) => void;
  setSelection: (selection: string) => void;
  retry: () => Promise<void>;
  cancel: () => void;
  reset: () => void;
}

let controller: AbortController | null = null;

/** Ceiling on the diff handed to a model, so one turn cannot carry a project. */
const MAX_DIFF_CHARS = 40_000;

/**
 * Build the tool context bound to the currently open project.
 *
 * `files` and `dirs` are getters, not copies, and that is the whole point. The
 * context was rebuilt per turn, which sounds live but is not: a turn runs up to
 * a dozen steps over many seconds, the store replaces its `files` object on
 * every write, and a captured reference stops following it. So an edit computed
 * against turn-start content was applied to turn-start content — and anything
 * the user typed in Monaco meanwhile was silently overwritten, with the tool
 * reporting success.
 *
 * Reading through to the store on each access means a tool always sees what is
 * actually on disk now. It also turns `edit_file`'s "the anchor must appear
 * exactly once" rule into a genuine conflict check: if the user changed that
 * region, the anchor no longer matches and the agent is told so instead of
 * clobbering them.
 */
function toolContext(): ToolContext {
  const agent = useAgentStore.getState();
  return {
    get files() {
      return useFileStore.getState().files;
    },
    get dirs() {
      return useFileStore.getState().dirs;
    },
    /*
     * A getter, like `files` and `dirs`, and for the same reason plus one more.
     *
     * A snapshot taken when the context is built is the permission as it was at
     * the start of the turn. `assertStillPermitted` re-reads this after an
     * approval dialog, which can sit on screen for minutes — and re-reading a
     * captured boolean would only ever tell it what it already knew.
     */
    get canWrite() {
      return useFileStore.getState().canWrite();
    },
    isStaleRead: (path, content) => readCache.isStale(path, content),
    hasCurrentRead: (path, content) => readCache.hasCurrentRead(path, content),
    canRead: (chars) => readCache.canRead(chars),
    onPlan: (plan) => useAgentStore.getState().setChangePlan(plan),
    allowDestructive: useAiStore.getState().allowDestructive,
    writeFile(path, content) {
      const store = useFileStore.getState();
      if (path in store.files) store.writeFile(path, content);
      else store.createFile(path, content);
      useEditorStore.getState().openTab(path);
    },
    deletePath(path) {
      useFileStore.getState().remove(path);
      useEditorStore.getState().removePath(path);
    },
    async runShell(command) {
      const terminal = useTerminalStore.getState();
      /*
       * The in-browser project shell, named rather than inherited.
       *
       * `activeId` is whichever tab a person last clicked, and that can be a
       * Linux workspace: appending this command's output there would put the
       * project's output on another machine's scrollback, and would render as
       * nothing at all, since a container session's screen comes from its PTY.
       */
      const id = terminal.ensureSession('project');
      const session: ShellSession = { cwd: '', history: [] };
      terminal.append(id, [{ kind: 'command', text: `agent$ ${command}` }]);
      useAgentStore.getState().noteCommand(command);
      const result = await execute(command, session, createShellHost());
      terminal.append(id, result.lines);
      return result.lines.map((line) => line.text).join('\n') || '(no output)';
    },
    // Scoped to the project shell for the same reason.
    terminalOutput: () => useTerminalStore.getState().recentOutput(120, 'project'),

    /*
     * The interface, so "open that file" opens it.
     *
     * These go through the same store actions the UI's own controls call —
     * `revealLocation` is what clicking a search result uses, `setSidebarPanel`
     * is what the activity bar uses — rather than a parallel path that could
     * drift from what a click does. On a phone those actions also bring the
     * matching pane forward, which is exactly what should happen when somebody
     * asks the assistant to open something.
     */
    ide: {
      openFile(path, line) {
        if (line) useEditorStore.getState().revealLocation(path, line);
        else useEditorStore.getState().openTab(path);
        useUIStore.getState().setMobilePane('editor');
      },
      openPanel(panel) {
        useUIStore.getState().setSidebarPanel(panel);
      },
      openPreview() {
        useUIStore.getState().togglePreview(true);
        useUIStore.getState().setMobilePane('preview');
        // Showing an idle preview panel is not showing the preview.
        if (usePreviewStore.getState().status === 'idle') void usePreviewStore.getState().run();
      },
      openProblems() {
        useUIStore.getState().setBottomTab('problems');
      },
    },

    requestApproval: (action, affects) =>
      useAgentStore.getState().requestApproval(action, affects, 'run_command'),

    /**
     * A real compile through the same bundler the preview uses, so a passing
     * verification means the project actually builds.
     */
    async runBuild() {
      const result = await buildPreview(useFileStore.getState().files);
      const ok = result.errors.length === 0;
      recordActivity('build.completed', ok ? 'succeeded' : `${result.errors.length} error(s)`);
      const report = ok
        ? `Build succeeded: ${result.entry} in ${result.durationMs}ms.`
        : [
            `Build failed with ${result.errors.length} error(s):`,
            ...result.errors
              .slice(0, 20)
              .map((error) => `  ${error.path}:${error.line}:${error.column} ${error.message}`),
          ].join('\n');
      useAgentStore.getState().noteVerification({
        name: 'build',
        ok,
        ran: true,
        detail: report.split('\n')[0],
      });
      // Keep the preview panel honest about the build the agent just ran.
      if (usePreviewStore.getState().status !== 'idle') void usePreviewStore.getState().run();
      return { ok, report };
    },

    /**
     * The project's real environment, when a container is connected.
     *
     * Every method reports absence rather than substituting the in-browser
     * equivalent: "no workspace is connected" is a true and useful answer, and
     * quietly running the bundler instead when the agent asked for `npm test`
     * would be the agent claiming a verification it did not perform.
     */
    workspace: {
      connected: () => workspaceConnected(),
      async listChecks() {
        const answer = await workspaceCheck({ op: 'list' }).catch((error: Error) => ({
          ok: false as const,
          message: error.message,
        }));
        return answer;
      },
      async runCheck(script: string) {
        /*
         * The container must be holding what the editor wrote.
         *
         * Between a write in the editor and the file existing in the container
         * there is a debounce, a push and an acknowledgement. A check started
         * inside that window runs against the *previous* files and passes —
         * and "I changed it and the tests pass" is then false with every step
         * having succeeded, which is the worst shape this failure can take.
         *
         * Anything short of a confirmed settle is reported as a check that did
         * not run. Not as a pass: nothing was verified about the code the user
         * is looking at.
         */
        const projectId = useFileStore.getState().projectId;
        const sync = projectId ? workspaceSyncFor(projectId) : null;
        if (sync) {
          const settlement = await sync.settle();
          if (!settlement.ok) {
            sync.clearTrouble();
            useAgentStore.getState().noteVerification({
              name: `npm run ${script}`,
              ok: false,
              ran: false,
              detail: settlement.detail,
            });
            return {
              ok: false as const,
              message: `The workspace and the editor are not in step, so \`npm run ${script}\` was not run: ${settlement.detail}`,
            };
          }
        }

        const answer = await workspaceCheck({ op: 'run', script }).catch((error: Error) => ({
          ok: false as const,
          message: error.message,
        }));
        // Recorded as a verification the agent actually ran, so the UI's
        // summary reflects what happened rather than what was attempted.
        if ('result' in answer && answer.result) {
          // The same record the panel writes: a check the agent ran is a check
          // that was run, and the dashboard should not care which asked.
          useCheckStore.getState().record({
            script: answer.result.script,
            ok: answer.result.ok,
            exitCode: answer.result.exitCode,
            summary: answer.result.output,
          });
          useAgentStore.getState().noteVerification({
            name: `npm run ${answer.result.script}`,
            ok: answer.result.ok,
            ran: true,
            detail: `exit ${answer.result.exitCode}`,
          });
        }
        return answer;
      },
      gitStatus: () =>
        workspaceGit({ op: 'status' }).catch((error: Error) => ({
          ok: false as const,
          message: error.message,
        })),
      gitDiff: (staged: boolean) =>
        workspaceGit({ op: 'diff', staged }).catch((error: Error) => ({
          ok: false as const,
          message: error.message,
        })),
    },

    diagnostics() {
      const problems = useEditorStore.getState().problems;
      if (!problems.length) return 'No problems reported.';
      const lines = problems
        .slice(0, 40)
        .map((p) => `${p.path}:${p.line}:${p.column} ${p.severity}: ${p.message}`);
      useAgentStore.getState().noteVerification({
        name: 'diagnostics',
        ok: !problems.some((p) => p.severity === 'error'),
        ran: true,
        detail: `${problems.length} problem(s) reported`,
      });
      return lines.join('\n');
    },

    /**
     * The project's uncommitted changes, as a real unified diff.
     *
     * Built from the repository's HEAD tree against the working files — the
     * same comparison the source control panel shows — and filtered through
     * the protected-path policy, so a review can never be handed a secret.
     */
    gitDiff() {
      const git = useGitStore.getState();
      if (!git.repo.initialized) return '';
      const files = readableFiles(useFileStore.getState().files);
      const changed = [...git.status.staged, ...git.status.unstaged];
      const seen = new Set<string>();
      const parts: string[] = [];
      for (const change of changed) {
        if (seen.has(change.path)) continue;
        seen.add(change.path);
        if (isSensitivePath(change.path)) continue;
        const before = vcsHeadContent(git.repo, change.path);
        const after = files[change.path] ?? '';
        const patch = unifiedDiff(change.path, before, after);
        if (patch) parts.push(patch);
        if (parts.join('\n').length > MAX_DIFF_CHARS) {
          parts.push('… (diff truncated)');
          break;
        }
      }
      return parts.join('\n\n');
    },

    onChange: (path, kind, before, after) => agent.noteChange(path, kind, before, after),
    onRead: (path, content, partial) => readCache.record(path, content, partial),

    changedSoFar: () => useAgentStore.getState().task?.changes.length ?? 0,
    wideChangeThreshold: useSettingsStore.getState().agent.confirmWideChanges
      ? WIDE_CHANGE_THRESHOLD
      : null,
  };
}

/**
 * The inputs the answer actually depends on, as references.
 *
 * Every one of these is replaced by its store when it changes and kept
 * identical when it does not, so comparing them is a handful of pointer checks
 * — which is the whole point: it lets the result below be reused without
 * anyone having to remember to invalidate it.
 */
type ContextInputKeys = readonly unknown[];

let cachedContextKeys: ContextInputKeys | null = null;
let cachedContextSections: ContextSection[] = [];

/** Drop the memoised context. For tests, and for closing a project. */
export function resetContextCache(): void {
  cachedContextKeys = null;
  cachedContextSections = [];
}

/**
 * What the current turn would send, given the user's context choices.
 *
 * Memoised on its inputs, because of where it is called from: the assistant
 * panel renders it on every render, and during a streamed answer the panel
 * re-renders on every token. Measured on a 2,000-file project, this ran 1.03
 * times per token at about 1ms a call — `readableFiles` copies the whole file
 * map, so each token also allocated a 2,000-key object for the collector to
 * take away again. On a 5,000-file project the call cost 2.5ms.
 *
 * The cache cannot go stale, which is why it is safe to have at all: the keys
 * are the store references the sections are derived from, so anything that
 * changes a section changes a key. Nothing here decides *when* to invalidate.
 *
 * The terminal buffer is read only on a miss. Rendering it is not free either,
 * and it is off by default — so it was being built on every render for a
 * section most turns do not send.
 */
export function currentContextSections(): ContextSection[] {
  const fileStore = useFileStore.getState();
  const editor = useEditorStore.getState();
  const git = useGitStore.getState();
  const ai = useAiStore.getState();
  const terminal = useTerminalStore.getState();

  const keys: ContextInputKeys = [
    ai.context,
    ai.selection,
    editor.activePath,
    editor.tabs,
    editor.problems,
    fileStore.files,
    git.status.staged,
    git.status.unstaged,
    terminal.sessions,
  ];

  const previous = cachedContextKeys;
  if (previous && keys.every((key, index) => key === previous[index])) {
    return cachedContextSections;
  }

  cachedContextKeys = keys;
  cachedContextSections = buildContextSections(ai.context, {
    currentPath: editor.activePath,
    selection: ai.selection,
    openPaths: editor.tabs.map((tab) => tab.path),
    files: fileStore.files,
    diagnostics: editor.problems.map(
      (problem) => `${problem.path}:${problem.line} ${problem.severity}: ${problem.message}`,
    ),
    changedPaths: [...git.status.staged, ...git.status.unstaged].map((change) => change.path),
    terminalOutput: ai.context.terminal ? terminal.recentOutput(120, 'project') : '',
  });
  return cachedContextSections;
}

/** The compact, targeted header the agent is given about the workspace. */
function contextMessage(): string {
  const fileStore = useFileStore.getState();
  const meta = fileStore.meta;
  const git = useGitStore.getState();
  const problems = useEditorStore.getState().problems;
  const header = projectContextHeader({
    name: meta?.name ?? useProjectStore.getState().projects[0]?.name ?? 'Untitled project',
    template: meta?.template ?? 'blank',
    language: meta?.language ?? 'Plain Text',
    branch: git.repo.initialized ? git.repo.head : '(no repository)',
    files: fileStore.files,
    dirty: [...fileStore.dirty],
    diagnostics: problems
      .slice(0, 10)
      .map((p) => `${p.path}:${p.line} ${p.severity}: ${p.message}`),
    // What is actually open, not what could be: an environment with no session
    // is one the agent has no terminal in.
    terminals: useTerminalStore.getState().sessions.map((session) => ({
      name: session.name,
      environment: session.environment,
      label: ENVIRONMENT_LABEL[session.environment],
    })),
  });
  const chosen = renderContextSections(currentContextSections());
  return chosen ? `${header}\n\n${chosen}` : header;
}

/**
 * Fill in context sources the stored choices predate.
 *
 * The default merge replaces `context` wholesale with what was persisted, so a
 * source added after someone's last visit arrives as `undefined` — falsy,
 * therefore off, forever, for exactly the existing users a new default was
 * written for. Layering the stored choices over the current defaults keeps
 * every deliberate answer and supplies one for anything that was not a question
 * yet.
 *
 * Exported so its tests drive the function the store actually uses.
 */
export function mergePersisted(persisted: unknown, current: AiState): AiState {
  const saved = (persisted ?? {}) as Partial<AiState>;
  const savedProvider = saved.provider;

  const provider =
    savedProvider?.kind === 'gemini' && savedProvider.model === 'gemini-2.5-flash'
      ? { ...savedProvider, model: DEFAULT_GEMINI_MODEL }
      : savedProvider;

  return {
    ...current,
    ...saved,
    ...(provider ? { provider } : {}),
    context: { ...DEFAULT_CONTEXT, ...(saved.context ?? {}) },
  };
}

/**
 * What a browser that has never chosen a provider starts on.
 *
 * A deployment that hosts the assistant holds the credential itself, so there
 * is nothing for a normal user to supply and nothing for them to decide. They
 * were being asked anyway: the default was `none`, so the panel opened on "No
 * model provider connected" and the only way forward was a dialog about
 * providers and keys — for a deployment where the answer was already yes.
 *
 * Local Development Mode keeps the old default, because there the answer
 * genuinely is "bring your own": no server stands between the browser and a
 * provider, and pretending otherwise would be claiming a capability that is
 * not there.
 *
 * Only the starting point. Anyone who has chosen a provider has it persisted,
 * and `merge` layers that over this, so nobody's choice is overwritten.
 */
export function initialProvider(): ProviderConfig {
  if (!hostedAiAvailable()) return DEFAULT_PROVIDER;
  // The model the hosted function defaults to. It validates the request
  // against its own allowlist and says what it accepts, so this is a starting
  // value rather than a claim about what the deployment will run.
  return { kind: 'gemini', model: DEFAULT_GEMINI_MODEL, baseUrl: '', streaming: null };
}

export const useAiStore = create<AiState>()(
  persist(
    (set, get) => ({
      provider: initialProvider(),
      apiKeyPresent: typeof window !== 'undefined' && Boolean(readApiKey()),
      allowDestructive: false,
      messages: [],
      transcript: [],
      running: false,
      error: null,
      errorKind: null,
      retryAt: null,
      retrying: null,
      lastPrompt: null,
      lastReadOnly: false,
      usage: null,
      context: DEFAULT_CONTEXT,
      selection: '',

      setProvider: (patch) => set((state) => ({ provider: { ...state.provider, ...patch } })),

      setApiKey: (key) => {
        writeApiKey(key.trim());
        set({ apiKeyPresent: Boolean(key.trim()) });
      },

      setAllowDestructive: (allowed) => set({ allowDestructive: allowed }),

      setContextSource: (source, enabled) =>
        set((state) => ({ context: { ...state.context, [source]: enabled } })),

      setSelection: (selection) => set({ selection }),

      /**
       * A workflow is a prepared prompt, nothing more: it goes through `send`,
       * so it obeys the same tools, approvals, cancellation and verification
       * as anything typed by hand.
       */
      async runWorkflow(id) {
        const workflow = workflowById(id);
        if (!workflow) return;
        const editor = useEditorStore.getState();
        const git = useGitStore.getState();
        const scope = {
          path: editor.activePath,
          selection: get().selection,
          hasDiagnostics: editor.problems.length > 0,
          hasChanges: !git.status.clean,
        };
        const blocked = workflow.unavailable(scope);
        if (blocked) {
          set({ error: blocked, errorKind: null });
          return;
        }
        // The workflow's own declaration, not a guess from its wording.
        await get().send(workflow.prompt(scope), { readOnly: !workflow.mutates });
      },

      async send(prompt, options) {
        const text = prompt.trim();
        if (!text || get().running) return;

        // One task per project at a time. Two agents editing the same virtual
        // file system would interleave writes into a state neither planned.
        const projectId = useFileStore.getState().projectId ?? 'local';
        const task = useAgentStore.getState().begin(text, projectId);
        if (!task) {
          set({ error: 'An agent task is already running on this project.' });
          return;
        }

        const userMessage: AssistantMessage = {
          id: uid('msg'),
          role: 'user',
          text,
          activities: [],
          timestamp: Date.now(),
        };
        const assistantId = uid('msg');
        set((state) => ({
          messages: [
            ...state.messages,
            userMessage,
            {
              id: assistantId,
              role: 'assistant',
              text: '',
              activities: [],
              timestamp: Date.now(),
            },
          ],
          running: true,
          error: null,
          errorKind: null,
          retryAt: null,
          retrying: null,
          lastPrompt: text,
          lastReadOnly: options?.readOnly ?? false,
          usage: null,
        }));
        recordActivity('agent.started', text);

        const patch = (updater: (message: AssistantMessage) => AssistantMessage) =>
          set((state) => ({
            messages: state.messages.map((m) => (m.id === assistantId ? updater(m) : m)),
          }));

        controller = new AbortController();

        try {
          /*
           * Inside the try, because `running` is already true.
           *
           * Building the context reads the file store, the editor, git and the
           * terminal, and a throw from any of them used to escape before the
           * catch below existed to see it: the panel stayed on "processing"
           * with no message and no way out but a reload. Everything after
           * `running: true` has to be able to reach the cleanup.
           */
          // The header goes in once per task, not on every turn: the model keeps
          // earlier messages in context, so resending it would be pure cost.
          const priorTurns = get().transcript.length;
          const content = priorTurns === 0 ? `${contextMessage()}\n\n---\n\n${text}` : text;
          const transcript: ChatMessage[] = [...get().transcript, { role: 'user', content }];

          const agent = useAgentStore.getState();
          const result = await runAgent(
            get().provider,
            readApiKey(),
            transcript,
            toolContext(),
            {
              onActivity: (activity) => {
                agent.setPhase('inspecting');
                patch((message) => {
                  const activities = message.activities.some((a) => a.id === activity.id)
                    ? message.activities.map((a) => (a.id === activity.id ? activity : a))
                    : [...message.activities, activity];
                  return { ...message, activities };
                });
              },
              /*
               * Replaced, not appended, and that is what makes streaming work
               * here: the agent passes the whole of the current step's text
               * each time more of it arrives, so this renders the answer being
               * written without holding a buffer, and a step that begins after
               * another has finished replaces it rather than running on from
               * the end of it.
               */
              onText: (textSoFar) => patch((message) => ({ ...message, text: textSoFar })),
              onToolStart: (tool) => useAgentStore.getState().noteActivityPhase(tool),
              onPlan: (plan) => useAgentStore.getState().setPlan(plan),
              verifyAfterEdits: useSettingsStore.getState().agent.verifyAfterEdits,
              readOnly: options?.readOnly ?? false,
              onRetry: (attempt, delayMs, error) =>
                set({ retrying: { attempt, delayMs, kind: error.kind } }),
              // Null for every bring-your-own-key provider, which is every
              // provider but the hosted Gemini this deployment pays for.
              hostedEndpoint: hostedResolverFor(get().provider.kind) ?? undefined,
            },
            controller.signal,
          );
          set({ transcript: result.transcript, running: false, usage: result.usage, retrying: null });
          await useFileStore.getState().flush();
          const finished = useAgentStore.getState().task;
          useAgentStore.getState().finish('completed');
          recordActivity(
            'agent.completed',
            `${finished?.changes.length ?? 0} file(s) changed`,
          );
        } catch (error) {
          const cancelled = error instanceof DOMException && error.name === 'AbortError';
          const message = cancelled ? 'Cancelled.' : errorMessage(error);
          patch((existing) => ({
            ...existing,
            role: existing.text ? existing.role : 'error',
            text: existing.text || message,
          }));
          set({
            running: false,
            retrying: null,
            error: message,
            errorKind: error instanceof ProviderError ? error.kind : null,
            retryAt: error instanceof ProviderError ? error.retryAt : null,
          });
          // Whatever the agent had already written is real and stays on disk;
          // the task record says what got done before it stopped.
          await useFileStore.getState().flush().catch(() => undefined);
          useAgentStore.getState().finish(cancelled ? 'cancelled' : 'failed', cancelled ? undefined : message);
        } finally {
          controller = null;
        }
      },

      /**
       * Send the last prompt again.
       *
       * The transcript is left as it was: a retry after a rate limit or a
       * dropped connection should reach the model with the same history, not a
       * conversation that now contains a failure the model has to reason about.
       */
      async retry() {
        const prompt = get().lastPrompt;
        const readOnly = get().lastReadOnly;
        if (!prompt || get().running) return;
        set((state) => ({
          // Drop the failed exchange so the retry is not read as a second ask.
          messages: state.messages.slice(0, -2),
          error: null,
          errorKind: null,
          retryAt: null,
        }));
        await get().send(prompt, { readOnly });
      },

      cancel() {
        // Abort first so no further model or tool call starts, then settle the
        // task — which also releases any approval the agent is blocked on.
        controller?.abort();
        set({ running: false, retrying: null });
        useAgentStore.getState().finish('cancelled');
      },

      reset: () => {
        readCache.clear();
        set({
          messages: [],
          transcript: [],
          error: null,
          errorKind: null,
          retryAt: null,
          lastPrompt: null,
          usage: null,
        });
      },
    }),
    {
      name: 'forge.ai',
      // The API key is deliberately excluded: it lives in sessionStorage only.
      partialize: (state) => ({ provider: state.provider, context: state.context }),
      /*
       * Fill in context sources the stored choices predate.
       *
       * The default merge replaces `context` wholesale with what was persisted,
       * so a source added after someone's last visit arrives as `undefined` —
       * falsy, therefore off, forever, for exactly the existing users a new
       * default was written for. Layering the stored choices over the current
       * defaults keeps every deliberate answer and supplies one for anything
       * that was not a question yet.
       */
      merge: mergePersisted,
    },
  ),
);
