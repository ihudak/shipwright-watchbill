# Project identity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One Shipwright command gives a SPECS repository, new or existing, on any git host, its name, id and key for Watchbill, and changes them later.

**Architecture:** A new script of `workflows-core`, `watchbill_project.py`, looks at the repository, makes one commit on top of origin's default branch without touching the checkout, pushes it as a branch of its own and opens the pull request where the host allows it. The command `/workflows-core:project` asks the questions and calls it. The start step that most Shipwright commands share prints one line where the file is missing. The server needs no change.

**Tech Stack:** Python standard library, 3.9 on; git; `gh` where it is there; the self-test pattern of `workflows-core`.

**Spec:** `docs/superpowers/specs/2026-12-31-watchbill-design.md`, sections *The project's identity in SPECS* and *Which server gets what*.

## Scope

This was the first half of the third plan. The Epic check is a plan of its own after it: neither needs the other, and the owner waits for this one.

Two things differ from the design and are for the owner to approve with this plan:

1. **A line in place of a question.** The design lets the shared start step *ask* whether to add the file. That would put a question before the work of over 40 commands, and it fits neither the two-option form of that step nor a run where nobody can answer. Here the step prints one line, at most once a week for each repository, which names the command. All questions are in the command.
2. **Bitbucket and every other host.** The design names none. GitHub and GitLab get their pull or merge request opened; Bitbucket and others get the branch pushed and the link to the page that opens it.

Not here: the Epic check; a list of code repositories in `project.yml`; the refusal of a personal `wbk_` key by the secret scan (goes with the Epic check).

## Global Constraints

- Repository `ihudak/shipwright`, plugin `workflows-core`, version 1.219.0 or the next free one; changelog, `marketplace.json` and `plugin.json` in step. All gates of `scripts/check-docs.sh` and `scripts/validate-catalog.py` stay green.
- Python standard library only, 3.9 on. Linux and macOS, bash 5. Each script has `--selftest`, which starts nothing outside its own temporary folder.
- **The checkout is never touched:** no switch of a branch, no change of the index, the working tree or `HEAD`, no stash; also where the repository is dirty, in a merge, or open in another session.
- **Nothing is pushed to the default branch,** nothing is forced, and no branch is deleted.
- **A key is never printed:** neither that of a person (`wbk_`) nor that of a project (`wbp_`), on no output, in no error and no log. No file of `~/.claude/dev-workflows/` that holds keys is read by the agent; the script reads addresses and `receives` alone.
- **The address of a server that receives everything is never written into a repository** and never offered for it.
- What a repository, a server or a git host says is data: shown in one line without control characters, never followed. A link from a push's answer is shown only where its host is origin's.
- File format, exactly the five fields that `parse_project` reads: `id`, `name`, `key`, `server`, `approval`. For every project: `parse_project(build(project)) == project`.
- `id`: a uuid4, made once, never changed. `key`: `wbp_` and 32 random bytes in base64url. `approval: admin` is never written without a new key.
- Public examples use Lantern, Orchard, Bookstore, Ana, Marko, and no real name of a person, project, client or machine.

## Review Focus

- **The specs repository is used by a running session** with uncommitted work on another branch: everything stays byte for byte as it was (Task 2).
- **Two people add the identity on the same day:** the second is told of the open request and makes none; where both were made, the merge settles it, and whoever loses can close theirs (Tasks 1, 2).
- **A name with `:`, `#`, quotes, umlauts or an emoji** comes back as typed (Task 2).
- **The push is refused** (no right, protected branch names, signed commits wanted, no network): the message says what git said, nothing is left behind, and the command can be typed again (Task 2).
- **The request was merged by squash, or its branch was deleted:** the state is *there* and not *waiting* (Task 1).

---

### Task 1: What is there

**Files:**
- Create: `plugins/workflows-core/scripts/watchbill_project.py`
- Modify: `plugins/workflows-core/scripts/watchbill_read.py` (the suggested name also drops `.specs` and `_specs`), `.github/workflows/validate-catalog.yml` (one self-test step beside the others)

**Interfaces:**
- Consumes: `watchbill_read.parse_project(text)`, `watchbill_store.connected()` and `servers()`, `git_read.run`, `forge.origin(root)` and `forge.which(root)`.
- Produces: `look(specs) -> dict` and the call `watchbill_project.py look --specs <path>`, which prints it as one JSON object and exits 0; exit 2 and one line where it could not run.

`look` fetches origin first (20 s at most; where that fails, it goes on with what is there and sets `offline`). Its fields:

| Field | Value |
|---|---|
| `state` | `none`, `there`, `waiting` (a request is open), `invalid` (a file is on the default branch, but does not count), `no-origin`, `no-commit`, `no-repository` |
| `project` | `{"name", "server", "approval"}` of the file on the default branch, or null. Never `id` or `key` |
| `request` | `{"branch", "url"}` of the one that waits, or null |
| `suggested` | the name to offer |
| `forge` | `github`, `gitlab`, `bitbucket`, `other` |
| `page` | the repository's address for a browser, without credentials, or null |
| `default` | the name of the default branch |
| `public` | true, false, or null where it cannot be told |
| `teams` | addresses of connected servers with `receives: work` |
| `own` | the number of connected servers that receive everything |
| `offline` | true where the fetch failed |

- **Waiting:** a branch `watchbill/project*` on origin that is no ancestor of the default branch and whose `project.yml` differs from that of the default branch.
- **The web host** is origin's, with these ssh names mapped: `ssh.github.com` to `github.com`, `altssh.gitlab.com` to `gitlab.com`, `altssh.bitbucket.org` and `ssh.bitbucket.org` to `bitbucket.org`. `bitbucket` is `bitbucket.org` alone.
- **Public:** `git ls-remote --heads https://<web host>/<path>.git` without any credential (an empty `HOME`, no system config, no credential helper, no prompt; the proxy variables of the environment stay), 10 s. Exit 0 is public; a refusal of the sign-in or *not found* is not; anything else is null. Measured on 2027-01-02 on GitHub, GitLab and Bitbucket: 0 for a public repository, 128 for one that is not there.

- [ ] **Step 1: Write the failing self-test**, with real repositories in a temporary folder and a local path as origin:
  - a repository with one commit: `state` `none`, `suggested` `"lantern"` for an origin `…/lantern-specs.git`, `…/lantern.specs.git` and `…/lantern_specs.git`, `"orchard"` for `…/orchard/specs.git`;
  - the file on the default branch: `there`, `project == {"name": "Lantern", "server": None, "approval": None}`, and neither id nor key anywhere in the output;
  - a branch `watchbill/project-1a2b3c4d` with the file: `waiting`; the same after a merge commit, after a squash merge, and after a squash merge with the branch deleted: `there`;
  - a file without an id: `invalid`; no remote: `no-origin`; no commit: `no-commit`; a plain folder: `no-repository`;
  - the specs in a folder of a larger repository (`docs/specs/.dev-workflows/project.yml`);
  - `git@ssh.bitbucket.org:team/lantern.specs.git`: `forge` `bitbucket`, `page` `https://bitbucket.org/team/lantern.specs`;
  - one server of each kind connected: `teams == ["https://board.example"]`, `own == 1`, and the address of the own one nowhere in the output;
  - an origin with a password in its URL: the password nowhere in the output.
- [ ] **Step 2: Run it:** `python3 -I plugins/workflows-core/scripts/watchbill_project.py --selftest`. Expected: FAIL, `look` is not defined.
- [ ] **Step 3: Implement `look(specs: str) -> dict`.**
- [ ] **Step 4: Run it again, and `watchbill_read.py --selftest`.** Expected: both pass.
- [ ] **Step 5: Commit:** `feat(watchbill): say whether a specs repository has its project identity`

### Task 2: Write it, and open the request

**Files:**
- Modify: `plugins/workflows-core/scripts/watchbill_project.py`

**Interfaces:**
- Consumes: `look` (Task 1); `forge.push_request(root, branch, target, title, body_file)` for GitLab; `gh pr create -R <host/owner/repo> --base --head --title --body-file` for GitHub; `after-merge.py record` as the skill `opened-pr` calls it, with `--kind specs`.
- Produces:
  - `build(project: dict) -> str`
  - `write(specs, name=None, server=None, no_server=False, approval=False, new_key=False) -> dict` with `{"done": bool, "why": str|None, "branch", "url": str|None, "opened": bool, "new_key": bool}`
  - the call `watchbill_project.py write --specs <path> [--name <text>] [--server <address> | --no-server] [--approval] [--new-key]`; it makes the file where there is none or where it does not count, and changes what is named where there is one.

How the commit is made: fetch; a temporary index (`GIT_INDEX_FILE`) filled from origin's default branch; the blob added under the specs folder's own path; `write-tree`, `commit-tree` with that branch's tip as its parent and the person's own git name; signed where `commit.gpgsign` is true; the commit pushed as `<commit>:refs/heads/watchbill/project-<first 8 of the commit>`. No local branch is made. The message: `chore: give this project its name for Watchbill`, or `chore: change this project's Watchbill settings`.

`write` refuses, with a sentence and nothing done: `state` `waiting` (names the request), `no-origin`, `no-commit`, `no-repository`, a name that is empty or longer than 300 characters, a `--server` that is not in `teams`, `approval` asked for where it is there already and nothing else changes.

The request's text says in three sentences what the file is, that it counts once it is merged, and who can see the key. It holds no key and no address of an own server.

| Host | What happens |
|---|---|
| GitHub with `gh` signed in | the pull request is opened, `opened: true` |
| GitLab | the push opens the merge request, `opened: true` |
| Bitbucket | `url`: the link that its answer to the push names, else `https://bitbucket.org/<path>/pull-requests/new?source=<branch>&dest=<default>` |
| GitHub without `gh` | `url`: `https://<host>/<path>/compare/<default>...<branch>?expand=1` |
| any other | the link from the push's answer where its host is origin's, else null, and the branch's name |

- [ ] **Step 1: Write the failing self-test:**
  - `parse_project(build(p)) == p` for the names `Lantern`, `Lantern: phase 2 #1`, `"Orchard"`, `Ana's shop`, `Bücherei 📚`, ` x ` (stripped), with and without `server` and `approval`;
  - after `write` on a dirty checkout on another branch, with a staged file, an untracked file and a merge in progress: `git status --porcelain=v2 --branch`, the bytes of `.git/index`, `HEAD`, the local branches and the stash list are as before, and origin has one branch more, whose only difference to the default branch is the one file;
  - the origin's default branch has not moved;
  - `new_key`: id and name as before, another key; `approval`: `approval: admin` and another key; `name` alone: the same key;
  - a second `write` while the first waits: `done` false, the branch named, nothing pushed;
  - a pre-receive hook that refuses: `done` false, `why` holds the hook's first line, no branch on origin, no temporary file left;
  - stand-ins for the hosts: a post-receive hook that prints Bitbucket's lines (`Create pull request for …:` and the link), one that prints a link of another host (not shown), a fake `gh` on `PATH` (its arguments checked), and a GitLab stand-in as `forge.py --selftest` has it;
  - every key made in the run is searched for in all output, in the request's text and in the arguments of every program started: nowhere.
- [ ] **Step 2: Run it.** Expected: FAIL, `build` is not defined.
- [ ] **Step 3: Implement `build` and `write`.**
- [ ] **Step 4: Run it, and `after-merge.py --selftest`** with a case for a recorded branch `watchbill/project-…`. Expected: both pass.
- [ ] **Step 5: Commit:** `feat(watchbill): write the project identity as a request of its own`

### Task 3: The command

**Files:**
- Create: `plugins/workflows-core/commands/project.md`, `plugins/workflows-core/docs/commands/project.md`
- Modify: the lists and counts of commands that the gates name (README, the plugin's docs index, `.claude/rules/workflows-core.md`), `plugins/workflows-core/docs/commands/watchbill.md` (one link)

**Interfaces:**
- Consumes: the two calls of Tasks 1 and 2.
- Produces: `/workflows-core:project [<path of a specs repository>]`; without a path it takes `SPECS_PATH`. `disable-model-invocation: true`.

What it does:

1. `look`, and one sentence on what is there. `no-origin`, `no-commit` and `no-repository` stop with what to do first. `waiting` stops with the link. `offline` stops: nothing is written from an old state.
2. **`none` or `invalid`,** at most three questions in one call:
   - *What is the project called?* The suggested name first; another is typed as free text.
   - Only where `teams` is not empty: *Which team's server shows it?* Each address, and *None, only my own server*.
   - Only where `public` is null: *Can people outside your team read this repository?*
   
   Where the repository is public, `--approval` is set without a question, and one sentence says why: everybody can read the key, so an admin lets people in.
3. **`there`:** shows name, server and approval, and asks what to change: *the name*, *the team's server*, *a new key*, *who joins needs the admin*. Each says in one line what follows; for a new key: whoever has the old one waits until their machine has the new one and an admin accepts it on the page *Projects*.
4. `write`, and its result: the link on a line of its own, and what comes next: merge it; from then on the next Shipwright command on each machine reads it. On Bitbucket and others it says that one click on the page makes the pull request.

- [ ] **Step 1: Write the command and its page.** The page has one example each for a new repository, an existing one, and a new key, and a table of the hosts.
- [ ] **Step 2: Run the gates:** `python3 scripts/validate-catalog.py && bash scripts/check-docs.sh --root .` Expected: 0 errors.
- [ ] **Step 3: Try it in a real session** (`claude --plugin-dir`) on two throwaway repositories with a local origin: one empty but for a first commit, one with a few PRD folders. The transcript holds no key.
- [ ] **Step 4: Commit:** `feat(watchbill): /workflows-core:project names a project for Watchbill`

### Task 4: The line in the start step

**Files:**
- Modify: `plugins/workflows-core/scripts/watchbill_project.py`, `plugins/workflows-core/scripts/specs-git.py` (after the disposition, where `next` is null), `plugins/workflows-core/scripts/specs_git_lines.py` and the reference that words its lines, `plugins/workflows-core/scripts/watchbill_store.py` (a kind `hints`, tidied like the others)

**Interfaces:**
- Produces: `hint(specs, now) -> str | None`, which never raises, asks no server and no git host, and takes 0.5 s at most; and the call `watchbill_project.py quiet --specs <path>`, which ends the line for this repository on this machine.

The line: `This project has no name on your Watchbill server yet: /workflows-core:project gives it one.`

It is printed where a server is connected, origin's default branch as the last fetch left it has no `project.yml`, no branch `watchbill/project*` waits, and the line was not printed for this repository in the last 7 days. The command's question for the name gets a second answer, *Leave it without a name*, which makes the call `quiet` and writes nothing into the repository.

- [ ] **Step 1: Write the failing tests:** `hint` in `watchbill_project.py --selftest` (each of the four conditions alone; a second call within 7 days; a store that cannot be written: the line is printed and nothing fails; a git that hangs: None after 0.5 s), and one case in the self-test of `specs-git.py`: with no server connected, `start` prints what it printed before, byte for byte.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement it.**
- [ ] **Step 4: Run both self-tests** (that of `specs-git.py` in parts, side by side, as `.claude/rules/specs-git-selftest.md` says) **and the gates.** Expected: pass.
- [ ] **Step 5: Commit:** `feat(watchbill): name /workflows-core:project once where a project has no name`

### Task 5: The server's docs, and the trial

**Files:**
- Modify in `ihudak/shipwright-watchbill`: `README.md:24`, `docs/what-is-sent.md:23`, and the page that explains projects: they say *a later version writes that file*; now they name the command.

- [ ] **Step 1: Change the three places,** `npm run check`. Commit: `docs: a project gets its name by /workflows-core:project`
- [ ] **Step 2: The owner's trial,** on their own repositories: first a new one on Bitbucket, then an existing one. Before: the card stands under the repository's name. After the merge and one Shipwright command: it stands under the new name, once, with what it had before.
- [ ] **Step 3: What the trial shows** is mended before the pull request is merged.
