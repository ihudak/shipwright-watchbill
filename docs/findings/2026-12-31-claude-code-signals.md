# What Claude Code tells about a session

Findings for *To try out first* in [the design](../superpowers/specs/2026-12-31-watchbill-design.md).
Tried with Claude Code 2.1.358 on Linux, outside any container. *Documented* means that it was read
in the documentation and not tried. The steps still to try are in
[the probe's README](../../tools/probe/README.md).

The pages cited:

- hooks: <https://code.claude.com/docs/en/hooks>
- agent view: <https://code.claude.com/docs/en/agent-view>
- interactive mode: <https://code.claude.com/docs/en/interactive-mode>
- the `.claude` folder: <https://code.claude.com/docs/en/claude-directory>

## 1. Does each container of a group list only its own sessions?

**Answer:** open. It needs two running containers.

**Evidence:**

- Documented: `claude agents --json` lists the sessions with a running process. "If you share
  `~/.claude` between several machines or containers, a running session can be missing" (agent view).
  The reason given: Claude Code cannot tell from its session files whether a session in another
  container is running (the `.claude` folder).
- The documentation of AI-Containers says that each container of a group gets its own `TMPDIR`, a
  folder under `/var/tmp`, in the agent's shell. A `docker exec` shell that cannot write there keeps
  `/tmp`, as do root and the start-up steps (AI-Containers, `docs/groups.md`).

**What it changes for the reporter:**

- A session may be missing from its own container's list, not only show up in a foreign one. The
  probe has to watch for both. A session missing from the list must not turn red at once.
- A lock in the temporary folder is per container only as long as every starter has the same
  `TMPDIR`. Hooks and the status line of a session should; a start by hand may not.

## 2. What do `status` and `waitingFor` say for a question, a permission, and a usage limit?

**Answer:** documented for the question and the permission, not yet tried. Open for the usage limit.

**Evidence:**

- Seen: this session, while it worked, was `kind` `interactive`, `status` `busy`, with a `pid` and no
  `state` and no `waitingFor`.
- Documented (agent view): `status` is `busy`, `waiting`, or `idle`. `waitingFor` is there when
  `status` is `waiting`: `permission prompt` for an approval, `input needed` for a question from
  Claude or from an MCP server, `sandbox request`, `worker request`, or `dialog open`.
- Documented (interactive mode): at a claude.ai usage limit, Claude Code waits and continues by
  itself only in an interactive session signed in with a claude.ai subscription, with
  `autoContinueAtUsageLimit` on (the default), and a reset at most 24 hours away.
- Documented (interactive mode): where the reset is further away (a weekly limit) or the setting is
  off, a menu of options opens, and the session waits only if the person picks that there. The same
  for an Opus or Sonnet limit while a model of another family runs.
- Documented (interactive mode): background sessions and `-p` runs are not offered a wait, and
  neither are API keys, cloud providers, and usage-based billing. Remote Control sessions and the
  teammate sessions of an agent team do not wait by themselves either: a person at that terminal can
  start the wait.
- Open: what `status` and `waitingFor` show during the wait, and at that menu (`dialog open` is a
  guess).
- Documented (hooks): `permission_prompt` of the `Notification` hook comes only after about six
  seconds, and in a terminal only while nobody types. `PermissionRequest` runs at once, but not for a
  sandboxed command's network request.

**What it changes for the reporter:**

- `claude agents --json` is enough for *Needs you*. No hook is needed for it.
- The reason shown is one of five fixed phrases, never the question itself.
- A usage limit cannot be read from `status`, as far as is known. It needs the `StopFailure` marker
  (below). What a session reads that waits for the reset or shows the menu is to be seen.

## 3. Does a reporter that a hook starts outlive the hook and the session?

**Answer:** yes on Linux, with a synchronous and with an `async` hook. Open on macOS, in a container,
and for a closed terminal window.

**Evidence:**

- Tried: `claude -p` with a settings file of its own, without the user settings. Two `SessionStart`
  hooks, one of them `"async": true`, each started a Python process with
  `subprocess.Popen(..., start_new_session=True)` and all three standard streams on the null device.
- Both processes wrote a line every second, and were still writing 64 seconds after `claude` had
  ended. Each led a session of its own, and its parent was then `systemd`.
- A second run of `claude -p` started both hooks again. Each new process found the lock file of the
  first (`flock`, in the temporary folder) and left at once. The first two went on. They were then
  stopped by their process ids.
- The hooks had no `TMPDIR` there, so the folder was `/tmp`.
- Documented (hooks): in `-p` mode Claude Code kills an `async` hook that still runs at the end, and
  says: "If your hook's work must outlive a `claude -p` session, start a fully detached process from
  it". A hook that is not `async` and leaves its output open takes up to 10 seconds to finish.

**What it changes for the reporter:**

- A hook can start it, `async` or not. It must be detached and must not keep the hook's output.
- A lock held with `flock` is enough to keep it single. The system frees it when the process dies, so
  no stale lock stays behind.
- `SessionStart` also runs on resume, `/clear`, compaction, and fork (hooks), so a second start is
  the normal case.
- `SessionEnd` hooks have 1.5 seconds by default. A `timeout` of a hook in a settings file raises
  that, up to 60 seconds, and `CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS` overrides it. A hook that a
  plugin brings cannot raise it (hooks). The reporter's hooks come with a plugin, so the marker for a
  closed session must be quick.

## 4. Which load values does a container see, on Linux and on a Mac?

**Answer:** open.

**Evidence:** on a Linux host the probe reads CPU from `/proc/stat`, memory from `/proc/meminfo`, and
the disk of the home folder. The disk value matched `df`. Nothing was tried in a container. The Mac
part of the probe is tested with sample output only, and has never run on a Mac.

**What it changes for the reporter:** nothing yet.

## 5. Has a running background session a process, and which `state` words does it show?

**Answer:** partly. A background entry without a process was seen. A running one was not tried.

**Evidence:**

- Seen: `claude agents --json` (without `--all`) listed one background session with `state`
  `blocked`, and no `pid` and no `status`.
- Documented (agent view): `state` is `working`, `blocked`, `done`, `failed`, or `stopped`. `pid` and
  `status` are there while the process is alive. The list holds the sessions with a process, and
  those `working` or `blocked` without one; `--all` adds the completed ones.
- Documented (agent view): the process stays while the session works, shows a prompt, or is attached.
  Finished or waiting for the next message and not attached for an hour or more, it may be stopped.

**What it changes for the reporter:**

- It must leave out entries without a `pid` itself: Claude Code lists some. This is what the design
  wants.
- A finished background session drops off the wall when its process is stopped, after an hour or
  more. It does not need `--all`.
- `state` and `status` differ: `working` with `idle` is possible (a wait between steps of a loop).
  For background sessions the design's colors follow `state`.

## Which errors end a turn (`StopFailure`)?

**Answer:** documented (hooks). The usage limit is `rate_limit`.

The kinds, in the field `error`: `rate_limit`, `authentication_failed`, `oauth_org_not_allowed`,
`account_on_hold`, `billing_error`, `invalid_request`, `model_not_found`, `server_error` (also for an
overloaded response), `max_output_tokens`, `cloud_credential_error`, and `unknown`.

**Evidence:**

- `StopFailure` runs instead of `Stop` when an API error ends the turn. Its output and exit code are
  ignored. Its input also has `error_details` and `last_assistant_message`, the error text (hooks).
- After a usage limit, Claude Code may continue by itself at the reset, under the conditions of
  question 2. The continuation is a prompt
  that passes the `UserPromptSubmit` hook (interactive mode). The `Notification` types
  `quota_auto_resume_fired`, `quota_auto_resume_stale`, and `quota_auto_resume_disabled` tell how
  the wait ended (hooks).
- Not said in either page: whether `StopFailure` runs when such a wait begins.

**What it changes for the reporter:**

- The marker keeps the `error` word, which says why a session is *Stopped*. The error text is not
  needed and is not sent.
- "No prompt came since" also covers the automatic continuation, since it passes `UserPromptSubmit`.

## Open, with no step yet

- Whether a detached start survives on macOS, in a container, and when the terminal window is closed.
- A finished background session whose process Claude Code stopped must not be read as a crash. Whether
  `SessionEnd` runs in that case is not known.
