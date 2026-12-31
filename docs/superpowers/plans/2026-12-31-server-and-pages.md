# Watchbill Server and Pages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Watchbill server that a person can install with Docker, sign in to, and fill with reports, showing all live views, with a simulator that stands in for the reporter.

**Architecture:** One Node process serves a JSON API and the built web pages, and keeps the present state in one SQLite file. Reports come in with API keys and are checked against one shared contract; every answer about sessions goes through one access module. The browser gets a "something changed" event and fetches the wall again.

**Tech Stack:** Node.js 24 running TypeScript directly (type stripping, no server build), Fastify 5, TypeBox, `node:sqlite`, openid-client 6, React 19 with Vite 8, Vitest 5, Playwright, Docker.

**Spec:** [`docs/superpowers/specs/2026-12-31-watchbill-design.md`](../specs/2026-12-31-watchbill-design.md) and its [`mockups/`](../specs/mockups/).

This is the first of two plans for stage 1. The second covers the `shipwright` repository: the reporter, the project identity in SPECS, and the Epic check in the commands. It builds on the contract of Task 2 and the findings of Task 1, and is written once Task 1 is done.

## Global Constraints

- Node.js `>=24.15.0`. The server uses only TypeScript syntax that Node can strip (`erasableSyntaxOnly: true`), with `.ts` in import paths.
- No native npm module, so that one Docker image builds for `linux/amd64` and `linux/arm64`.
- The repository is public: no real client, project, or machine name in code, tests, examples, or documentation. Use the invented ones of the mockups (Lantern, Orchard, Bookstore, Ana, Marko).
- All text from a report or a person is data. It is shown as text and never as HTML; `dangerouslySetInnerHTML` is not used.
- A state is never shown by color alone: each has its sign and its word. Light and dark both work.
- Colors: good `#0aac23`, warning `#fbb315`, critical `#dc3c3d`, done `#2f7de1`.
- Times are ISO 8601 in UTC in the contract and milliseconds in the database. The server's own clock decides about silence.
- Every function that depends on the time takes `now: number`; tests never wait.
- Test-first, one commit per task at least, each commit message ending with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.
- Work on branch `feat/server`, made from `design/watchbill-v1`. Pushing and pull requests only when the owner asks.

## Review Focus

1. **A machine whose clock is wrong** reports a `since` in the future: the page shows 0 minutes and sorts normally, never a negative time (Task 11).
2. **Odd text in a session name** (HTML, 5,000 characters, control characters, emoji): it is cut to 200 characters, freed of control characters, and shown as text (Task 7 and Task 12).
3. **The same session from two reporters**, after a restart or from two containers that share a home: one tile, belonging to the later report (Task 7).
4. **The server restarts:** nothing turns grey before the reporters had two minutes to report again (Task 9).
5. **One container of a machine goes silent while the host still reports:** only that container's sessions turn grey, and the machine's card stays live (Task 9).

## File Structure

```
contract/report.ts            the report and the Epic check: schemas and types, the one home of both
contract/load.ts              thresholds and verdict of a machine's load
contract/report.schema.json   written from report.ts, for the Python side's tests
contract/examples/*.json      everything.json, work.json, bye.json
server/main.ts                reads the settings, opens the database, starts listening
server/config.ts              environment variables to Config
server/app.ts                 buildApp(): Fastify with all routes
server/db.ts                  opens SQLite, creates and upgrades the tables
server/secrets.ts             random tokens, hashes, passwords
server/people.ts              people, invitations, resets
server/signin.ts              cookies, setup, password sign-in, who is asking
server/oidc.ts                Google and Microsoft
server/keys.ts                API keys
server/intake.ts              applyReport(): a report into the tables
server/projects.ts            joining, approval, removal, merging
server/access.ts              the only place that decides who sees what
server/wall.ts                the wall as one viewer may see it; the clean-up
server/epiccheck.ts           who else is on an Epic
server/events.ts              "changed" events to browsers
server/cli.ts                 reset-admin-password
web/index.html, web/main.tsx, web/api.ts, web/theme.css
web/model/*.ts                pure functions: placing, sorting, times
web/pages/*.tsx               Setup, SignIn, Wall, People, Keys, Projects, Profile
web/views/*.tsx               GridAndList, Paper, NeedsMe, ByProject, Team, SessionTile, SessionPanel, MachineLoad
tools/simulate.ts             25 sessions on 4 machines, changing
tools/probe/probe.py          Task 1
test/                         mirrors the above; test/helpers.ts
```

---

### Task 1: Find out what Claude Code tells about a session

The design's section *To try out first*. The result decides details of the second plan, not of this one, so Tasks 2 to 15 need not wait for the steps that need the owner.

**Files:**
- Create: `tools/probe/probe.py`, `tools/probe/README.md`, `docs/findings/2026-12-31-claude-code-signals.md`

**Interfaces:**
- Produces: `python3 tools/probe/probe.py --out <file> [--seconds N]`, which every 2 seconds appends one JSON line whenever something changed: `{"t": ISO time, "agents": <output of claude agents --json, only pid, kind, status, state, waitingFor, sessionId>, "cpu": %, "mem": %, "disk": %}`. No names and no folders, since the findings are published.

- [ ] **Step 1:** Write `probe.py` with Python's standard library alone, for Linux and macOS.
- [ ] **Step 2:** Run it for 20 seconds beside this session. Expected: at least one line whose entry for this session has `status` `busy`.
- [ ] **Step 3:** In a scratch folder with its own settings file, start `claude -p "say hi"` with a `SessionStart` hook that starts a detached process (`subprocess.Popen(..., start_new_session=True)`) writing a line every second. Expected in the findings: whether it still writes 60 seconds after the session ended. Stop it by its process id afterwards.
- [ ] **Step 4 (needs the owner):** With the probe running, the owner lets one session ask a multiple-choice question, one ask for a permission, and one run a background session. Record `status`, `state`, and `waitingFor` of each.
- [ ] **Step 5 (needs the owner):** The owner runs the probe in two running containers of one AI-Containers group at once, and in a container on a Mac beside the Mac itself. Record whether each lists only its own sessions, and whose load it sees.
- [ ] **Step 6:** From Claude Code's hook reference, record the error kinds that `StopFailure` gives, among them that of a usage limit.
- [ ] **Step 7:** Write the findings: one heading per question of the design, the answer, the evidence, and what it changes. Mark what could not be tried. Commit.

---

### Task 2: The project and the contract

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore` (`node_modules`, `dist`, `data`, `.superpowers`), `contract/report.ts`, `contract/load.ts`, `contract/examples/everything.json`, `work.json`, `bye.json`, `tools/write-schema.ts`, `contract/report.schema.json`
- Test: `test/contract/report.test.ts`, `test/contract/load.test.ts`

**Interfaces:**
- Produces from `contract/report.ts`: the TypeBox schemas `Report`, `ReportAnswer`, `EpicCheck`, `EpicCheckAnswer` with types of the same names, all with `additionalProperties: false`:

```ts
type State = 'working' | 'needs-you' | 'done' | 'stopped'
type Report = {
  v: 1
  reporter: { id: string; seq: number; version: string; scope: 'everything' | 'work'; bye?: true }
  gitName?: string
  machine?: {                                   // scope 'everything' only
    name: string; os: string; arch: string; cores: number; memoryBytes: number
    load?: { cpu: number; memory: number; disk: number; seenFrom: 'host' | 'vm'; sessionsMemoryBytes?: number }
    container?: { name: string; version?: string; mode?: string; cpus?: number; memoryBytes?: number }
  }
  projects: ProjectRef[]
  sessions: ReportedSession[]
  ended: { id: string; how: 'closed' | 'crashed'; at: string }[]   // repeated for 10 minutes
}
type ProjectRef = { id: string; name: string; key?: string; approval?: 'admin'; was?: string; address?: string; servers?: string[] }
  // id: from project.yml, or 'addr:' + sha256 of the address where there is none yet (scope 'everything' only)
  // address, servers (all that this project is reported to): scope 'everything' only
type ReportedSession = {
  id: string; kind: 'interactive' | 'background'; state: State; reason?: string
  since: string; startedAt: string; summary: string
  project?: string                              // a ProjectRef id
  epic?: { key: string; title?: string }
  command?: { name: string; works: boolean; startedAt: string; endedAt?: string }
  place?: { screen: number; desktop: number; order: string }        // scope 'everything' only, as is details
  details?: Details
}
type Details = {
  folder?: string; addedFolders?: string[]; branch?: string; worktree?: string
  linesAdded?: number; linesRemoved?: number; uncommittedAdded?: number; uncommittedRemoved?: number
  contextPercent?: number; contextWindow?: number; tokensIn?: number; tokensOut?: number; costUsd?: number
  model?: string; effort?: string; thinking?: boolean; agent?: string; account?: string; plan?: string
  limits?: { name: string; percent: number; resetsAt?: string; note?: string }[]
  claudeVersion?: string; shipwrightVersion?: string; name?: string; runningMs?: number
}
type ProjectStatus = 'member' | 'pending' | 'removed'
type ReportAnswer = { ok: true; stale?: true; projects: { id: string; status: ProjectStatus }[] }
type EpicCheck = { v: 1; project: ProjectRef; key: string; sessionId: string }
type EpicCheckAnswer = { status: ProjectStatus; others: {
  person: string; you: boolean; command: string; kind: 'running' | 'open' | 'silent'
  since: string; lastSeen: string; machine?: string }[] }
```

- Produces from `contract/load.ts`: `level(kind: 'cpu' | 'memory' | 'disk', percent: number): 'good' | 'warn' | 'crit'` and `verdict(m: { load?: Load; memoryBytes: number; sessions: number }): { level: 'good' | 'warn' | 'crit' | 'unknown'; text: string }`.

- [ ] **Step 1:** Create the project with `"type": "module"`, `"engines": {"node": ">=24.15.0"}`, `"license": "MIT"`, and the scripts `dev`, `build` (Vite), `start` (`node server/main.ts`), `test` (`vitest run`), `check` (`tsc --noEmit`), `contract` (writes the schema), `simulate`, `e2e`. Install the packages of the tech stack; commit the lock file.
- [ ] **Step 2: Write the failing tests.**

```ts
for (const f of ['everything', 'work', 'bye']) test(`${f}.json fits the contract`, () => expect(Value.Check(Report, example(f))).toBe(true))
test('a work report with a machine, a place, details, an address, or servers does not fit', () => {
  for (const extra of [{ machine }, { sessions: [{ ...s, place }] }, { sessions: [{ ...s, details: {} }] }, { projects: [{ ...p, address: 'x' }] }, { projects: [{ ...p, servers: ['https://home.example.com'] }] }])
    expect(isAllowed({ ...example('work'), ...extra })).toBe(false)
})
test('the schema file is what report.ts gives', () => expect(schemaFile()).toEqual(writtenSchema()))
test('levels', () => {
  expect([74, 75, 89, 90].map(p => level('cpu', p))).toEqual(['good', 'warn', 'warn', 'crit'])
  expect([79, 80, 94, 95].map(p => level('disk', p))).toEqual(['good', 'warn', 'warn', 'crit'])
})
test('verdicts', () => {
  expect(verdict(m({ cpu: 91, memory: 40, disk: 10 })).text).toBe('Overloaded: move something')
  expect(verdict(m({ cpu: 20, memory: 83, disk: 10 })).text).toBe('Full: add nothing')
  expect(verdict(m({ cpu: 20, memory: 50, disk: 10 }, { gb: 64, sessions: 4, sessionsGb: 32 })).text).toBe('Room for 2 more')
  expect(verdict(m({ cpu: 20, memory: 38, disk: 84 })).text).toBe('Room for more, disk filling up')
  expect(verdict({ memoryBytes: 1, sessions: 0 }).text).toBe('Load not known')
})
```

- [ ] **Step 3:** Run `npm test`. Expected: FAIL, modules not found.
- [ ] **Step 4:** Implement. `isAllowed(report): boolean` in `report.ts` is the schema check plus the rule that scope `work` carries no `machine`, `place`, `details`, `address`, or `servers`. The number in the verdict is `floor((0.75 * memoryBytes - used) / (sessionsMemoryBytes / sessions))`: 0 gives `Full: add nothing`, more than 5 or not computable gives `Room for more`.
- [ ] **Step 5:** Run `npm test && npm run check`. Expected: PASS. Commit.

---

### Task 3: The database

**Files:**
- Create: `server/db.ts`, `server/secrets.ts`
- Test: `test/server/db.test.ts`, `test/server/secrets.test.ts`, `test/helpers.ts`

**Interfaces:**
- Produces: `openDb(file: string): Db` (`Db = DatabaseSync`; `':memory:'` in tests), `tx<T>(db: Db, work: () => T): T`; from `secrets.ts` `newToken(prefix: string): string` (prefix + 32 random bytes, base64url), `hashToken(t: string): string` (SHA-256, hex), `hashPassword(p: string): Promise<string>`, `checkPassword(p: string, stored: string): Promise<boolean>` (scrypt, N = 2^17, r = 8, p = 1, 16-byte salt, compared in constant time).
- Tables, with `STRICT`, foreign keys on, and WAL:

```sql
person(id TEXT PRIMARY KEY, email TEXT UNIQUE COLLATE NOCASE, name TEXT, picture TEXT, git_name TEXT, admin INTEGER, password TEXT, view TEXT, created INTEGER)
identity(issuer TEXT, subject TEXT, person TEXT REFERENCES person ON DELETE CASCADE, PRIMARY KEY(issuer, subject))
signin(token TEXT PRIMARY KEY, person TEXT REFERENCES person ON DELETE CASCADE, expires INTEGER)
invitation(token TEXT PRIMARY KEY, kind TEXT CHECK(kind IN ('invite','reset')), email TEXT, name TEXT, person TEXT, expires INTEGER, used INTEGER)
api_key(id TEXT PRIMARY KEY, person TEXT REFERENCES person ON DELETE CASCADE, name TEXT, hash TEXT UNIQUE, created INTEGER, last_used INTEGER, revoked INTEGER)
project(id TEXT PRIMARY KEY, name TEXT, key_hash TEXT, approval TEXT, created INTEGER)
member(project TEXT REFERENCES project ON DELETE CASCADE, person TEXT REFERENCES person ON DELETE CASCADE, status TEXT CHECK(status IN ('member','pending','removed')), key_hash TEXT, servers TEXT, PRIMARY KEY(project, person))   -- key_hash: of the key this person reported last
reporter(id TEXT, person TEXT REFERENCES person ON DELETE CASCADE, seq INTEGER, machine TEXT, machine_json TEXT, last_seen INTEGER, bye INTEGER, PRIMARY KEY(person, id))
session(id TEXT, person TEXT REFERENCES person ON DELETE CASCADE, reporter TEXT, project TEXT, state TEXT, reason TEXT, since INTEGER, started INTEGER, crashed INTEGER, dismissed INTEGER, body_json TEXT, PRIMARY KEY(person, id))
setting(name TEXT PRIMARY KEY, value TEXT)
```

- [ ] **Step 1: Failing tests:** opening twice keeps the data and `user_version` is 1; a file from a newer version (`user_version` 99) makes `openDb` throw `This database is from a newer Watchbill`; deleting a person deletes their keys, sign-ins, and sessions; `tx` rolls back on a throw; `newToken('wbk_')` matches `/^wbk_[\w-]{43}$/` and differs each time; a password checks true, another false, and a damaged stored value false without a throw.
- [ ] **Step 2:** Run `npm test -- server`. Expected: FAIL.
- [ ] **Step 3:** Implement. Upgrades are a list of SQL texts, applied in one transaction each by `PRAGMA user_version`.
- [ ] **Step 4:** Run again. Expected: PASS. Commit.

---

### Task 4: First start and signing in

**Files:**
- Create: `server/config.ts`, `server/app.ts`, `server/main.ts`, `server/people.ts`, `server/signin.ts`
- Test: `test/server/config.test.ts`, `test/server/signin.test.ts`

**Interfaces:**
- Produces: `readConfig(env: NodeJS.ProcessEnv): Config`; `buildApp(o: { db: Db; config: Config; now?: () => number; log?: (line: string) => void }): FastifyInstance`; `requirePerson(req): Person` and `requireAdmin(req): Person`, which answer 401 and 403; in `test/helpers.ts` `startApp(o?)` and `signedIn(app, who)`.
- `Config`: `PUBLIC_URL` (required), `PORT` (8080), `DATA_DIR` (`/data`), `TRUST_PROXY` (off), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT`.
- Routes: `GET /api/v1/start` → `{ setup: boolean; google: boolean; microsoft: boolean }`; `POST /api/v1/setup` `{ code, name, email, password, team: boolean }`; `POST /api/v1/signin` `{ email, password }`; `POST /api/v1/signout`; `GET /api/v1/me`; `PUT /api/v1/me` `{ name?, picture?, gitName?, view? }`.

- [ ] **Step 1: Failing tests.**

```ts
test('the first start prints a setup code, and setup works once', async () => {
  const { app, lines } = await startApp()
  const code = lines.join('\n').match(/Setup code: ([A-Z2-9]{4}-[A-Z2-9]{4})/)![1]
  expect((await post(app, '/api/v1/setup', { ...ana, code: 'AAAA-AAAA' })).statusCode).toBe(403)
  expect((await post(app, '/api/v1/setup', { ...ana, code })).statusCode).toBe(200)
  expect((await post(app, '/api/v1/setup', { ...ana, code })).statusCode).toBe(409)
})
```

  Also: with an admin in the database no code is printed; a password under 12 characters gives 400; a wrong password and an unknown address give the same 401 body, and both compute one password hash; the 11th sign-in within a minute from one address gives 429; the cookie is `HttpOnly`, `SameSite=Lax`, and `Secure` exactly when `PUBLIC_URL` is https; a changing request whose `Origin` is another site gives 403; signing out ends that sign-in and no other; `readConfig({})` throws `PUBLIC_URL is missing`; Google with an id and no secret throws and names the missing variable.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. A sign-in lasts 30 days and is renewed by use. Every answer carries `Content-Security-Policy: default-src 'self'; img-src 'self' https: data:; frame-ancestors 'none'`. The code has no letters or digits that look alike and changes with each start until it is used.
- [ ] **Step 4:** Run. Expected: PASS. Commit.

---

### Task 5: People and invitations

**Files:**
- Modify: `server/people.ts`, `server/app.ts`
- Create: `server/cli.ts`
- Test: `test/server/people.test.ts`

**Interfaces:**
- Produces: `acceptInvitation(db, token, by: { password: string } | { issuer: string; subject: string; email: string }, name: string | undefined, now): Person`, used by Task 6 too.
- Routes, for admins: `GET /api/v1/people`; `POST /api/v1/invitations` `{ email, name? }` → `{ link }`; `DELETE /api/v1/invitations/:id`; `POST /api/v1/people/:id/reset` → `{ link }`; `PATCH /api/v1/people/:id` `{ admin }`; `DELETE /api/v1/people/:id`; `PUT /api/v1/settings` `{ team?: boolean; greyDays?: number }`. For everybody: `GET /api/v1/invitations/:token` → `{ kind, email, name? }`; `POST /api/v1/invitations/:token` `{ name?, password }`.

- [ ] **Step 1: Failing tests:** an invitation link works once and for 7 days, a reset link once and for 1 day, and each gives 410 afterwards; a reset ends all sign-ins of that person; inviting an address that is there already gives 409; the last admin can neither be removed nor lose the role (409); a person who is no admin gets 403 on each admin route; with `team: false`, inviting gives 409 and those who are in stay in; `greyDays` takes 1 to 30; `node server/cli.ts reset-admin-password` prints a working reset link for the first admin.
- [ ] **Step 2:** Run (FAIL), implement, run (PASS), commit. The table keeps only the hash of a link's token, so a link is shown once; `:id` of an invitation is that hash.

---

### Task 6: Google and Microsoft

**Files:**
- Create: `server/oidc.ts`
- Test: `test/server/oidc.test.ts`, against `oidc-provider` on localhost

**Interfaces:**
- Consumes: `acceptInvitation` (Task 5).
- Routes: `GET /api/v1/oidc/:provider/start?invitation=<token>`; `GET /api/v1/oidc/:provider/callback`; `DELETE /api/v1/me/identities/:provider`.

- [ ] **Step 1: Failing tests:** with an invitation and the same address, the account is tied and the person is in; with another address the page says `This invitation is for ana@example.com`, and nothing is tied; without an invitation, a tied account signs in even after its address changed; an account that nobody tied gives 403, also when its address equals a person's; a signed-in person can tie an account in their profile; a callback with a wrong or missing state gives 400; the last way to sign in cannot be removed (409).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement with openid-client: `discovery(server, clientId, clientSecret)`, `randomPKCECodeVerifier`, `calculatePKCECodeChallenge`, `buildAuthorizationUrl`, `authorizationCodeGrant(config, currentUrl, { pkceCodeVerifier, expectedState })`, always with a state. Verifier, state, and invitation stand in a cookie that lives 10 minutes. An identity is `iss` and `sub`, never the address: Microsoft says of `email` "Never use it for authorization". `MICROSOFT_TENANT` is required with the client id and is a tenant's id or `consumers`; `common` and `organizations` make the start fail with an explanation, since their issuer is a template that this version does not handle.
- [ ] **Step 4:** Run. Expected: PASS. Commit.

---

### Task 7: API keys and reports

**Files:**
- Create: `server/keys.ts`, `server/intake.ts`
- Modify: `server/app.ts`
- Test: `test/server/keys.test.ts`, `test/server/intake.test.ts`

**Interfaces:**
- Consumes: `Report`, `isAllowed` (Task 2). `contract/report.ts` exports `Load`, `Place`, `Epic`, `Command`, and `Details` as named types too.
- Produces: `applyReport(db: Db, person: string, report: Report, now: number): ReportAnswer`; `personOfKey(db, bearer: string | undefined, now): string | null`; `clean(text: string, max?: number): string` (no control characters, cut to 200).
- Routes: `GET /api/v1/keys`; `POST /api/v1/keys` `{ name }` → `{ id, key }`; `DELETE /api/v1/keys/:id`; `POST /api/v1/report` with `Authorization: Bearer wbk_…`.
- Until Task 8, `resolveProject` in `projects.ts` returns `member` for every project.

- [ ] **Step 1: Failing tests for keys:** the key is shown once and stands nowhere in the database file; a revoked, an unknown, and a missing key give 401; a key opens no other route than `report` and `epic-check` (401 on `/api/v1/me`); a sign-in cookie does not open `report`; one person cannot see or revoke another's key.
- [ ] **Step 2: Failing tests for reports.**

```ts
test('a report is the whole truth of its reporter', () => {
  applyReport(db, ana, report({ seq: 1, sessions: [s('a'), s('b')] }), t0)
  applyReport(db, ana, report({ seq: 2, sessions: [s('b')] }), t0 + 5_000)
  expect(ids(db)).toEqual(['b'])
})
test('a crash stays, a closed session goes', () => {
  applyReport(db, ana, report({ seq: 1, sessions: [s('a'), s('b')] }), t0)
  applyReport(db, ana, report({ seq: 2, sessions: [], ended: [{ id: 'a', how: 'crashed', at }, { id: 'b', how: 'closed', at }] }), t0)
  expect(row(db, 'a')).toMatchObject({ state: 'stopped', reason: 'ended unexpectedly', crashed: t0 })
  expect(row(db, 'b')).toBeUndefined()
})
test('an older report changes nothing', () => {
  applyReport(db, ana, report({ seq: 5, sessions: [s('a')] }), t0)
  expect(applyReport(db, ana, report({ seq: 4, sessions: [] }), t0)).toMatchObject({ stale: true })
  expect(ids(db)).toEqual(['a'])
})
test('a session moves to the reporter that reported it last', () => {
  applyReport(db, ana, report({ reporter: 'r1', seq: 1, sessions: [s('a')] }), t0)
  applyReport(db, ana, report({ reporter: 'r2', seq: 1, sessions: [s('a')] }), t0 + 1)
  applyReport(db, ana, report({ reporter: 'r1', seq: 2, sessions: [] }), t0 + 2)
  expect(row(db, 'a').reporter).toBe('r2')
})
```

  Also: `gitName` fills an empty `git_name` of the person and never changes one that is there; `ended` repeated in later reports moves neither `crashed` nor brings back a dismissed one; `bye` removes the reporter's sessions except crashed ones and keeps the machine's last load; the same session id of two people is two sessions; a report that `isAllowed` refuses gives 400 and changes nothing; more than 200 sessions or 1 MB give 400 or 413; a summary of `<b>x</b>\u0007` + 5,000 letters is stored without the control character and 200 long, with its `<b>` as text; more than 120 reports a minute with one key give 429 with `Retry-After`.
- [ ] **Step 3:** Run (FAIL), implement in one transaction per report, run (PASS), commit.

---

### Task 8: Projects and who may see them

**Files:**
- Create: `server/projects.ts`, `server/access.ts`
- Modify: `server/intake.ts`, `server/app.ts`
- Test: `test/server/projects.test.ts`, `test/server/access.test.ts`

**Interfaces:**
- Produces: `resolveProject(db, person: string, ref: ProjectRef, now): ProjectStatus`; from `access.ts` `visibleProjects(db, viewer: string): Set<string>` and `maySee(db, viewer: string, session: { person: string; project: string | null }): 'all' | 'work' | 'none'`.
- Routes: `GET /api/v1/projects` (those the viewer sees, with people and their status for admins); for admins `PUT /api/v1/projects/:id/people/:person` `{ status: 'member' | 'removed' }`, `PATCH /api/v1/projects/:id` `{ approval?: 'admin' | null; acceptKeyOf?: string }`, `DELETE /api/v1/projects/:id`.

- [ ] **Step 1: Failing tests for joining:**

| Before | Report with | Then |
|---|---|---|
| Unknown project | key K | Project exists, person is `member` |
| Unknown project | `approval: 'admin'` | Project exists, person is `pending`; an admin of the server is `member` |
| Known with key K | key K | `member` |
| Known with key K | another key, or none | `pending`, with the hash of the reported key kept in `member.key_hash` |
| Person is `member` | another key | stays `member`, and the project's key does not change |
| Person is `removed` | key K | stays `removed` |
| Known without approval | `approval: 'admin'` from a member | the project does not change: only an admin changes it |
| `addr:x` known to this person | id P with `was: 'addr:x'` | this person's sessions move to P, and `addr:x` goes when nobody has sessions in it |

  `addr:` projects are private to each person: two people with the same address never see each other through one. `acceptKeyOf` makes the named pending person's `member.key_hash` the project's, and that person a member. The key does not match where the two hashes differ. The servers a person reports a project to are shown to that person alone.
- [ ] **Step 2: Failing tests for seeing.** `maySee` gives `all` for one's own session; `work` for another's session in a project where the viewer is `member` and the owner is `member`; `work` for an admin on every project with an identity, sessions of pending people left out; `none` for everything else, which includes every session without a project or in an `addr:` project, for admins too.
- [ ] **Step 3:** Run (FAIL), implement, run (PASS), commit.

---

### Task 9: The wall

**Files:**
- Create: `server/wall.ts`, `server/events.ts`
- Modify: `server/app.ts`, `server/main.ts`
- Test: `test/server/wall.test.ts`, `test/server/privacy.test.ts`

**Interfaces:**
- Consumes: `maySee` (Task 8), `verdict` (Task 2).
- Produces, also as types for the pages:

```ts
type ShownState = State | 'no-signal'
type Wall = { now: string; machines: WallMachine[]; sessions: WallSession[]; projects: { id: string; name: string; servers?: string[] }[] }   // servers: the viewer's own
type WallMachine = { id: string; name: string; os: string; cores: number; memoryBytes: number; load?: Load; loadAt?: string
  verdict: { level: string; text: string }; signal: 'live' | 'silent' | 'no-sessions'; lastSeen: string }
type WallSession = { id: string; person: { id: string; name: string; picture?: string }; mine: boolean
  state: ShownState; reason?: string; since: string; startedAt: string; lastSeen: string; summary: string
  project?: string; epic?: Epic; command?: Command
  machine?: string; container?: string; place?: Place; details?: Details; canDismiss: boolean }   // these five only when mine
readWall(db: Db, viewer: string, now: number, startedAt: number): Wall
cleanUp(db: Db, now: number): boolean        // true when something went
```

- Routes: `GET /api/v1/wall`; `GET /api/v1/events` (server-sent events: `event: change`, at most one a second for each browser, a comment line every 25 seconds); `POST /api/v1/sessions/:id/dismiss`.

- [ ] **Step 1: Failing tests for time:** 120 seconds after a reporter's last word its sessions are as reported, after 121 they are `no-signal` with `since` its last word; not before 120 seconds after `startedAt` of the server; a crashed session stays `stopped` while its reporter is silent; `cleanUp` removes a crashed session after 24 hours and a silent one after `greyDays` (3 by default) days; a dismissed grey session comes back with its reporter's next report; a dismissed crashed one does not; a working session cannot be dismissed (409).
- [ ] **Step 2: Failing tests for machines:** reporters of one person with the same machine name, in any case, are one machine, and two people's are two; the load is the newest one seen from `host`, else the newest from `vm`; `sessionsMemoryBytes` and sessions are added up over the live reporters; with one container silent and the host live, the machine is `live` and only the container's sessions are `no-signal`; after `bye` of all it is `no-sessions`, keeps its load and `loadAt`, and goes after `greyDays`.
- [ ] **Step 3: Failing tests for privacy,** the design's test that is not optional. Fill the database with Ana's report of scope `everything` whose every string field is a marker of its own (`MARK-folder`, `MARK-account`, …). As Marko, a member of the project, the JSON text of `/api/v1/wall` contains exactly the markers of summary, reason, Epic key and title, command, and project name, and Ana's name; the address of Ana's own server is among what must not be there. As a pending, a removed, and an unrelated person it contains none. As an admin it contains what Marko sees. The same for `/api/v1/projects` and, from Task 10, `/api/v1/epic-check`.
- [ ] **Step 4:** Run (FAIL), implement, run (PASS), commit. `main.ts` calls `cleanUp` once a minute; a session that turns grey sends a change event then too.

---

### Task 10: Who else is on this Epic

**Files:**
- Create: `server/epiccheck.ts`
- Modify: `server/app.ts`
- Test: `test/server/epiccheck.test.ts`, `test/server/privacy.test.ts`

**Interfaces:**
- Produces: `whoElse(db: Db, person: string, check: EpicCheck, now: number, startedAt: number): EpicCheckAnswer`; route `POST /api/v1/epic-check` with an API key.

- [ ] **Step 1: Failing tests:** a check for a project that this person never reported joins it by the rules of Task 8 first; the asking session itself is never in the answer; a colleague's running command is `running`, one with `endedAt` is `open`, a silent one is `silent`; one's own session on another machine has `you: true` and its machine's name, a colleague's never has a machine; a command with `works: false` is left out; `ORCH-010-03` and `ORCH-010` do not meet, and `orch-010-03` equals `ORCH-010-03`; a crashed session is left out; a pending person gets `{ status: 'pending', others: <their own sessions only> }`; the order is running, open, silent, the newest first; 200 sessions answer in under 50 ms.
- [ ] **Step 2:** Run (FAIL), implement, run (PASS), commit.

---

### Task 11: What the pages work out

**Files:**
- Create: `web/model/place.ts`, `web/model/next.ts`, `web/model/time.ts`, `web/model/clash.ts`
- Test: `test/web/model.test.ts`

**Interfaces:**
- Produces:
  - `layOut(machines: WallMachine[], sessions: WallSession[]): { columns: { screen: number; desktop: number; width: number }[]; rows: { machine: WallMachine; desktops: WallSession[][]; loose: WallSession[] }[] }`. `columns` holds every screen and desktop in use on any machine and those between, by screen and then desktop; `width` is the largest number of sessions there, 1.1 at least.
  - `goHereNext(sessions: WallSession[]): WallSession[]`, `ago(since: string, now: string): string`, `clashes(sessions: WallSession[]): { epic: string; project: string; people: { name: string; command: string }[] }[]`.

- [ ] **Step 1: Failing tests.**

```ts
test('the rest of the name only sorts', () => {
  const l = layOut([m], [at(1, 1, 'P10 x'), at(1, 1, 'P2 y'), at(1, 1, 'P1 b'), at(1, 1, 'P1 a'), at(1, 1, '')])
  expect(orders(l.rows[0].desktops[0])).toEqual(['', 'P1 a', 'P1 b', 'P2 y', 'P10 x'])
})
test('the same name twice: the session that started first comes first', () => expect(startsOf(layOut([m], [late, early]))).toEqual([early.startedAt, late.startedAt]))
test('no places at all: no columns, everything loose, by start', () => expect(layOut([m], [s2, s1])).toMatchObject({ columns: [], rows: [{ loose: [s1, s2] }] }))
test('go here next', () => expect(goHereNext(all).map(s => s.id)).toEqual(['needs-26m', 'needs-3m', 'stopped-37m', 'done-1h', 'done-15m']))
test('times', () => expect([ago(at(-30), now), ago(at(-720), now), ago(at(-7_200), now), ago(at(-200_000), now), ago(at(+500), now)]).toEqual(['0m', '12m', '2h', '2d', '0m']))
```

  Also: `goHereNext` holds no working, grey, or other people's session; a clash is two different people whose commands work on the same Epic and have not ended; one person with two sessions on it is one too, named once; two machines with different desktops share the columns; a machine without sessions still has its row.
- [ ] **Step 2:** Run (FAIL), implement (natural sort with `Intl.Collator('en', { numeric: true, sensitivity: 'base' })`), run (PASS), commit.

---

### Task 12: The live views

**Files:**
- Create: `web/index.html`, `web/main.tsx`, `web/api.ts`, `web/theme.css`, `web/pages/Wall.tsx`, everything in `web/views/`, `vite.config.ts`
- Modify: `server/app.ts` (serves `dist`, and `index.html` for every path outside `/api`)
- Test: `test/web/views.test.tsx`

**Interfaces:**
- Consumes: `Wall` (Task 9), Task 11, `mockups/live-views.html` for layout, wording, and signs.
- Produces: `useWall(): { wall?: Wall; offline: boolean }`, which fetches on every `change` event, and every 15 seconds while the event stream is down.

- [ ] **Step 1: Failing tests,** each rendering a view with the same fixed wall: the grid shows a machine's verdict and percentages and its sessions in the order of `layOut`; with places on some machines, the others show *not placed* or no desktops, as in the design's table; each of the five states shows its sign and its word or its accessible name; a click and the Enter key open the panel, and Escape closes it and gives the focus back; the panel shows every field of `Details` that is there, and none that is not; a colleague's session has no machine and no details; two people on one Epic show `Two people on ORCH-010-03: you (fix) and Ana (design)`; the summary `<img src=x onerror=alert(1)>` appears as that text and makes no `img`; the chosen view is saved with `PUT /api/v1/me` and opens next time; a person without sessions sees how to connect a machine; while the server is away, a line says so and the last wall stays.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement the views *Grid and list* (default), *Paper drawing*, *Who needs me first*, *By project*, and *Team*. With more than one screen, the desktop headings stand under a heading for each screen. Below 1,000 pixels the list stands under the grid and the grid scrolls sideways.
- [ ] **Step 4:** Run `npm test && npm run build`. Expected: PASS, and `dist/index.html` exists. Commit.

---

### Task 13: Setup, sign-in, and settings pages

**Files:**
- Create: `web/pages/Setup.tsx`, `SignIn.tsx`, `Invitation.tsx`, `People.tsx`, `Keys.tsx`, `Projects.tsx`, `Profile.tsx`
- Test: `test/web/pages.test.tsx`

**Interfaces:**
- Consumes: the routes of Tasks 4 to 8; `mockups/project-state-and-setup.html`, page *First-time setup*.

- [ ] **Step 1: Failing tests:** an empty server opens Setup whatever the path; an error of the server appears beside its field and keeps what was typed; a new key is shown once with the line `watchbill connect <PUBLIC_URL>` and `Run this in a terminal, not in Claude`; a link for an invitation has a copy button and says that the server sends no mail; Google and Microsoft show *on* or *not set up* with a link to the documentation; Projects shows an admin who is waiting, and whether the key did not match, with *Let in* and *Refuse*; removing a person asks first and names them; a person who is no admin sees neither People nor the admin's part of Projects.
- [ ] **Step 2:** Run (FAIL), implement, run (PASS), commit.

---

### Task 14: The simulator and one run through everything

**Files:**
- Create: `tools/simulate.ts`, `e2e/wall.spec.ts`, `playwright.config.ts`
- Test: `e2e/wall.spec.ts`

**Interfaces:**
- Produces: `npm run simulate -- --server <url> --key <key> [--names all|some|none] [--every <seconds>] [--once]`: the 25 sessions on 4 machines of the mockup, as four reporters, changing states; stopping it with Ctrl-C sends no goodbye, so that the grey state can be seen.

- [ ] **Step 1: Write the failing run:** start the server on a free port with an empty folder; read the setup code from its output; set up; make a key; run the simulator once; see 25 sessions on the wall; switch through all views; open and close a panel; run it with one state changed and see the page change without a reload. A second person, invited, whose reporter sends a `work` report for Orchard, sees Orchard's sessions and no costs.
- [ ] **Step 2:** Run `npm run e2e` (FAIL), write the simulator, run (PASS). Take screenshots of the default view in light and dark at 1600 and 1000 pixels, look at them beside the mockup, and mend what is cut off or overlaps. Commit.

---

### Task 15: Installing it

**Files:**
- Create: `Dockerfile`, `.dockerignore`, `compose.yaml`, `compose.https.yaml` (with Caddy), `README.md`, `docs/install.md`, `docs/sign-in-google.md`, `docs/sign-in-microsoft.md`, `docs/backup-and-update.md`, `docs/what-is-sent.md`, `docs/api.md`, `.github/workflows/ci.yml`, `.github/workflows/image.yml`
- Test: `test/docker.sh`

**Interfaces:**
- Produces: an image on `node:24-alpine` that runs as a user without rights, writes only to `/data`, and has a health check on `GET /api/v1/start`.

- [ ] **Step 1: Write `test/docker.sh`,** which builds the image, starts it with a named volume and a read-only root file system, waits for healthy, sets up, restarts the container, and signs in again with the same password. It removes only the container, volume, and image that it made. Run it. Expected: FAIL, no Dockerfile.
- [ ] **Step 2:** Write the Dockerfile and the compose files. Run it. Expected: PASS.
- [ ] **Step 3:** Write the documentation. `what-is-sent.md` is the design's table *Which server gets what*, field by field against `contract/report.ts`; a test fails when a field of the contract is missing there. `backup-and-update.md` uses `VACUUM INTO`, since copying the file of a running server can give a damaged one. The Microsoft page says which tenant to enter and that several tenants at once are not possible yet.
- [ ] **Step 4:** `ci.yml` runs `check`, `test`, `build`, `e2e`, and `test/docker.sh` on each pull request, with `permissions: contents: read`. `image.yml` builds for both processors and publishes to the GitHub registry only on a tag `v*`. Actions are pinned by commit.
- [ ] **Step 5:** Run everything once more: `npm run check && npm test && npm run build && npm run e2e && bash test/docker.sh`. Expected: PASS. Commit.
