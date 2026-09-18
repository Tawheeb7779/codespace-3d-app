# TA CODE — hosted AI, second root-cause investigation

**Conclusion: the current blocker is deployment, not source code. I made no code
changes, because the evidence does not support one.**

The AI fixes are correct and committed. Nothing has built them into the
deployed site.

---

## 1. User-visible symptom

Open deployed TA CODE → Assistant → send `hello` or `هلا` → UI enters its running
state → no answer → the request eventually times out or appears stuck.

---

## 2. Previous attempted fixes

| | Fix | Commit |
| --- | --- | --- |
| D1 | Deadline extended to cover the response body | `1282e0c` |
| D2 | Assistant transcript no longer nested | `1282e0c` |
| D3 | `aiStore.send` cleanup gap closed | `1282e0c` |
| D4 | Proxy honours caller cancellation | `1282e0c` |
| — | `ai-proxy` entrypoint / `Deno.serve` | `4d3363c` (Edge Function) |

All present in the branch. **`1282e0c` was pushed one commit ago.**

---

## 3. New investigation — what I actually checked

I did not assume the previous conclusion. Findings in order of importance.

### Finding 1 — `origin/main` is a different application

```
origin/main   3028bde   62 files
HEAD          1282e0c  472 files
main-only commits: 5    branch-only commits: 102
```

`main` contains the original **"CodeSpace 3D application"** — `src/components/
features/TeamChat.tsx`, `Dashboard.tsx`, `SceneViewport.tsx`. Checked
explicitly, `main` has:

- **no** `src/lib/ai/` — `provider.ts`, `agent.ts`, `hosted.ts` all **absent**
- **no** `src/stores/aiStore.ts`
- **no** `supabase/` directory at all — so no `ai-proxy`, no `_shared`
- **no** file mentioning assistant, Gemini, Anthropic or OpenAI

TA CODE exists **only** on `claude/forge-ide-build-ik8j7k`.

Vercel's default Production Branch is `main`. If the `ta-code` project was
created with that default, the deployed site is not TA CODE at all. **Which
branch that project builds is the single most important thing to check, and I
cannot see it from here.**

### Finding 2 — the stuck UI is not reachable from `1282e0c`

Traced every terminating path in the committed code:

| Situation | Code path | Outcome |
| --- | --- | --- |
| Signed out (no session) | `hosted.ts:57` returns null → `provider.ts:1212` | **Immediate** "Add a Gemini API key" |
| Signed in, proxy never answers | `provider.ts:287` deadline | Typed `timeout` at 120 s, `running: false` |
| Proxy answers then stalls mid-body | `wholeBody` (D1) | Typed `timeout`, body released |
| Context build throws | `aiStore.send` try (D3) | Error shown, lock released |

There is no path through `1282e0c` that leaves the panel running indefinitely.
Every branch ends in a visible error and clears loading. **A permanently stuck
UI is therefore evidence that the deployed bundle is older than `1282e0c`** —
which it almost certainly is, since that commit is one push old.

This is the direct answer to "why didn't the previous fixes work": they are not
running.

### Finding 3 — the Dashboard cannot express `../_shared/`

`ai-proxy/index.ts:47-48` imports `'../_shared/http.ts'` and
`'../_shared/rest.ts'` — paths that resolve **above** the function directory.
The CLI handles this because `supabase functions deploy` bundles the whole
`supabase/functions` tree as context.

The Dashboard function editor is rooted at the function folder. A sibling
`_shared/` directory cannot be created from it. If the manual upload placed
only `index.ts`, the imports cannot resolve and the worker cannot boot.

**Status: UNKNOWN.** I cannot see the Dashboard. This needs confirming.

### Finding 4 — `verify_jwt` and the browser preflight, untested

`supabase/config.toml` is **absent**, so `verify_jwt` defaults to `true` for
every function.

The browser's request carries `authorization`, `apikey` and
`content-type: application/json`, so it is preceded by a CORS preflight —
and **browsers never send `Authorization` on a preflight.** We have direct
evidence the gateway rejects auth-less requests:

```
401  sb-error-code: UNAUTHORIZED_NO_AUTH_HEADER
```

Every `OPTIONS` test so far was run with `-H "apikey: …" -H "authorization: …"`.
**A browser-shaped preflight has never been tested.** The function's own
handler answers `OPTIONS` at `index.ts:296`, but that is irrelevant if the
gateway refuses before the worker is reached.

**Control available:** the GitHub integration calls
`supabase.functions.invoke('github-proxy')` (`gateway.ts:103`), which sends the
same header set and triggers the same preflight. **If GitHub features work in
production, preflight is fine and this hypothesis is dead.**

**Status: UNKNOWN** — but cheap to settle (test below).

### Finding 5 — ruled out with evidence

**Tool schemas.** Dumped the real 23 tool definitions the browser sends
(9,260 bytes). Schema keys are exactly:

```
type, properties, required, description, enum
```

No `additionalProperties`, `$schema`, `$ref`, `format`, `oneOf`/`anyOf`/`allOf`,
`default`. That is precisely the subset Gemini's OpenAI-compatible layer
accepts. **Not the cause.**

**Gemini endpoint.** Reachable from here and behaving normally:

```
POST https://generativelanguage.googleapis.com/v1beta/openai/chat/completions
→ 400 in 0.499s  {"error":{"message":"Please pass a valid API key"}}
```

Gemini answers a bad key in half a second. It does not hang. **Not the cause.**

**Current source health.**

```
tsc --noEmit        0 errors
AI + store tests    59 files, 955 tests passed
edge tests          58 passed, 0 failed
```

### Finding 6 — nothing identifies the deployed build

```
grep VITE_COMMIT|__COMMIT|VERCEL_GIT|buildInfo|APP_VERSION  →  no matches
```

The bundle carries no commit marker. This is why the investigation keeps going
in circles: there is no way to tell which source produced the running site.

---

## 4–5. Failure matrix

| Stage | Expected | Evidence | Status |
| --- | --- | --- | --- |
| UI submit | request starts | user reports running state | **PASS** |
| `aiStore.send` | agent called | running state is set at `aiStore.ts:630` | **PASS** |
| agent → provider | `complete()` called | code path verified | PASS (source) |
| provider → HTTP | POST to `…/functions/v1/ai-proxy` | `hosted.ts:52`, `openAiUrl` | PASS (source) |
| **browser preflight** | 204 + CORS headers | **never tested browser-shaped** | **UNKNOWN** |
| Supabase gateway | routes to worker | 401/504 seen on manual curls | **UNKNOWN now** |
| `_shared` resolution | imports resolve | Dashboard may not support it | **UNKNOWN** |
| `ai-proxy` handler | runs | last confirmed state: never ran | **UNKNOWN** |
| Auth (`verifyUser`) | session accepted | not reached in any test | **UNKNOWN** |
| Rate limit | under allowance | not reached | **UNKNOWN** |
| Gemini request | 200 + SSE | never observed | **UNKNOWN** |
| Response parse | deltas → text | 955 tests pass locally | PASS (source) |
| `running: false` | loading clears | every path terminates in source | PASS (source) |
| UI shows answer | assistant text | **user reports none** | **FAIL** |
| **Deployed frontend = `1282e0c`** | fixes present | `main` has no AI code; commit is 1 push old | **FAIL (probable)** |

No stage is marked PASS on production evidence, because I have none.

---

## 6. Actual current root cause

**The fixes are not deployed.** Two compounding deployment faults:

1. **The frontend.** `main` — Vercel's default production branch — is a
   different application with no AI code whatsoever. TA CODE exists only on
   `claude/forge-ide-build-ik8j7k`, and `1282e0c` landed one push ago. The
   deployed bundle predates D1/D2/D3.

2. **The Edge Function.** `ai-proxy` imports `../_shared/*.ts`, which the
   Dashboard's function-rooted editor probably cannot express.

Supporting proof for (1): no execution path in `1282e0c` can leave the UI
running forever. The observed symptom is only producible by older code.

---

## 7. Why the previous fix did not solve it

It was never executed. `4d3363c` and `1282e0c` are on GitHub; nothing has built
either into the running site. The earlier report said exactly this under
"Deployment requirements" — that step has not happened.

---

## 8–9. Files changed

**None.** No code change is warranted. The source at `1282e0c` typechecks
clean, passes 955 AI/store tests and 58 edge tests, and contains no path that
produces the reported symptom. Changing it now would be inventing a fix for a
fault that is not in the code.

---

## 10. Tests executed

```
npm run typecheck                        0 errors
npx vitest run src/lib/ai src/stores     59 files, 955 tests passed, 0 failed
npm run test:edge                        58 passed, 0 failed
tool-schema dump (23 tools)              only type/properties/required/description/enum
live Gemini probe                        400 in 0.499s — endpoint healthy
```

---

## 11. Production verification result

**NOT VERIFIED. I could not reach production.**

```
ta-code-gray.vercel.app            → 000  (egress proxy denies CONNECT)
awgdurlvfqxtdadpuzse.supabase.co   → 000
api.supabase.com                   → 000
generativelanguage.googleapis.com  → 404  (reachable; root path has no handler)
```

No production request was made. I am not claiming the AI works.

---

## 12. Remaining external dependencies

1. Which branch the Vercel `ta-code` project builds — **unknown to me**
2. Which commit the deployed bundle came from — **no marker exists**
3. Whether the Dashboard deployed `_shared/` — **unknown to me**
4. Whether the gateway passes a browser preflight — **untested**
5. Supabase Auth URL configuration (Site URL still named the deleted project)

---

## 13. Deployment steps required

### Step 1 — settle the three unknowns first (5 minutes, no secrets)

**A. Vercel production branch.** Project `ta-code` → Settings → Git → Production
Branch. If it says `main`, that is decisive: `main` has no AI code. Set it to
`claude/forge-ide-build-ik8j7k` and redeploy. Then confirm the deployment's
commit reads `1282e0c`.

**B. Browser-shaped preflight** — no auth headers, exactly as a browser sends:

```bash
curl -sS -i -X OPTIONS \
  "https://awgdurlvfqxtdadpuzse.supabase.co/functions/v1/ai-proxy" \
  -H "Origin: https://ta-code-gray.vercel.app" \
  -H "Access-Control-Request-Method: POST" \
  -H "Access-Control-Request-Headers: authorization,content-type,apikey" \
  --max-time 20
```

- `204` + `access-control-allow-origin` → preflight fine.
- `401 UNAUTHORIZED_NO_AUTH_HEADER` → **real second root cause.** The fix is a
  `supabase/config.toml` setting `verify_jwt = false` for `ai-proxy` only. This
  does **not** weaken authentication: `rest.ts:64` `verifyUser` still validates
  the token against `/auth/v1/user` and rejects anything without a real user.
  It moves the check from the gateway into the function, which is stricter.
  Tell me the result and I will make that change.
- Faster control: **does the GitHub integration work in production?** It uses
  the same header set through `functions.invoke`. If it works, preflight is fine.

**C. Dashboard `_shared`.** Open the `ai-proxy` function editor and check
whether `_shared/http.ts` and `_shared/rest.ts` exist as files. If the editor
cannot create them above the function root, the Dashboard cannot deploy this
function at all — use the CLI.

### Step 2 — deploy the Edge Function (CLI, not Dashboard)

```bash
git checkout claude/forge-ide-build-ik8j7k && git pull
git rev-parse HEAD        # 1282e0cecb2d3bcfa56503461595966d1765a558
npx supabase login
npx supabase functions deploy ai-proxy --use-api --project-ref awgdurlvfqxtdadpuzse
```

Verify:

```bash
# Expect 401 in <2s (anon key is not a user token), or 503 within ~8s.
# 150s means the entrypoint is still missing.
curl -sS -i -X POST "$FN" -H "apikey: $ANON" -H "authorization: Bearer $ANON" \
     -H "content-type: application/json" -d '{}' --max-time 30
```

### Step 3 — deploy the frontend from the correct branch

Redeploy `ta-code` from `claude/forge-ide-build-ik8j7k` at `1282e0c`.

### Step 4 — Supabase Auth URLs

Site URL and Redirect URLs still name the deleted `codespace-3d-app` project.
Set both to `https://ta-code-gray.vercel.app`. Also `FORGE_APP_ORIGIN`.

### Step 5 — then reproduce

`hello`, then a second message, then `هلا`, then after a fresh reload. Record
where each stops. Only then is there evidence to act on.

---

## Recommended follow-up (not done — needs your approval)

The deepest problem this investigation exposed is that **nothing identifies the
deployed build.** Four rounds have been spent guessing what is running.

A build-time commit stamp — `__APP_COMMIT__` injected by `vite.config.ts` from
`VERCEL_GIT_COMMIT_SHA`, surfaced in the status bar or an existing diagnostics
panel — would end that permanently. It touches no AI logic and no security.

I have not made this change, because you asked me not to invent code fixes when
the blocker is deployment. Say the word and I will.

---

## Git state

```
branch        claude/forge-ide-build-ik8j7k
HEAD          1282e0cecb2d3bcfa56503461595966d1765a558
working tree  clean apart from this report
```

Nothing committed, pushed, deployed, reset, or discarded.
