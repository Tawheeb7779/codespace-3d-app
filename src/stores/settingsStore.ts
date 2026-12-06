import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type ThemeName = 'forge-dark' | 'forge-light' | 'system';
export type Density = 'comfortable' | 'compact';

export interface EditorSettings {
  fontSize: number;
  tabSize: number;
  wordWrap: boolean;
  minimap: boolean;
  lineNumbers: boolean;
  autoSave: boolean;
  autoSaveDelay: number;
  formatOnSave: boolean;
  bracketPairColorization: boolean;
  fontFamily: string;
}

export interface TerminalSettings {
  fontSize: number;
  /** Rows of scrollback the panel keeps per session. */
  scrollback: number;
  /** Show the banner explaining that the shell is virtual. */
  showBanner: boolean;
}

export interface GitSettings {
  /** Branch name a fresh repository starts on. */
  defaultBranch: string;
  /** Stage every change automatically when committing from the panel. */
  stageAllOnCommit: boolean;
}

export interface AgentSettings {
  /** Ask before an edit that touches more than a handful of files. */
  confirmWideChanges: boolean;
  /** Run a build after the agent finishes editing, as evidence. */
  verifyAfterEdits: boolean;
}

export interface WorkspaceSettings {
  /** Reopen the files that were open when you last left a project. */
  restoreSession: boolean;
  /** Ask before deleting a file from the explorer. */
  confirmOnDelete: boolean;
  /** Whether the first-run orientation has been dismissed. */
  onboarded: boolean;
  /**
   * Whether the dashboard's first-run guide has been dismissed. Separate from
   * `onboarded`, which is the orientation inside a project: somebody can
   * reach the dashboard long before they open their first workspace, and
   * dismissing one should not silently answer for the other.
   */
  dashboardGuided: boolean;
}

export interface AppearanceSettings {
  theme: ThemeName;
  density: Density;
  reducedMotion: boolean;
}

export interface RuntimeSettings {
  autoRun: boolean;
  reloadOnSave: boolean;
  clearConsoleOnRun: boolean;
  devServerPort: number;
  /** Where the preview resolves bare imports from. */
  esmCdn: EsmCdn;
}

/**
 * The preview has no node_modules, so bare imports resolve over the network.
 * Offering a choice matters: corporate networks and offline setups block one
 * CDN but not another, and a project with no dependencies needs neither.
 */
export type EsmCdn = 'esm.sh' | 'jsdelivr';

export const ESM_CDN_URLS: Record<EsmCdn, (spec: string) => string> = {
  'esm.sh': (spec) => `https://esm.sh/${spec}`,
  jsdelivr: (spec) => `https://cdn.jsdelivr.net/npm/${spec}/+esm`,
};

export interface Keybinding {
  id: string;
  label: string;
  keys: string;
  /**
   * Extra chords that also run this command — the ones people already have in
   * their fingers from other editors. They are fixed rather than rebindable:
   * `keys` is the binding a user owns and changes, and a row with several
   * editable chords would be harder to read for a convenience most people
   * never think about.
   *
   * There is more than one because a chord normalises differently per platform.
   * "Ctrl+`" is `mod+\`` on Windows and Linux, where mod is Ctrl, and
   * `ctrl+\`` on macOS, where mod is Cmd; listing both is how one physical
   * shortcut reaches every platform.
   */
  alternate?: string[];
}

/**
 * Default keymap. `keys` is a normalised chord ("mod" = Cmd on macOS, Ctrl
 * elsewhere) so a rebind is just a string change; the dispatcher in
 * `useKeyboardShortcuts` reads this list rather than hard-coding combinations.
 */
export const DEFAULT_KEYBINDINGS: Keybinding[] = [
  { id: 'commandPalette', label: 'Command palette', keys: 'mod+k', alternate: ['mod+shift+p'] },
  { id: 'quickOpen', label: 'Quick open file', keys: 'mod+p' },
  { id: 'save', label: 'Save file', keys: 'mod+s' },
  { id: 'toggleTerminal', label: 'Toggle bottom panel', keys: 'mod+j', alternate: ['mod+`', 'ctrl+`'] },
  { id: 'toggleSidebar', label: 'Toggle sidebar', keys: 'mod+b' },
  { id: 'togglePreview', label: 'Toggle preview', keys: 'mod+alt+p' },
  { id: 'search', label: 'Search across files', keys: 'mod+shift+f' },
  { id: 'closeTab', label: 'Close editor tab', keys: 'mod+w' },
  { id: 'reopenTab', label: 'Reopen closed editor', keys: 'mod+shift+t' },
  { id: 'run', label: 'Run project', keys: 'mod+enter' },
  { id: 'format', label: 'Format document', keys: 'mod+shift+i' },
  { id: 'nextTab', label: 'Next editor tab', keys: 'mod+alt+arrowright' },
  { id: 'previousTab', label: 'Previous editor tab', keys: 'mod+alt+arrowleft' },
  // The key token has to be what `KeyboardEvent.key` actually reports, so the
  // backslash key is '\' and not the word "backslash" — spelling it out reads
  // well and matches nothing.
  { id: 'splitEditor', label: 'Split editor', keys: 'mod+\\' },
  { id: 'sourceControl', label: 'Show source control', keys: 'mod+shift+g' },
  { id: 'explorer', label: 'Show explorer', keys: 'mod+shift+e' },
  { id: 'assistant', label: 'Show the assistant', keys: 'mod+shift+a' },
  { id: 'focusMode', label: 'Focus mode', keys: 'mod+shift+enter' },
  { id: 'shortcutHelp', label: 'Keyboard shortcuts', keys: 'mod+/' },
];

interface SettingsState {
  editor: EditorSettings;
  appearance: AppearanceSettings;
  runtime: RuntimeSettings;
  terminal: TerminalSettings;
  git: GitSettings;
  agent: AgentSettings;
  workspace: WorkspaceSettings;
  keybindings: Keybinding[];
  setEditor: (patch: Partial<EditorSettings>) => void;
  setAppearance: (patch: Partial<AppearanceSettings>) => void;
  setRuntime: (patch: Partial<RuntimeSettings>) => void;
  setTerminal: (patch: Partial<TerminalSettings>) => void;
  setGit: (patch: Partial<GitSettings>) => void;
  setAgent: (patch: Partial<AgentSettings>) => void;
  setWorkspace: (patch: Partial<WorkspaceSettings>) => void;
  setKeybinding: (id: string, keys: string) => void;
  resetKeybindings: () => void;
  resetAll: () => void;
}

const DEFAULT_EDITOR: EditorSettings = {
  fontSize: 13,
  tabSize: 2,
  wordWrap: false,
  minimap: true,
  lineNumbers: true,
  autoSave: true,
  autoSaveDelay: 800,
  formatOnSave: false,
  bracketPairColorization: true,
  fontFamily: "'JetBrains Mono', 'SF Mono', Menlo, Consolas, monospace",
};

const DEFAULT_APPEARANCE: AppearanceSettings = {
  theme: 'forge-dark',
  density: 'comfortable',
  reducedMotion: false,
};

const DEFAULT_RUNTIME: RuntimeSettings = {
  autoRun: true,
  reloadOnSave: true,
  clearConsoleOnRun: true,
  devServerPort: 5173,
  esmCdn: 'esm.sh',
};

const DEFAULT_TERMINAL: TerminalSettings = {
  fontSize: 12,
  scrollback: 3000,
  showBanner: true,
};

const DEFAULT_GIT: GitSettings = {
  defaultBranch: 'main',
  stageAllOnCommit: true,
};

const DEFAULT_AGENT: AgentSettings = {
  confirmWideChanges: true,
  verifyAfterEdits: true,
};

const DEFAULT_WORKSPACE: WorkspaceSettings = {
  restoreSession: true,
  confirmOnDelete: true,
  onboarded: false,
  dashboardGuided: false,
};

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      editor: DEFAULT_EDITOR,
      appearance: DEFAULT_APPEARANCE,
      runtime: DEFAULT_RUNTIME,
      terminal: DEFAULT_TERMINAL,
      git: DEFAULT_GIT,
      agent: DEFAULT_AGENT,
      workspace: DEFAULT_WORKSPACE,
      keybindings: DEFAULT_KEYBINDINGS,

      setEditor: (patch) => set((state) => ({ editor: { ...state.editor, ...patch } })),
      setAppearance: (patch) =>
        set((state) => ({ appearance: { ...state.appearance, ...patch } })),
      setRuntime: (patch) => set((state) => ({ runtime: { ...state.runtime, ...patch } })),
      setTerminal: (patch) => set((state) => ({ terminal: { ...state.terminal, ...patch } })),
      setGit: (patch) => set((state) => ({ git: { ...state.git, ...patch } })),
      setAgent: (patch) => set((state) => ({ agent: { ...state.agent, ...patch } })),
      setWorkspace: (patch) => set((state) => ({ workspace: { ...state.workspace, ...patch } })),
      setKeybinding: (id, keys) =>
        set((state) => ({
          keybindings: state.keybindings.map((b) => (b.id === id ? { ...b, keys } : b)),
        })),
      resetKeybindings: () => set({ keybindings: DEFAULT_KEYBINDINGS }),
      resetAll: () =>
        set({
          editor: DEFAULT_EDITOR,
          appearance: DEFAULT_APPEARANCE,
          runtime: DEFAULT_RUNTIME,
          terminal: DEFAULT_TERMINAL,
          git: DEFAULT_GIT,
          agent: DEFAULT_AGENT,
          workspace: DEFAULT_WORKSPACE,
          keybindings: DEFAULT_KEYBINDINGS,
        }),
    }),
    {
      name: 'forge.settings',
      version: 2,
      // Merge stored settings over defaults so a new setting added in a release
      // does not come back undefined for existing users.
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<SettingsState>;
        return {
          ...current,
          ...saved,
          editor: { ...current.editor, ...(saved.editor ?? {}) },
          appearance: { ...current.appearance, ...(saved.appearance ?? {}) },
          runtime: { ...current.runtime, ...(saved.runtime ?? {}) },
          terminal: { ...current.terminal, ...(saved.terminal ?? {}) },
          git: { ...current.git, ...(saved.git ?? {}) },
          agent: { ...current.agent, ...(saved.agent ?? {}) },
          workspace: { ...current.workspace, ...(saved.workspace ?? {}) },
          // The label and the alternate chord belong to the release, not to the
          // user; only the chord they chose is theirs to carry forward.
          keybindings: DEFAULT_KEYBINDINGS.map((binding) => {
            const savedKeys = saved.keybindings?.find((b) => b.id === binding.id)?.keys;
            return typeof savedKeys === 'string' && savedKeys
              ? { ...binding, keys: savedKeys }
              : binding;
          }),
        };
      },
    },
  ),
);
