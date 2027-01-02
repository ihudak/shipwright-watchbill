# Watchbill: who is working on what, and which session needs you

Design of the first version. Status: approved by the product owner on 2026-12-31.

A ship's *watch bill* is the posted list of who stands which watch at which station. Watchbill is that list for Claude Code sessions that run with Shipwright.

Calls marked **(call)** were made while writing this and not by the product owner. Everything else was said or agreed in the conversation of 2026-12-31.

## Why

One person runs up to 25 Claude Code sessions on 4 machines, with different Claude accounts, up to four virtual desktops per machine and up to three sessions side by side on each. Today a paper drawing says which session sits where and what it does. It cannot say which session is waiting for an answer, which machine is overloaded, or whether a colleague is already on the same Epic.

Success looks like this:

- One page, open all day, says where to go next: machine, screen, desktop, part.
- It shows at a glance which machine can take another session and which has too many.
- Nobody starts an Epic that somebody else is working on without being told first.
- A team sees who works on which Epic of its projects, and nothing of anybody's other projects.

## Goals, non-goals, anti-goals

**Goals of the first version**

1. A self-hosted open-source server (MIT) that anybody can run for their own sessions or their team's.
2. A live view of all sessions and machines, in several layouts that each person chooses from.
3. Reports from one machine to up to three servers, each getting only what it may see.
4. A check when a Shipwright command starts on an Epic: is somebody already on it?
5. The state of a project by BRD, PRD, and Epic, filtered by mine, everyone's, nobody's, or one person's.

**Not in the first version**

- Assigning an Epic from the dashboard. The owner stands in `epic.md`, and Shipwright's own assign command (planned as SHIP-5, not built) writes it. Watchbill never writes to a repository.
- Controlling a session from the dashboard, or answering its question there.
- Notifications by e-mail, chat, or push.
- History, statistics, and cost reports. The server keeps the present state only **(call)**.
- Agents other than Claude Code, and native Windows (Shipwright itself needs WSL2 there).

**It has failed, even if it works, when**

- a session, a hook, or the status line gets slower because a server is slow or down;
- a team sees anything of a project that is not theirs;
- Shipwright stops working without a server;
- the page says "working" about a session that is waiting or dead.

## Approaches

| | How | Trade-off |
|---|---|---|
| **1. A small reporter on each machine** (chosen) | One background script per machine or container reads what runs there and sends it to the servers. | Sessions never wait for the network, idle and dead sessions look different, and the server needs no access to a repository. It is one more background program, and the project state is as fresh as the last work on that project. |
| 2. Every session reports for itself | The status line and hooks send directly. | No background program. But 25 sessions call up to three servers each, a slow server holds up the status line, and a quiet session looks dead. |
| 3. The reporter, and a server that reads the repositories | As 1, and the server clones the specs and the code. | The project state is always fresh. But the server then holds Git access to every client's repositories, against the principle to give each part only the access it needs. |

The product owner picked 1, on the condition that it works inside AI-Containers.

## The parts

```
 machine or container                                   server (one Docker container)
 ┌──────────────────────────────────────────┐
 │ sessions ── hooks, status line ─> files  │           ┌───────────────────────────┐
 │                                    │     │  HTTPS    │ API ── SQLite file        │
 │ claude agents --json ──────────> reporter├──────────>│  │                        │
 │ CPU, memory, disk ─────────────────┘     │ up to 3   │  └── web pages, live      │
 │                                          │ servers   └───────────────────────────┘
 │ Shipwright command ─> start step ────────┼── "is anybody on this Epic?" ─>
 └──────────────────────────────────────────┘
```

Two repositories change: this one (server and web pages) and `shipwright` (the reporter and everything on the machine, in the plugin `workflows-core`). AI-Containers needs documentation only.

**Technology (call):** TypeScript on Node.js for the server and its pages, SQLite in one file, one Docker image for x86-64 and ARM. Its compose file opens the port to its own machine alone; opening it to a network takes a setting, so that a first try puts no plain HTTP into one. Python 3.11 with the standard library alone for the machine side, since Shipwright needs both already. Frameworks are left to the builder.

## On the machine: the reporter

**One reporter per home and process space:** one on the host, one in every running container, since a container's sessions cannot be seen from outside. Several containers of one AI-Containers group share `~/.claude`, so the lock that keeps the reporter single lives in the container's own temporary folder, not in `~/.claude`, and a reporter reports only sessions whose process it can see.

**Start and end.** Shipwright's session-start hook starts it in the background, and so does the status line where none runs. It costs no tokens. It ends five minutes after the last session is gone, with a goodbye to each server **(call)**. No service is installed.

**What it reads, every 5 seconds (call):**

| Source | Gives |
|---|---|
| `claude agents --json` (56 ms, measured) | Each session's id, name, folder, `status` (`busy`, `waiting`, `idle`), and `waitingFor` |
| A snapshot file per session, which Shipwright's status line writes on each draw, as it writes the cost snapshot today | Everything the status line shows |
| Marker files that small hooks write | A turn that ended by an error or a limit (`StopFailure`), a session that was closed (`SessionEnd`), a new prompt |
| The record that Shipwright's start step keeps for each running command, and removes at its end | Project, Epic, command, when it started and ended |
| The operating system | CPU, memory, and disk |

**What it sends.** One report per server on every change, and at least once a minute **(call)**. A server that does not answer is tried again with growing pauses. Only the newest state is kept for it, never a queue. Each report and each Epic check names the version of the format. Every change of the format is a new version, one more field too. A server says which versions it knows and refuses any other, and the reporter sends the highest that both know **(call)**.

**A session's state**

| Shown | When |
|---|---|
| Working (green) | `busy` |
| Needs you (yellow) | `waiting`, with `waitingFor` as the reason |
| Done, waiting for a new command (blue) | `idle` |
| Stopped (red) | The last turn ended by an error or a usage limit, and no prompt came since; or the session's process is gone and it was never closed |
| No signal (grey) | The server heard nothing from this reporter for 2 minutes and got no goodbye |

Runs of `claude -p` are listed by Claude Code like sessions, and plugins make many that last seconds. They are left out, save where one runs a Shipwright command or lasts longer than a minute **(call)**. After a power cut or a restart of the machine, the sessions that were open go from the wall and are not shown as crashed **(call)**.

A session that was closed disappears at once. A crashed one stays red until somebody dismisses it, for one day at most **(call)**. A grey one stays 3 days, a setting of the server, and can be dismissed with a click. It comes back by itself when its machine does. Background sessions of Claude Code count like others as long as they have a process: `working`, `blocked`, `done`, and `failed` or `stopped` are then *Working*, *Needs you*, *Done*, and *Stopped*. One without a process is left out, since every container that shares the folder would list it, for months **(call)**.

**Load.** CPU and memory in percent, averaged over a minute, and the disk that holds the home folder. Yellow from 75 %, red from 90 %; disk yellow from 80 %, red from 95 % **(call)**. The verdict beside a machine:

- *Overloaded: move something* where CPU or memory is red;
- *Full: add nothing* where one is yellow;
- otherwise *Room for more*, with a number where it can be estimated from the memory the present sessions use **(call)**. A disk that fills up is added to the verdict.

In a container on Linux these are the host's values. In a container on a Mac they are those of Docker's virtual machine: the reporter marks them so, and the server prefers the values of a reporter on the Mac itself where there is one. Beside each bar stands how much that is: the processor cores, and how much memory and disk is free of how much.

**One card per machine.** All reporters of one person that give the same machine name land on one card. The name is `AI_MACHINE_NAME`, which the AI-Containers launcher passes in, else the host's short name. Its system, cores and memory come from a reporter on the machine itself where there ever was one, also after its goodbye, since a container names its own system. The load comes from that reporter while it is heard, else from the one heard last, and what is free always from the same reporter as the load.

### Where a session sits, and what it is doing

A session name that opens with `S<screen>D<desktop>` gives its place: that screen and that desktop. **Everything after it only sorts** the sessions on that desktop, from left to right. So `S1D2P1 fix the login` and `S1D2P2 tests` stand side by side in this order, and two names that both open with `S1D2P1` are no conflict: both stand on desktop 2, sorted by what follows. Numbers sort as numbers, so `P2` comes before `P10`, and where two names are the same, the session that started first comes first **(call)**. Upper and lower case count the same. `P<number>` is a habit and not a rule: `S1D2 fix the login` works as well.

The summary is what follows the place, without a leading `P<number>`; a name without a place counts whole. Where the person typed nothing there, the summary is the Shipwright command and the Epic's title, and where there is no such title either, it is empty. Everybody in the project reads the summary, also on a server that receives everything. So it is never a title that Claude made up, and never the reason why a session waits or stopped: these have fields of their own, which the session's person alone sees **(call)**.

**Names are optional.** The page adapts to each machine by itself, and nothing has to be switched **(call)**:

| Names on a machine | Its row in the grid, and its card in the paper drawing |
|---|---|
| All with a place | The desktops, with their sessions side by side as on the screen |
| Some | Desktops as above, and a *not placed* row below with the others |
| None | The sessions side by side, with no desktops. Where no machine has any, the desktop headings go too |

Sessions without a place stand in the order in which they started, so none of them jumps when its state changes. The list *Go here next* gives no desktop for them. The views by project and by team stay as they are. Where the sessions of a project are in two repositories or more, its head names them with their counts; one that is pressed dims the cards of the others, and moves nothing. The mockup of the live views has a switch for the three cases.

A person's own cards show the folder as the status line does, on servers that receive everything, with the repository where the changes are made now set off in it, where the folder has its name, or its name and a number as a second clone does, and else before it. Others see the team's repository alone. Where the summary is empty, a person's own pages show the title that Claude made up. Renaming a session replaces that title. Where the session needs its person or has stopped, they show the reason first and then the summary. Others see nothing in place of an empty summary **(call)**.

### Which project a session belongs to

A session has a project from the moment it runs a Shipwright command on a specs repository, and keeps it until it runs one on another. That `SPECS_PATH` is set says nothing: it is set in every shell. Before that, the session is *no project*, reported with name, id, and summary.

## The project's identity in SPECS

`.dev-workflows/project.yml` in the specs repository, beside the settings Shipwright keeps there already:

```yaml
id: 5b0c6f3e-...          # random, never changes
name: Orchard
key: wbp_...              # random; proves that the reporter can read this repository
server: https://watch.example.com   # optional: the team's server
approval: admin           # optional: joining needs the admin, for a public repository
```

- **It counts once it is on the default branch.** So two people who add it on the same day end with one identity, settled by the merge.
- **Existing repositories get it too.** The shared start step looks for it on every run of somebody who has a server connected. Where it is missing, it asks once, with a name to correct: *add it*, *not now* (asks again after a week), or *never here*. Where the person has a team server connected, the question also says which one goes into `server:`. A server that receives everything is never offered there, so that no private address lands in a shared repository. Where the file exists without a `server:`, a person who has a team server connected is asked once whether to add it **(call)**. The file goes out as a pull request of its own. It never joins the commit of the run that asked, and never moves that run's checkout.
- **Until it is there,** the project is reported only to servers that receive everything, under the repository's address with every credential removed. When the identity arrives, the server moves what it has to it. It remembers, for each person, what the address became, since another machine of theirs can report it under its address until it has fetched the file: its sessions stand with the named project, and it changes nothing of that. Where the project is forgotten, so is this.
- **In a public repository the key is no secret.** The command finds out whether the repository is public, asks where it cannot tell, and then writes `approval: admin`.
- **The key is what lets a person in,** and a new one, made by command, counts once an admin accepts it on the server. Until then everybody who is in stays in. Afterwards, whoever still reports the old key waits until their machine has pulled the new one: that is what a new key is for **(call, changed on 2026-12-31 after a security review)**. The command that writes `approval: admin` always makes a new key too, since the old one stays readable in the history of a repository that turns public.
- Shipwright's own secret scan has to know this key as one that may be committed.

## Which server gets what

Each person connects a machine, or a container group, once per server, with a command in a terminal and not in Claude: it asks for the key without showing it, so that it lands in no conversation. The servers, three at most, stand in one file, `~/.claude/dev-workflows/watchbill.json`, readable by that person alone. It holds the address, the key, and the choice below for each server. A machine has one such file, and so does each AI-Containers group, since a group has a `~/.claude` of its own. **The address of a personal server stands there and nowhere else:** never in SPECS and in no other repository.

For each server the person chooses:

| | Everything (own server) | Only projects that name this server (team) |
|---|---|---|
| Sessions | All, with or without a project | Those of projects whose `project.yml` names it |
| Per session | The whole status line: machine, place, container, folders, branch, changed lines, context, tokens, cost, model, effort, account, limits, versions, running time; why it waits or stopped; the title that Claude made up; the repository | Person, project, Epic, command, repository, state, summary, since when |
| Machine load | Yes | No |
| Project state | Yes | Of those projects |

**`project.yml` can only pick among the servers a person has connected.** It can never add one. What a repository says is data that others can write.

**The repository** goes to both: its name alone, or for a folder in no repository the last part of its path, never a whole path, an address or a branch. It is the one of the Shipwright command that belongs to the project, where its agent makes most of its changes, and it tells a team on which part of a project somebody works without looking the Epic up; the owner decided this on 2027-01-01. Where a person goes on with something else in the same session, the team keeps seeing that one; where the changes are made now goes to a server that receives everything, for the person alone.

**The summary that a team gets** is what the person typed after the place, else the command and the Epic's title, else nothing. The title that Claude made up is never sent to a team, since it can come from work before the project, and neither is the reason why a session waits or stopped, since it can tell of a person's limits **(call)**.

The reporter sends keys over HTTPS alone. It accepts plain HTTP only for the machine itself and private network addresses, after asking when the server is connected **(call)**.

**In a restricted AI-Container** the server's name goes into the project's `allowlist-domains.d/custom.txt`, or its address into `allowlist-cidrs.d/custom.txt`, followed by one rebuild. The documentation says so. A setting without a rebuild can come later.

## The Epic check

Over 40 Shipwright commands begin with one shared step (`specs-git.py start`), which is given the key the command was typed with and can already return a question for the command to ask. The check goes there. `specify`, `design`, `implement`, and `fix` can also be typed with a PRD and pick the Epic later, and `design` can go on to a next Epic in the same run: they make the same check a second time, by one call of the same script, right after the Epic is settled and before any work on it **(call)**.

1. The command's record names the Epic, so the reporter shows it within seconds. Where the Epic is picked later, the check writes it into the record.
2. For a command that does work on the Epic, it asks each server that gets this project who else is on the same key. All are asked at once, and it waits **two seconds** at most.
3. The answers:

| Found | What happens |
|---|---|
| Nobody | Nothing is printed |
| Another session runs a command on it, a colleague's or one's own on any machine | A question: who, which command, since when, on which machine if it is one's own. Above the choices stand up to three Epics that can start now, belong to nobody or to this person, and have nobody on them, each with its own next command. Two choices, as the shared step's question has today: *stop, and take another*, which prints those commands to type; or *go on all the same* **(call)** |
| A session whose command has ended but which is still open, or a grey one | One line, such as "Ana was on this, last seen 3 hours ago". No question |
| No server answered | One line. The command goes on |

- Commands that work on an Epic: `specify`, `update-spec`, `design`, `implement`, `fix`, `conformance`, `scan`. On a PRD: `create-prd`, `update-prd`, `create-ard`, `epics`. A command that only looks, such as `ready`, is shown on the wall but neither warns nor causes a warning **(call)**.
- Only the same key counts. Work on an Epic does not collide with work on its PRD **(call)**.
- The free Epics come from the local Epic report (1.3 seconds, measured on 4 Epics), which runs only when there is something to suggest.
- Two starts in the same second can both pass. The wall and the team view then show the clash.

## The server

### First start, people, and signing in

1. The first visit asks for a setup code that the server printed to its log, then for name, e-mail, and password. This makes the admin.
2. The admin chooses *just me* or *a team*, and can change it later. A team member is invited by e-mail address; name and picture are optional. The server sends no mail: the admin passes on the invitation link **(call)**.
3. Signing in works by e-mail and password, always, and by Google and Microsoft once the admin has set them up. Microsoft takes the accounts of one tenant, named by its ID, or `consumers`, which are the personal ones **(call)**. Google refuses plain HTTP and bare IP addresses, so a server at home may have only the first.
4. A Google or Microsoft account is tied to a person when they open their invitation link and the address matches. After that the account's own identifier counts, never the address **(call)**.
5. An admin can make others admin, and make a link that resets a password. A command inside the container resets the admin's **(call)**. Setting a new password by such a link signs the person out everywhere, removes the Google and Microsoft accounts that they added, and ends the links that they made. It revokes their API keys only if they ask for it there, since that silences their machines **(call)**.

### Keys

Each person makes named API keys, sees each once, sees when it was last used, and can revoke it. The server stores only a hash. A key can report and ask the Epic check, and nothing else.

### Who sees a project

- A person is in a project if an admin let them in, or if they have shown the project's present key and the project needs no approval. The server works this out each time and never stores it, so that no order of events leaves somebody in. A new project exists from its first report.
- As soon as somebody who is in, or who has the key, reports `approval: admin`, everybody whom no admin let in waits. An admin can also ask for the approval, or switch it off.
- Who waits: the server keeps their sessions of the project for their eyes alone. They are in no project view, no answer of the Epic check, and no project state, and they learn nothing about the project from it, not even its name.
- An admin who forgets a project does not let anybody back in: the next one to report it waits, and whoever was removed stays removed.
- The admin sees every project, can add people who do not report, and can remove people. Whoever was removed does not come back by reporting.
- Everybody always sees their own sessions.
- These rules are applied in one place, for every page and every answer of the API, the Epic check included.

### The views

The mockups in [`mockups/`](mockups/) were approved. They fix layout, content, and colors in meaning, not in every pixel. All names in them are invented.

1. **Grid and list**, the default: machines as rows with their load, desktops as columns, sessions side by side as on the screen. Beside it *Go here next*: *Needs you* first, then *Stopped*, then *Done*, the longest wait on top.
2. **Paper drawing:** one card per machine, each desktop drawn as a split screen, with more text for each session.
3. **Who needs me first:** the list in full, with a small map of the machines.
4. **By project:** sessions under their project, *no project* last, with the servers each project reports to.
5. **Team:** what the team server shows, by project, each session with its person, and a line on top where two people are on one Epic.

Each person's choice is remembered. A click on a session opens a panel with everything the server has of it. The views change by themselves as reports arrive, and after an update of the server an open page loads itself anew once nobody has used it for five minutes, never into a server that is down, and never over something typed or a key that is shown once. A state is never shown by color alone. Light and dark both work. With more than one screen, the columns are grouped by screen.

**In a narrower window** the wall keeps its order, since the order says where to go: nothing is cut, and nothing scrolls sideways. In the paper drawing the machines go below each other first, then the desktops of a screen, and the sessions of a desktop last, on a phone. In the grid the screens of a machine go below each other, then the desktops of a screen, and the list goes below the grid where not even one screen fits beside it. What decides is how many sessions have to fit, and never what they say or do. A card has a line each for the state, the Epic's key, the command, and the repository or folder, two lines of text, and in the paper drawing one for the project and plan. One's own cards also have a foot with the context, the model and the effort, for which all have room as soon as one of them has it. A reason and the text that the person typed have one of the two lines of text each, so that the name a person gave is always there; one alone may fill both. Every line has its height and ends with an ellipsis. So the height of a card depends on no text, and nothing that a session does moves a card, also by project and by team. A machine shows the desktops of a screen up to the last one that it uses itself; in the grid only once the columns are broken up.

**Subscriptions.** Above the first three views stands a card for each Claude account that one's own sessions use: its name and plan, how many sessions use it, and its limits in words with when they start again. Yellow from 75 %, red from 90 %, each with a sign and a word. What the card says as a whole, and which card is the nearest to its limit, goes by what stops all work: the five hours and the seven days, and the month of an account that has neither. Where both are full, the later end counts. The week of one model, or money beside the plan, can be full too: its own line says 100 % and when it starts again, and the card stays as it is. Where a line has no room for its whole sentence, it has a shorter one with the same time. A budget says its amount, in its own currency, and *monthly*, and no day on which it starts again, since none is known. A limit that was read more than ten minutes ago says when. What a limit means stands in fields of the report: its window, its model and its amounts. Its name and the plan are texts for a person, and the pages conclude nothing from them.

The cards stand by name, and never move with the numbers. Two that read the same say when their seven days end. A pressed one dims the sessions of the others, but none that needs its person, and stays pressed while its account gets a name. The reporter names an account only where it is certain; the end of the seven days is an account's own, so a session without a name belongs to the card with the same end, a few seconds more or less. Those that have only a budget stand together by its size. Sessions of which neither account nor limits are known have no card, but a few words in the line above the cards, which is always there. The place of a card that goes stays free as long as the page is looked at, so that the wall below does not move. Sessions tell of one limit at different times: of readings with the same end the highest counts, of different ends the latest, and of those without an end the newest.

**Context.** The list beside the grid, and in *Who needs me first*, has a second form: one's own sessions by how full their context is, the fullest first. Each says how much that is, `384k of 400k`, and what happens there: *Claude compacts near 400k*, or *Claude does not compact by itself here*. The size that counts is the one near which Claude compacts, and the model's whole window only where it does not do so by itself. Where the report names neither, the tokens stand alone: nothing is worked out from the percentage, which older versions of Claude Code give of another size. From 80 % on, one that is done or waits asks *Compact now, or let Claude do it?*, or *Compact it soon: Claude does not do it by itself here.* Its order follows the numbers, but not while the pointer is in it, nor for five seconds after a key or a click there. The focus stays with its entry. The switch between the two says how many are at 80 % or more: *Context, 2 nearly full*. The choice of the list is remembered like that of the view. On the cards of the wall the bar of the context is grey below 70 %, since yellow means there that a session needs its person; the list and the panel have the colors of the status line.

**Compacting too early.** A session that Claude compacts at 400k, where its person has 1M everywhere else, works on with a shortened memory, and its work has to be done again. So this is a warning that is seen before the first compaction, by somebody who is not looking for it. Early is: below the size that stands in the person's profile; or, where there is none, where another size is set than is in force, or where another of their sessions with a model of the same size has more. A tenth less is not early, since the size is measured, and a session of which the size is not known, or nothing is heard, is no warning.

The card then says *⚠ compacts near 400k* in place of the model and the effort, dark on full yellow, which beside it only a sign has as its ground, and a cell of the small map; and it stays when the card is dimmed. In the line above the wall stands *⚠ 5 sessions compact early*, in each of the five views; it leads to the list by context, where these stand first. The panel says why, and what to do: `/autocompact 1000000` in that session, and `"autoCompactWindow": 1000000` in the settings for all that start later, or that the settings have the size already and something else is in force. To a session at work it says that Esc comes first. The title of the page begins with *⚠ 5*, so that a tab in the background shows it: for that a wall that nobody sees asks every five minutes, which does not prolong the sign-in. The place for all of it is there from the start, so nothing moves when it comes or goes. Every other session says its size quietly, in the list, in the panel and in the title of its card.

**Where the size is not known.** Shipwright's status line says the size, and stands in the same settings: where somebody forgot the one, the other is missing too. So once any session of a person says a size, the same line above the wall says of how many others nobody knows it, in grey and not as a warning, and so do their cards where there is room. Where the person has a size in their profile, it stands at the right, where the warning would. A session in its first two minutes does not count, and neither does one in the background, which has no status line, nor one whose status line is there and that was just compacted: it says its size with its next answer.

**At rest** Claude also compacts a conversation of 200,000 tokens or more, about an hour after the last request and whatever size is set. Nobody here knows whether that is switched off. So the panel of such a session that is done, waits, or has stopped at a usage limit says first how to do that, and nothing warns.

All of this comes from the details of a session, which its person alone has. On a team's server there is nothing of it.

### Project state (second stage)

After a Shipwright command ends, the reporter runs the Epic report that Shipwright has (`epic-report.py collect --for team`) for that PRD, at most every ten minutes for each **(call)**, and sends the result with the commit of the specs it was made from. The server shows when and from whom it came. It works out nothing about an Epic itself.

**What Shipwright's report has to learn for this (call).** Today it only counts the Epics that are done, gives no title of the PRD, names no BRD, and stops on a PRD without Epics. It gets one more form that lists all of these for a whole specs repository, without the details of each Epic. The reporter sends that list when a project's first session of the day starts, so PRDs on which nobody has worked lately are there too.

**Which report counts where two people's differ (call).** The result depends on the specs and also on which code repositories a person has cloned. Each report therefore says from which commit of the specs it was made, which code repositories it read and at which commit, and which it had no clone of. The server prefers a report that misses fewer repositories; among equals the one from the newer specs commit; and then the later one. One that is older than seven days gives way to any newer one. Where a newer report was passed over, the page says so.

- On the left the PRDs under their BRD, with a progress bar. On the right the Epics of one PRD: *can start now*, *waits for another Epic*, *built, still needs something*, *done*. Each shows where it stands, its owner, who is on it now, and the next command or what it waits for. Long lists are folded: a real PRD has 55 Epics.
- The filter: everyone's, mine, nobody's, one person's.
- **The owner** is the `assignee:` in `epic.md`. Without one, the report guesses from Git, and the page shows that as *probably Ana*, never as an owner. *Mine* and *nobody's* go by `assignee:` alone, with the guesses listed apart **(call)**.
- *Mine* needs to know a person's name in Git: the reporter sends it, and the person can correct it in their profile **(call)**.

## Stages

Each is usable on its own.

1. **The wall:** server, setup, people, keys, project identity in SPECS, reporter, all live views, Epic check.
2. **Project state.**

Within stage 1, start with what the rest stands on: the reporter's states on a real machine and in a container.

## To try out first

Each could change a detail above. None changes the approach.

1. `claude agents --json` in two containers of one group that share `~/.claude`: does each list only its own sessions?
2. What `status` and `waitingFor` say while Claude asks a multiple-choice question, asks for a permission, and has hit a usage limit. The hook documentation does not mention the first and the last.
3. Whether a reporter that a hook starts outlives that hook and that session, on Linux, on macOS, and in a container.
4. Load values inside a container on Linux and on a Mac.
5. Whether a running background session has a process and which `state` words it shows.

## Documentation that belongs to it

- Here: installing with Docker, HTTPS behind a reverse proxy, Google and Microsoft sign-in step by step, backup (one file), updating, and what is sent to whom.
- In `shipwright`: connecting a machine, session names, the project identity, the Epic check, and the table of what each server gets.
- In `ai-containers`: the allowlist entry.

## Left to the builder

The frameworks, the shape of the API and the database, how live updates reach the browser, the exact look within the mockups' meaning, the names of files and commands on the machine, how the pull request with `project.yml` is made within the limits above, and how things are tested. Two tests are not optional: what a team server receives, field by field, and that every command goes on when the servers are down or slow.
