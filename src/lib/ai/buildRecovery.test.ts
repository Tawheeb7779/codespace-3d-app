import { describe, expect, it } from 'vitest';
import { ReadCache } from '@/lib/ai/context';
import { runTool, type ToolContext } from '@/lib/ai/tools';

/**
 * The cycle an agent has to be able to complete: break something, be told,
 * fix it, and be told that too.
 *
 * This exists because the browser suite's recovery scenario had stopped
 * exercising it without failing in a way that said so. The scripted model
 * overwrote `src/main.js` with broken code having never read it, so
 * `write_file`'s read-before-overwrite guard refused the write — correctly.
 * The file was never broken, so the build it ran next *succeeded*, the panel
 * said "Build succeeded", and the only assertion that noticed was the one
 * checking the file's contents at the very end.
 *
 * The guard is the right behaviour and is pinned here too. What was wrong was
 * a scenario that never satisfied it, and so never reached the recovery it
 * claimed to test.
 */

function context(
  files: Record<string, string>,
  build: () => { ok: boolean; report: string },
  cache = new ReadCache(),
): ToolContext {
  return {
    files,
    dirs: [],
    canWrite: true,
    allowDestructive: false,
    writeFile: (path, content) => {
      files[path] = content;
    },
    deletePath: (path) => {
      delete files[path];
    },
    runShell: async () => '',
    terminalOutput: () => '',
    onRead: (path, content, partial) => cache.record(path, content, partial),
    isStaleRead: (path, content) => cache.isStale(path, content),
    hasCurrentRead: (path, content) => cache.hasCurrentRead(path, content),
    canRead: (chars) => cache.canRead(chars),
    runBuild: async () => build(),
  };
}

/** A bundler that fails on the one thing this file calls broken. */
const bundler = (files: Record<string, string>) => () =>
  files['src/main.js']?.includes('= ;')
    ? { ok: false, report: 'build: failed\nsrc/main.js:1:16: Unexpected ";"' }
    : { ok: true, report: 'build: Build succeeded in 42ms' };

const WORKING = "document.title = 'start';\n";
const BROKEN = 'const broken = ;\n';
const FIXED = "document.title = 'recovered';\n";

describe('breaking a build and recovering from it', () => {
  it('refuses to overwrite a file the agent has not read', async () => {
    const files = { 'src/main.js': WORKING };
    const ctx = context(files, bundler(files));

    await expect(
      runTool('write_file', { path: 'src/main.js', content: BROKEN }, ctx),
    ).rejects.toThrow(/have not read it as it currently stands/i);

    // And nothing happened, which is the point of refusing.
    expect(files['src/main.js']).toBe(WORKING);
  });

  it('completes the whole cycle once the agent has read the file', async () => {
    const files = { 'src/main.js': WORKING };
    const ctx = context(files, bundler(files));

    // 1. Read, as an agent that is about to rewrite a file must.
    const read = await runTool('read_file', { path: 'src/main.js' }, ctx);
    expect(read).toContain('start');

    // 2. Write something that does not compile.
    await runTool('write_file', { path: 'src/main.js', content: BROKEN }, ctx);
    expect(files['src/main.js']).toBe(BROKEN);

    // 3. The build fails, and says where — this is what reaches the model.
    const failed = await runTool('run_build', {}, ctx);
    expect(failed).toMatch(/failed/i);
    expect(failed).toContain('src/main.js:1:16');

    // 4. The agent fixes it. It has a current read — its own write — so the
    //    guard does not stand in the way of correcting its own mistake.
    await runTool('write_file', { path: 'src/main.js', content: FIXED }, ctx);
    expect(files['src/main.js']).toBe(FIXED);

    // 5. The second build passes, and says so.
    const passed = await runTool('run_build', {}, ctx);
    expect(passed).toMatch(/succeeded/i);
    expect(passed).not.toMatch(/failed/i);
  });

  it('does not report success while the file is still broken', async () => {
    // The failure the browser scenario was hiding: a build reporting success
    // over a file nobody managed to change.
    const files = { 'src/main.js': BROKEN };
    const ctx = context(files, bundler(files));
    const report = await runTool('run_build', {}, ctx);
    expect(report).toMatch(/failed/i);
  });
});
