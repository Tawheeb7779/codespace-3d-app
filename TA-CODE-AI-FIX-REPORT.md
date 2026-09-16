# TA CODE — hosted AI failure

Status: **fixed in source, unverified in production.** Four defects were confirmed
against the code and repaired; the production symptom itself is caused by a
deployment fault that no code change can reach.

---

## 1. Root cause

**The production hang is not a client defect. `ai-proxy` is deployed without its
server registration, so the Edge Function boots and never answers.**

Established earlier in this investigation, from production evidence:

| Observation | Meaning |
| --- | --- |
| `POST` hangs 150 s → `504 IDLE_TIMEOUT` | The gateway received nothing |
| `OPTIONS` hangs 20 s, zero bytes | `index.ts:296` returns `204` with **no awaits** — so `handler` never ran |
| Worker boots in 17–22 ms, then shuts down | Module evaluated; nothing listening |
| Dashboard `index.ts` is missing its last line | `if (!Deno.env.get('AI_PROXY_TEST')) Deno.serve(handler);` |
| `AI_PROXY_TEST` is not set in Supabase secrets | The guard is not the cause; the line is simply absent |

A file ending before `index.ts:423` defines `handler` and never registers it.
Every request then reaches the gateway's 150 s idle limit.

The client's 120 s deadline (`provider.ts:234`) is the **symptom**: the browser
gives up first because its deadline is shorter. It was not increased.

**The fix for the production failure is to deploy the committed source.** It is
correct and complete at `4d3363c` and verified below.

### What the code investigation did find

Three real client/proxy defects, each confirmed by a test that fails without its
fix. None causes the *first-message* production hang, but each is a genuine bug
on the same path.

**D1 — the deadline stopped at the headers.** `providerFetch` released the
timeout as soon as `fetch` settled, which is the response line, not the body.
`providerJson` then called `response.text()` with no deadline at all. A provider
that returned `200 OK` and stalled mid-body hung *forever* — no timeout, no
error, no cleanup. This is the one failure mode that produces exactly the
reported UI state, and it would have survived the deployment fix.

**D2 — assistant messages were nested.** `agent.ts` wrapped every provider's
`raw` in `{ role: 'assistant', content: … }`. Correct for Anthropic, whose `raw`
is a block array; wrong for OpenAI/Gemini, whose `raw` is already a whole
message. Reproduced exactly as reported:

```json
{ "role": "assistant", "content": { "role": "assistant", "content": "hello" } }
```

The worse half is `tool_calls`: buried one level down, the provider cannot see
it, so the following `role: "tool"` message answers a call that was never
declared — a 400 on **every tool continuation and every message after the
first**. Invisible on a first message, which is why it survived.

**D3 — loading state could never clear.** `aiStore.send` set `running: true`,
then built the request context (file store, git, editor, terminal) *outside* its
`try`. A throw from any of those stores escaped `send` entirely: the panel stayed
on "processing" with no message and no recovery but a reload.

**D4 — the proxy ignored caller cancellation.** `ai-proxy` passed no signal to
its Gemini fetch, so a browser that pressed Stop or closed its tab left the
worker waiting on a reply nobody would read, still spending tokens.

---

## 2. Changes made

Six files, +194 / −38.

### `src/lib/ai/provider.ts`
- Removed `providerFetch` (it released the deadline before the body was read).
- Added `wholeBody(attempt, signal, label)` — reads the body with the deadline
  still armed, releases in `finally`.
- Added `failureFrom(attempt, label)` — same ownership for error bodies.
- Renamed `streamFailure` → `readFailure`; it now serves both stream and whole
  body reads, so a stalled body reports `timeout` and a user abort reports
  `AbortError`, never each other.
- `callOpenAi`, `callAnthropic`, and both streaming whole-body fallbacks now use
  `providerRequest` + `wholeBody` / `failureFrom`.
- Added exported `assistantMessage(kind, raw)` — sibling to the existing
  `toolResultMessage`, shaping the model's own reply per provider.

**The header/body distinction is preserved.** `fetch` still settles on the
response line, so a healthy stream is never cut short by the deadline arriving —
only a body that stops arriving is.

### `src/lib/ai/agent.ts`
Both transcript appends (`:241`, `:245`) now call
`assistantMessage(config.kind, response.raw)` instead of wrapping unconditionally.

### `src/stores/aiStore.ts`
Context construction and transcript assembly moved inside the existing `try`, so
everything after `running: true` can reach the cleanup.

### `supabase/functions/_shared/http.ts`
`fetchWithin` takes an optional `caller` signal, relayed to its controller until
the headers land, with the listener removed in `finally`. A caller who
disconnected rethrows the original error; only our own deadline becomes
`UpstreamTimeout`.

### `supabase/functions/ai-proxy/index.ts`
Passes `request.signal` to the Gemini fetch. Metering is unchanged — the ledger
row is written when Google accepts, not when we forward.

### `supabase/functions/ai-proxy/index.test.ts`
Four cases for the abort relay.

### New test files
`src/lib/ai/transcript.test.ts`, `src/lib/ai/bodyDeadline.test.ts`,
`src/stores/aiSendCleanup.test.ts`.

**Not changed:** the 120 s deadline, the provider system, Supabase, Gemini, the
agent/tool loop, streaming, authentication, rate limits, error classification.
No secrets touched.

---

## 3. Why the fix works

**D1** — the deadline now belongs to the request until its body is consumed.
A stalled body aborts the controller, the read rejects, `readFailure` classifies
it by *which* signal fired, and `attempt.release()` runs in `finally` so no timer
survives. Previously nothing was armed to end that read.

**D2** — Anthropic's blocks still go under `content`; an OpenAI-compatible
message is passed through as the transcript entry it already is, with `role`
reasserted. `tool_calls` therefore stays where the provider reads it, so every
`tool` result answers a call the provider actually saw.

**D3** — a throw while building context now reaches the existing `catch`, which
already clears `running`, records the error kind, releases the project lock and
keeps the prompt for retry.

**D4** — the caller's signal reaches the upstream fetch during the header wait;
after headers it is detached, so cancellation cannot sever a healthy stream.

---

## 4. Tests

```
npm run verify          → PASS
  typecheck (tsc --noEmit -p tsconfig.app.json)   clean
  lint                                            0 errors, 2 warnings (pre-existing)
  audit:reconciliation / audit:contrast / audit:secrets   pass
  unit      Test Files 135 passed   Tests 2272 passed   (was 132 / 2234)
  build                                           ✓ 45.35s

npm run test:edge       → ok | 58 passed | 0 failed   (was 54)
```

**Failing tests: none.**

### Each new test proven to fail without its fix

Source reverted, tests kept:

| Suite | Without the fix |
| --- | --- |
| `bodyDeadline.test.ts` | **5 failed** — all by hanging until the runner killed them, which is the production symptom itself |
| `transcript.test.ts` | **4 failed** — `expected { role: 'assistant', …} to be 'first answer'` (the nested message), `expected undefined to be defined` (buried `tool_calls`), `expected false to be true` (tool result citing an undeclared call) |
| `aiSendCleanup.test.ts` | **6 failed** — the error escaped `send` entirely |

### Coverage against the requested matrix

| | Covered by |
| --- | --- |
| A first request | `bodyDeadline.test.ts` — "produces visible assistant text from accumulated deltas" |
| B timeout | `bodyDeadline.test.ts` — stalled body → `kind: 'timeout'`, body released |
| C streaming | deltas accumulate cumulatively; `seen.length > 1` |
| D completion | returns on `[DONE]` **and** on a bare `finish_reason`; `vi.getTimerCount() === 0` after success, whole-body reply, and failure |
| E transcript | `transcript.test.ts` — second request carries plain assistant text |
| F tools | `transcript.test.ts` — every `tool_call_id` matches a declared call |
| G cancellation | `AbortError`, never `ProviderError`; `aiSendCleanup.test.ts` for loading state |

---

## 5. Real runtime verification

**No real Gemini response was observed. The AI is not verified as working in
production.**

Network egress from this environment is blocked:

```
api.supabase.com                 → 000
awgdurlvfqxtdadpuzse.supabase.co → 000
ta-code-gray.vercel.app          → 000
```

What *was* run: the repository's browser end-to-end suite, in real Chromium,
against the real built application — the real agent loop, real tools, real SSE
parsing, real rendering — with the model scripted by `e2e/agent-provider.mjs`.

```
node e2e/agent-provider.mjs &   +   npx vite preview --port 5173
node e2e/agent.mjs              → 16 passed, 2 failed
                                   console errors: none
                                   page errors:    none
```

Passing steps include the whole pipeline under repair: *"the agent plans, reads,
edits and verifies"*, *"the edit really landed in the file"*, *"the task ends in
a completed state, not stuck running"*, *"cancelling stops the task"*, *"the UI
is usable again after a cancel"*.

**The 2 failures are pre-existing.** Verified by reverting the source changes,
rebuilding, and re-running: byte-identical result, *16 passed, 2 failed*, the
same two steps.

- **13** — a fix-loop scenario; the scripted provider ignores the transcript, so
  this suite cannot exercise D2 either way.
- **17** — `modelForKind` leaves `claude-sonnet-5` when switching to Gemini.
  A real bug, untouched here because it is unrelated to the hang and the brief
  said not to make speculative fixes.

This is real UI verification of the pipeline; it is **not** verification against
Gemini, Supabase Auth, or `ai-proxy`.

---

## 6. Remaining issues

1. **The production failure is still present.** It requires a deployment, not a
   code change.
2. **D2 is proven only by tests.** Its real effect — a valid second turn and a
   valid tool continuation against Google — needs a live request to confirm.
3. **E2E step 17** (`modelForKind`) is a genuine pre-existing bug, deliberately
   not fixed here.
4. **E2E step 13** is pre-existing and not diagnosed.
5. Two unbounded body reads remain by design, both *after* a response is in
   hand and neither on the hang path: `rest.ts:85` (guarded by `response.ok`)
   and `index.ts:131` (the request body, read after auth).

---

## 7. Deployment requirements

Nothing was deployed or pushed.

**Required — the Edge Function.** All three files together; `index.ts` alone
cannot resolve `../_shared/http.ts` or `../_shared/rest.ts`, and `index.ts` must
end at **423 lines** with `if (!Deno.env.get('AI_PROXY_TEST')) Deno.serve(handler);`
intact. Truncation on paste is what caused this.

```bash
npx supabase login
npx supabase functions deploy ai-proxy --use-api --project-ref awgdurlvfqxtdadpuzse
```

Verify, in order:

```bash
# Expect 204 immediately. If this hangs, the entrypoint is still missing.
curl -sS -i -X OPTIONS "$FN" -H "apikey: $ANON" -H "authorization: Bearer $ANON" --max-time 20

# Expect 401 in <2s (anon key is not a user token), or 503 within ~8s.
# Anything reaching 150s means the deploy did not take.
curl -sS -i -X POST "$FN" -H "apikey: $ANON" -H "authorization: Bearer $ANON" \
     -H "content-type: application/json" -d '{}' --max-time 30
```

**Required — the frontend**, to carry D1–D3. Redeploy `ta-code` from this branch.

**Separately — Google sign-in on the new Vercel project.** Supabase Auth →
URL Configuration still names the deleted `codespace-3d-app` project. Set Site
URL to `https://ta-code-gray.vercel.app` and add it to Redirect URLs. Also
`FORGE_APP_ORIGIN` (Edge Function secret) and the GitHub OAuth callback.

Once deployed, the check that actually settles this:

> Reply with exactly: TA CODE AI OK

then a **second** message (exercises D2), then a tool-using request (exercises
D2's `tool_calls` half).

---

## 8. Git state

```
branch        claude/forge-ide-build-ik8j7k
HEAD          4d3363c06189bf5c8d478ba2a9007b8c32c2e6f6
working tree  modified, uncommitted

 M src/lib/ai/agent.ts                       |   5 +-
 M src/lib/ai/provider.ts                    | 115 ++++++++++++-----
 M src/stores/aiStore.ts                     |  20 ++--
 M supabase/functions/_shared/http.ts        |  12 ++
 M supabase/functions/ai-proxy/index.test.ts |  76 ++++++++++
 M supabase/functions/ai-proxy/index.ts      |   4 +
?? src/lib/ai/bodyDeadline.test.ts
?? src/lib/ai/transcript.test.ts
?? src/stores/aiSendCleanup.test.ts
```

Not committed, not pushed, not deployed. `package.json` and `package-lock.json`
are untouched — `playwright` was installed with `--no-save` to run the browser
suite.
