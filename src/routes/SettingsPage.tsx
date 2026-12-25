import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Keyboard, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input, Select, Switch } from '@/components/ui/Field';
import { Badge } from '@/components/ui/Primitives';
import { Modal } from '@/components/ui/Modal';
import {
  useSettingsStore,
  type ThemeName,
  type Density,
  type EsmCdn,
} from '@/stores/settingsStore';
import { useUIStore } from '@/stores/uiStore';
import { WIDE_CHANGE_THRESHOLD } from '@/lib/ai/approval';
import { GithubConnection } from '@/components/github/GithubConnection';
import { reloadInto, useAuthStore } from '@/stores/authStore';
import { toast } from '@/stores/toastStore';
import { chordFromEvent, formatChord } from '@/hooks/useKeyboardShortcuts';
import { useIsMobile } from '@/hooks/useMediaQuery';
import { cloudKind, isCloudConfigured } from '@/lib/cloud';
import { persistenceStatus } from '@/lib/idb';
import { cx, errorMessage } from '@/lib/utils';

const SECTIONS = [
  'editor',
  'appearance',
  'terminal',
  'runtime',
  'sourceControl',
  'assistant',
  'workspace',
  'integrations',
  'keyboard',
  'account',
] as const;
type Section = (typeof SECTIONS)[number];

/**
 * What each section is about, in the words someone would actually type.
 *
 * Search has to find "dark mode" in Appearance and "tab size" in Editor, and
 * neither phrase appears in a section's own name. This is the index that makes
 * the filter useful rather than a spell-checker for headings.
 */
const KEYWORDS: Record<Section, string> = {
  editor: 'font size family indent tab spaces word wrap minimap line numbers bracket colours auto save format on save typography',
  appearance: 'theme dark light colour color system density comfortable compact reduced motion animation',
  terminal: 'shell font size scrollback banner console',
  runtime: 'preview auto run reload on save clear console port cdn esm packages bundler',
  sourceControl: 'git branch default commit stage push pull version control',
  assistant: 'ai agent model provider api key destructive confirm verify build',
  workspace: 'session restore confirm delete onboarding layout reset tour',
  integrations: 'github supabase connect token repository cloud sync database',
  keyboard: 'shortcut keybinding chord keys rebind palette hotkey',
  account: 'sign out email profile session local mode delete',
};

const LABELS: Record<Section, string> = {
  editor: 'Editor',
  appearance: 'Appearance',
  terminal: 'Terminal',
  runtime: 'Runtime',
  sourceControl: 'Source control',
  assistant: 'Assistant',
  workspace: 'Workspace',
  integrations: 'Integrations',
  keyboard: 'Keyboard',
  account: 'Account',
};

function Group({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="border-b border-line py-5 first:pt-0 last:border-0">
      <h2 className="text-md font-semibold text-ink">{title}</h2>
      {description && <p className="mt-1 text-base text-ink-muted">{description}</p>}
      <div className="mt-4 max-w-md space-y-3">{children}</div>
    </section>
  );
}

export default function SettingsPage() {
  const isMobile = useIsMobile();
  const {
    editor,
    appearance,
    runtime,
    terminal,
    git,
    agent,
    workspace,
    keybindings,
    setEditor,
    setAppearance,
    setRuntime,
    setTerminal,
    setGit,
    setAgent,
    setWorkspace,
    setKeybinding,
    resetKeybindings,
    resetAll,
  } = useSettingsStore();
  const resetLayout = useUIStore((s) => s.resetLayout);
  const { user, localMode, signOut } = useAuthStore();

  const [section, setSection] = useState<Section>('editor');
  const [query, setQuery] = useState('');

  // Sections whose name or keywords match. An empty query matches everything,
  // so the list is complete until someone narrows it.
  const needle = query.trim().toLowerCase();
  const matching = SECTIONS.filter(
    (item) =>
      !needle ||
      LABELS[item].toLowerCase().includes(needle) ||
      KEYWORDS[item].includes(needle),
  );
  // Searching should move you to what you found, not leave you on a section
  // that is no longer in the list.
  const shown = matching.includes(section) ? section : (matching[0] ?? section);
  const [recording, setRecording] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const persistence = persistenceStatus();

  return (
    <div className="ta-ground flex h-full flex-col overflow-hidden">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line px-4">
        <Link
          to="/dashboard"
          className="tap-target flex items-center gap-1.5 text-ink-muted hover:text-ink"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span className="text-base">Dashboard</span>
        </Link>
        <h1 className="ml-2 text-base font-medium text-ink">Settings</h1>
      </header>

      {/*
        A column of sections beside the settings is right on a desktop and
        wrong on a phone: 176px of a 320px screen is more than half the width
        spent on navigation, which left the settings themselves in 144px —
        every label wrapped and the font stack was cut off mid-word.
        The sections become a scrolling strip above the settings instead, the
        same shape the bottom panel already uses for its tabs, so the page
        gains a phone layout without gaining a new pattern.
      */}
      <div className={cx('flex min-h-0 flex-1', isMobile && 'flex-col')}>
        <nav
          aria-label="Settings sections"
          className={cx(
            'shrink-0 border-line',
            isMobile ? 'border-b p-2' : 'w-44 border-r p-2',
          )}
        >
          <input
            type="search"
            aria-label="Search settings"
            placeholder="Search settings"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="mb-2 h-7 w-full rounded border border-line bg-surface-sunken px-2 text-base text-ink placeholder:text-ink-faint focus:border-accent focus:outline-none"
          />
          {matching.length === 0 && (
            <p className="px-2.5 py-1.5 text-sm text-ink-faint">No section matches that.</p>
          )}
          <div className={cx(isMobile && 'scrollbar-thin flex gap-1 overflow-x-auto')}>
            {matching.map((item) => (
              <button
                key={item}
                type="button"
                aria-current={shown === item}
                onClick={() => setSection(item)}
                className={cx(
                  'rounded px-2.5 py-1.5 text-base transition-colors',
                  isMobile ? 'shrink-0 whitespace-nowrap' : 'block w-full text-left',
                  shown === item
                    ? 'bg-surface-raised text-ink'
                    : 'text-ink-muted hover:bg-surface hover:text-ink',
                )}
              >
                {LABELS[item]}
              </button>
            ))}
          </div>
        </nav>

        <div
          className={cx(
            'scrollbar-thin min-w-0 flex-1 overflow-y-auto py-5',
            isMobile ? 'px-4' : 'px-6',
          )}
        >
          {shown === 'editor' && (
            <>
              <Group title="Typography" description="Applies to the code editor and terminal.">
                <Input
                  label="Font size"
                  type="number"
                  min={10}
                  max={24}
                  value={editor.fontSize}
                  onChange={(event) =>
                    setEditor({ fontSize: Number(event.target.value) || 13 })
                  }
                />
                <Input
                  label="Font family"
                  value={editor.fontFamily}
                  onChange={(event) => setEditor({ fontFamily: event.target.value })}
                  hint="Any CSS font stack. Monospace is strongly recommended."
                />
                <Select
                  label="Indent size"
                  value={String(editor.tabSize)}
                  onChange={(event) => setEditor({ tabSize: Number(event.target.value) })}
                  options={[
                    { value: '2', label: '2 spaces' },
                    { value: '4', label: '4 spaces' },
                    { value: '8', label: '8 spaces' },
                  ]}
                />
              </Group>

              <Group title="Behaviour">
                <Switch
                  label="Word wrap"
                  checked={editor.wordWrap}
                  onChange={(value) => setEditor({ wordWrap: value })}
                />
                <Switch
                  label="Minimap"
                  checked={editor.minimap}
                  onChange={(value) => setEditor({ minimap: value })}
                />
                <Switch
                  label="Line numbers"
                  checked={editor.lineNumbers}
                  onChange={(value) => setEditor({ lineNumbers: value })}
                />
                <Switch
                  label="Bracket pair colours"
                  checked={editor.bracketPairColorization}
                  onChange={(value) => setEditor({ bracketPairColorization: value })}
                />
                <Switch
                  label="Auto save"
                  description="Persist edits shortly after you stop typing."
                  checked={editor.autoSave}
                  onChange={(value) => setEditor({ autoSave: value })}
                />
                <Switch
                  label="Format on save"
                  description="Runs Monaco's formatter for languages that have one."
                  checked={editor.formatOnSave}
                  onChange={(value) => setEditor({ formatOnSave: value })}
                />
              </Group>
            </>
          )}

          {shown === 'appearance' && (
            <>
              <Group title="Theme">
                <Select
                  label="Colour theme"
                  value={appearance.theme}
                  onChange={(event) =>
                    setAppearance({ theme: event.target.value as ThemeName })
                  }
                  options={[
                    { value: 'forge-dark', label: 'TA Dark' },
                    { value: 'forge-light', label: 'TA Light' },
                    { value: 'system', label: 'Match system' },
                  ]}
                />
                <Select
                  label="Interface density"
                  value={appearance.density}
                  onChange={(event) =>
                    setAppearance({ density: event.target.value as Density })
                  }
                  options={[
                    { value: 'comfortable', label: 'Comfortable' },
                    { value: 'compact', label: 'Compact' },
                  ]}
                />
                <Switch
                  label="Reduce motion"
                  description="Disables panel and overlay animations. Your system preference is honoured automatically."
                  checked={appearance.reducedMotion}
                  onChange={(value) => setAppearance({ reducedMotion: value })}
                />
              </Group>

              <Group title="Layout">
                <p className="text-base text-ink-muted">
                  Panel sizes are remembered per browser. Reset them if the workspace ends up in an
                  awkward state.
                </p>
                <Button
                  size="sm"
                  leading={<RotateCcw className="h-3.5 w-3.5" />}
                  onClick={() => {
                    resetLayout();
                    toast.success('Layout reset');
                  }}
                >
                  Reset panel layout
                </Button>
              </Group>
            </>
          )}

          {shown === 'terminal' && (
            <Group
              title="Terminal"
              description="The shell runs against this project's virtual file system. It never reaches the host machine."
            >
              <Input
                label="Font size"
                type="number"
                min={9}
                max={24}
                value={terminal.fontSize}
                onChange={(event) =>
                  setTerminal({ fontSize: Number(event.target.value) || 12 })
                }
              />
              <Input
                label="Scrollback lines"
                type="number"
                min={200}
                max={20000}
                step={100}
                value={terminal.scrollback}
                onChange={(event) =>
                  setTerminal({ scrollback: Number(event.target.value) || 3000 })
                }
                hint="Kept in memory per session. Older lines are dropped once the limit is reached."
              />
              <Switch
                label="Show the startup banner"
                description="Explains that commands operate on the virtual project, not your machine."
                checked={terminal.showBanner}
                onChange={(value) => setTerminal({ showBanner: value })}
              />
            </Group>
          )}

          {shown === 'sourceControl' && (
            <Group title="Source control" description="Defaults for ElvoCode's version control and pushes to GitHub.">
              <Input
                label="Default branch for new repositories"
                value={git.defaultBranch}
                onChange={(event) => setGit({ defaultBranch: event.target.value })}
                placeholder="main"
                hint="Used when you initialize a repository. Existing repositories keep their branch."
              />
              <Switch
                label="Stage everything when committing"
                description="Off means only files you have staged are committed, as git does by default."
                checked={git.stageAllOnCommit}
                onChange={(value) => setGit({ stageAllOnCommit: value })}
              />
            </Group>
          )}

          {shown === 'assistant' && (
            <Group
              title="Assistant"
              description="How the coding agent behaves. Provider and API key are set in the assistant panel, and the key is never written to disk."
            >
              <Switch
                label="Check in on large changes"
                description={`Pause for approval once one task has changed ${WIDE_CHANGE_THRESHOLD} files. Deleting a file and running commands always ask, whatever this is set to.`}
                checked={agent.confirmWideChanges}
                onChange={(value) => setAgent({ confirmWideChanges: value })}
              />
              <Switch
                label="Verify edits with a real build"
                description="Ask the agent to compile the project after editing and report the result. Turning this off never lets it claim a build it did not run."
                checked={agent.verifyAfterEdits}
                onChange={(value) => setAgent({ verifyAfterEdits: value })}
              />
            </Group>
          )}

          {shown === 'workspace' && (
            <Group title="Workspace" description="What happens when you open and leave a project.">
              <Switch
                label="Restore the last session"
                description="Reopen the files that were open, at the line you left them."
                checked={workspace.restoreSession}
                onChange={(value) => setWorkspace({ restoreSession: value })}
              />
              <Switch
                label="Confirm before deleting files"
                description="Off deletes immediately from the explorer. Committing first is how you get anything back."
                checked={workspace.confirmOnDelete}
                onChange={(value) => setWorkspace({ confirmOnDelete: value })}
              />
              {/*
                * Auto save is not repeated here.
                *
                * It was: this section and Editor both rendered the same
                * `editor.autoSave` switch, with two different descriptions of
                * it. One control per setting — two made it look like two
                * settings, and left a reader to work out which description was
                * the true one.
                */}
              <Button
                size="sm"
                disabled={!workspace.onboarded}
                onClick={() => {
                  setWorkspace({ onboarded: false });
                  toast.success('Orientation reset', 'It opens again next time you open a project.');
                }}
              >
                Show the welcome tour again
              </Button>
            </Group>
          )}

          {shown === 'runtime' && (
            <Group
              title="Preview"
              description="How the in-browser bundler and preview behave."
            >
              <Switch
                label="Run on open"
                description="Build and start the preview when a project loads."
                checked={runtime.autoRun}
                onChange={(value) => setRuntime({ autoRun: value })}
              />
              <Switch
                label="Rebuild after edits"
                checked={runtime.reloadOnSave}
                onChange={(value) => setRuntime({ reloadOnSave: value })}
              />
              <Switch
                label="Clear preview logs on each run"
                checked={runtime.clearConsoleOnRun}
                onChange={(value) => setRuntime({ clearConsoleOnRun: value })}
              />
              <Select
                label="Package CDN for the preview"
                value={runtime.esmCdn}
                onChange={(event) => setRuntime({ esmCdn: event.target.value as EsmCdn })}
                options={[
                  { value: 'esm.sh', label: 'esm.sh' },
                  { value: 'jsdelivr', label: 'jsDelivr' },
                ]}
                hint="The preview has no node_modules, so bare imports are fetched from this CDN at the version package.json pins. Switch if your network blocks one."
              />
              <Input
                label="Local dev server port"
                type="number"
                min={1024}
                max={65535}
                value={runtime.devServerPort}
                onChange={(event) =>
                  setRuntime({ devServerPort: Number(event.target.value) || 5173 })
                }
                hint="Recorded for generated config files. The browser preview does not bind a port."
              />
            </Group>
          )}

          {shown === 'integrations' && (

            <Group

              title="GitHub"

              description="Connect an account once; each project then points at a repository it can reach."

            >

              <GithubConnection />

            </Group>

          )}


          {shown === 'keyboard' && (
            <Group
              title="Shortcuts"
              description="Click a shortcut, then press the combination you want."
            >
              <div className="overflow-hidden rounded-lg border border-line">
                {keybindings.map((binding) => (
                  <div
                    key={binding.id}
                    className="flex items-center justify-between gap-3 border-b border-line px-3 py-2 last:border-0"
                  >
                    <span className="text-base text-ink">{binding.label}</span>
                    {/* The fixed second chord, shown so it is discoverable
                        rather than folklore. Only the button beside it is the
                        binding a user owns and can change. */}
                    {binding.alternate?.length ? (
                      <span className="ml-auto font-mono text-sm text-ink-faint">
                        {binding.alternate.map(formatChord).join(' / ')}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setRecording(binding.id)}
                      onKeyDown={(event) => {
                        if (recording !== binding.id) return;
                        event.preventDefault();
                        if (event.key === 'Escape') {
                          setRecording(null);
                          return;
                        }
                        if (['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)) return;
                        setKeybinding(binding.id, chordFromEvent(event.nativeEvent));
                        setRecording(null);
                      }}
                      onBlur={() => setRecording(null)}
                      className={cx(
                        'rounded border px-2 py-0.5 font-mono text-sm transition-colors',
                        recording === binding.id
                          ? 'border-accent bg-accent-soft text-accent'
                          : 'border-line text-ink-muted hover:border-line-strong hover:text-ink',
                      )}
                    >
                      {recording === binding.id ? 'Press keys…' : formatChord(binding.keys)}
                    </button>
                  </div>
                ))}
              </div>
              <Button
                size="sm"
                leading={<Keyboard className="h-3.5 w-3.5" />}
                onClick={() => {
                  resetKeybindings();
                  toast.success('Shortcuts reset to defaults');
                }}
              >
                Restore defaults
              </Button>
            </Group>
          )}

          {shown === 'account' && (
            <>
              <Group title="Signed in as">
                <div className="flex items-center gap-3 rounded-lg border border-line p-3">
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-accent-soft text-base font-medium text-accent">
                    {user?.displayName?.slice(0, 1).toUpperCase() ?? '?'}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-base text-ink">{user?.displayName}</p>
                    <p className="truncate text-sm text-ink-faint">{user?.email}</p>
                  </div>
                  <Badge tone={localMode ? 'caution' : 'positive'} className="ml-auto">
                    {localMode ? 'Local' : user?.provider}
                  </Badge>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    // A full load, not a client-side navigation: see the
                    // dashboard's sign-out for why.
                    void signOut()
                      .then(() => reloadInto('/'))
                      .catch((error) => toast.error('Sign out failed', errorMessage(error)));
                  }}
                >
                  Sign out
                </Button>
              </Group>

              <Group title="Storage">
                <dl className="space-y-2 text-base">
                  <div className="flex justify-between gap-4">
                    <dt className="text-ink-muted">Backend</dt>
                    <dd className="text-ink">
                      {localMode || !isCloudConfigured()
                        ? 'IndexedDB (this browser)'
                        : cloudKind() === 'neon'
                          ? 'Neon Postgres'
                          : 'Supabase Postgres'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-ink-muted">Local persistence</dt>
                    <dd className={persistence.ok ? 'text-positive' : 'text-danger'}>
                      {persistence.ok ? 'Working' : 'Unavailable'}
                    </dd>
                  </div>
                </dl>
                {!persistence.ok && (
                  <p role="alert" className="rounded border border-danger/40 bg-danger/5 p-2.5 text-sm text-danger">
                    IndexedDB is not usable here ({persistence.reason}). Work is kept in memory for
                    this session only. Export anything you want to keep.
                  </p>
                )}
                {!isCloudConfigured() && (
                  <p className="text-sm text-ink-faint">
                    Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to sync projects to Postgres
                    and enable sharing. See the README.
                  </p>
                )}
              </Group>

              <Group title="Reset">
                <Button size="sm" variant="danger" onClick={() => setConfirmReset(true)}>
                  Reset all settings
                </Button>
              </Group>
            </>
          )}
        </div>
      </div>

      <Modal
        open={confirmReset}
        onClose={() => setConfirmReset(false)}
        title="Reset all settings"
        size="sm"
        footer={
          <>
            <Button onClick={() => setConfirmReset(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                resetAll();
                resetLayout();
                setConfirmReset(false);
                toast.success('Settings restored to defaults');
              }}
            >
              Reset
            </Button>
          </>
        }
      >
        <p className="text-base text-ink">
          Editor, appearance, runtime and keyboard settings return to their defaults. Your projects
          and files are not affected.
        </p>
      </Modal>
    </div>
  );
}
