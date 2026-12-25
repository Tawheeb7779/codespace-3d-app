import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

/**
 * The production Content-Security-Policy, kept here so it can be exercised.
 *
 * A CSP is uniquely easy to ship broken: nothing fails at build time, the unit
 * suite cannot see it, and the first report is a user whose editor will not
 * start. Serving it from `vite preview` means the browser end-to-end suites
 * run against the real policy before anyone else does. `vercel.json` carries
 * the same string for production.
 *
 * `wasm-unsafe-eval` is not an embarrassment to be explained away — it is what
 * esbuild-wasm needs in order to compile a project, which is the product.
 * `blob:` on workers and frames is Monaco's language services and the preview
 * sandbox. `'unsafe-inline'` appears for styles only, never for scripts.
 *
 * Dev is deliberately exempt: HMR needs inline scripts and eval, so a policy
 * there would be a different policy, which is worse than none.
 *
 * **Why it is reported and not enforced.** Enforced, this policy is clean
 * across every page of the application — measured, fourteen pages, zero
 * violations — and it breaks the preview. The preview frame is `srcdoc` in a
 * sandbox, and a local-scheme frame inherits its parent's policy, so
 * `script-src 'self'` blocks the inline `<script>` in the user's own HTML.
 * The first thing that stops working is running your project, which is the
 * product.
 *
 * Adding `'unsafe-inline'` to make it pass would leave a policy that no longer
 * stops the attack it exists for. The real fix is to serve previews from a
 * separate origin so they carry their own policy, and that is an
 * architectural change rather than a header. Until then this is collected
 * rather than imposed, and the reason is written down instead of the policy
 * quietly being weakened to look green.
 */
export const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://avatars.githubusercontent.com",
  "font-src 'self'",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "frame-src 'self' blob:",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://*.neon.tech https://api.github.com",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
  preview: {
    headers: {
      'Content-Security-Policy-Report-Only': CSP,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    },
  },
  build: {
    // Two chunks are deliberately large and lazily loaded: the Monaco core
    // (~3.7 MB) on the first editor mount, and its TypeScript language worker
    // (~5.8 MB) the first time a .ts/.tsx file is opened. Neither touches the
    // landing page, whose initial bundle is ~111 KB gzipped. The limit is set
    // above them so the warning still fires on an unintended regression.
    chunkSizeWarningLimit: 6000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Keep the editor core in its own chunk so a change anywhere else in
          // the app does not invalidate it in the browser cache.
          if (id.includes('node_modules/monaco-editor')) return 'monaco';
          if (id.includes('node_modules/@xterm')) return 'xterm';
          return undefined;
        },
      },
    },
  },
  optimizeDeps: {
    // lucide-react ships hundreds of tiny modules; pre-bundling them is slower
    // than letting the dev server serve them directly.
    exclude: ['lucide-react'],
  },
});
