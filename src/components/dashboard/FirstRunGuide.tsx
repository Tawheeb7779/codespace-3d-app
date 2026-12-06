import { Bot, FolderPlus, Play, Save, X } from 'lucide-react';
import { IconButton } from '@/components/ui/IconButton';
import { useSettingsStore } from '@/stores/settingsStore';

/**
 * What to do on an empty dashboard.
 *
 * The orientation that already existed is inside a project and only appears
 * once somebody has got there — which is after the step most likely to lose
 * them. This is the step before: four lines on how a project starts, where
 * the assistant lives, and what happens to the work.
 *
 * Inline and dismissible rather than a modal. It is new, so every existing
 * user would meet it once; a panel they can close is a fair thing to put in
 * front of someone who already knows, and a dialog is not.
 */

const STEPS = [
  {
    icon: FolderPlus,
    title: 'Start from a template',
    body: 'New project, then pick one of seven starting points — or import a ZIP, or connect a GitHub repository. Each template is a real file tree, not a placeholder.',
  },
  {
    icon: Bot,
    title: 'The assistant works inside a project',
    body: 'Create the project first, then open the builder in the workspace. It reads the project, writes a plan for you to check, and only then changes files.',
  },
  {
    icon: Play,
    title: 'Run builds it here, in this browser',
    body: 'There is no build server. Your project is compiled in the tab and rendered in a sandboxed preview, with build errors shown by file and position.',
  },
  {
    icon: Save,
    title: 'Saving is not a step',
    body: 'Work is saved as you go, and a project can be exported as a ZIP at any time. Nothing holds your files hostage.',
  },
];

export function FirstRunGuide() {
  const guided = useSettingsStore((s) => s.workspace.dashboardGuided);
  const setWorkspace = useSettingsStore((s) => s.setWorkspace);

  if (guided) return null;

  return (
    <section
      aria-labelledby="first-run-heading"
      className="relative mb-6 rounded border border-line bg-surface p-5"
    >
      <div className="absolute right-3 top-3">
        <IconButton
          label="Dismiss this guide"
          icon={<X className="h-3.5 w-3.5" />}
          onClick={() => setWorkspace({ dashboardGuided: true })}
        />
      </div>

      <h2 id="first-run-heading" className="pr-10 text-lg text-ink">
        New here? Four things, then you are on your own
      </h2>

      <ul className="mt-5 grid gap-5 sm:grid-cols-2">
        {STEPS.map((step) => (
          <li key={step.title} className="flex gap-3">
            <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded bg-surface-raised text-accent">
              <step.icon aria-hidden className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0">
              <p className="text-base text-ink">{step.title}</p>
              <p className="mt-0.5 text-sm leading-relaxed text-ink-muted">{step.body}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
