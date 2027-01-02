# What is sent to whom

A machine is connected to each server by its person, who chooses one of two things for it:

- **Everything**, for your own server. The report has the scope `everything`.
- **Only the work of projects that name this server**, for a team. The report has the scope `work`.

| | Everything (own server) | Only projects that name this server (team) |
|---|---|---|
| Sessions | All, with or without a project | Those of projects whose `project.yml` names it |
| Per session | The whole status line: machine, place, container, folders, branch, changed lines, context, tokens, cost, model, effort, account, limits, versions, running time; why it waits or stopped; the title that Claude made up; the repository | Person, project, Epic, command, repository (its name alone, no path), state, summary, since when |
| Machine load | Yes | No |
| Project state | Yes | Of those projects |

The tables below say the same field by field, as the contract has it in
[`contract/report.ts`](../contract/report.ts). *Project state* is the second stage of Watchbill: it is
not built, and nothing of it is sent.

The program on your machine that sends the reports is the **reporter**. It is part of Shipwright, in the
plugin `workflows-core`, in a version that has the command `/workflows-core:watchbill`. The choice of what a team gets is made on your machine, and
the server checks it: it refuses a report of scope `work` that holds a field marked *No* below.

A team's server gets a session only where `.dev-workflows/project.yml` in the project's specs repository names that server. [`/workflows-core:project`](https://github.com/ihudak/shipwright/blob/main/plugins/workflows-core/docs/commands/project.md) writes that file, on any git host.

The person is not a field: the server knows who it is from the API key.

## The report

| Field | What it is | Own server | Team server |
|---|---|---|---|
| `v` | The version of the format | Yes | Yes |
| `reporter` | The reporter itself | Yes | Yes |
| `reporter.id` | A random number, which says nothing about the machine | Yes | Yes |
| `reporter.seq` | A counter, so that an old report changes nothing | Yes | Yes |
| `reporter.version` | The version of the reporter | Yes | Yes |
| `reporter.scope` | `everything` or `work` | Yes | Yes |
| `reporter.bye` | Says that the reporter ends | Yes | Yes |
| `gitName` | Your name as it stands in your commits | Yes | Yes |
| `machine` | The machine | Yes | No |
| `machine.name` | Its name | Yes | No |
| `machine.os` | Its operating system | Yes | No |
| `machine.arch` | Its processor type | Yes | No |
| `machine.cores` | The number of its processors | Yes | No |
| `machine.memoryBytes` | Its memory | Yes | No |
| `machine.diskBytes` | The size of its disk | Yes | No |
| `machine.load` | How full it is | Yes | No |
| `machine.load.cpu` | Processor, in percent | Yes | No |
| `machine.load.memory` | Memory, in percent | Yes | No |
| `machine.load.disk` | Disk, in percent | Yes | No |
| `machine.load.seenFrom` | Whether measured on the host or in a virtual machine | Yes | No |
| `machine.load.sessionsMemoryBytes` | The memory that the sessions of this reporter use, and no others | Yes | No |
| `machine.container` | The container the reporter runs in | Yes | No |
| `machine.container.name` | Its name | Yes | No |
| `machine.container.version` | Its version | Yes | No |
| `machine.container.mode` | Its mode | Yes | No |
| `machine.container.cpus` | Its processors | Yes | No |
| `machine.container.memoryBytes` | Its memory | Yes | No |
| `projects` | The projects of the sessions | Yes | Yes |
| `projects[].id` | The random number in `project.yml`, or a hash of the repository's address where there is none | Yes | Yes, never a hash |
| `projects[].name` | The project's name | Yes | Yes |
| `projects[].key` | The key in `project.yml` | Yes | Yes |
| `projects[].approval` | Whether joining needs an admin | Yes | Yes |
| `projects[].was` | The hash it had before it got `project.yml` | Yes | No |
| `projects[].address` | The address of its repository, without credentials | Yes | No |
| `projects[].servers` | The servers that the project is reported to | Yes | No |
| `sessions` | The sessions that run | Yes | Those of the projects |
| `sessions[].id` | The session's number | Yes | Yes |
| `sessions[].kind` | Interactive or background | Yes | Yes |
| `sessions[].state` | Working, needs you, done, or stopped | Yes | Yes |
| `sessions[].reason` | Why it waits for you or has stopped, which can tell of your limits. It stands here and nowhere else | Yes | No |
| `sessions[].since` | Since when it is in that state | Yes | Yes |
| `sessions[].startedAt` | When it started | Yes | Yes |
| `sessions[].summary` | One line: what you typed after the place in the session's name, without a leading `P` and number, or the whole name that you typed where it has no place. Where you typed nothing, the command and the Epic's title, else empty. Never a title that Claude made up, and never a reason, on your own server either, since others in the project read it there | Yes | Yes |
| `sessions[].project` | Which of the projects | Yes | Yes |
| `sessions[].repo` | The repository of the Shipwright command that belongs to the project: its name alone, or for a folder in no repository the last part of its path. Never a whole path, an address or a branch | Yes | Yes |
| `sessions[].epic` | The Epic or PRD it works on | Yes | Yes |
| `sessions[].epic.key` | Its key, such as LAMP-4-05 | Yes | Yes |
| `sessions[].epic.title` | Its title | Yes | Yes |
| `sessions[].command` | The Shipwright command | Yes | Yes |
| `sessions[].command.name` | Its name | Yes | Yes |
| `sessions[].command.works` | Whether it works on the Epic or only looks | Yes | Yes |
| `sessions[].command.startedAt` | When it started | Yes | Yes |
| `sessions[].command.endedAt` | When it ended | Yes | Yes |
| `sessions[].place` | Where the session sits, from its name | Yes | No |
| `sessions[].place.screen` | The screen | Yes | No |
| `sessions[].place.desktop` | The virtual desktop | Yes | No |
| `sessions[].place.order` | What sorts it on the desktop | Yes | No |
| `sessions[].details` | What the status line shows | Yes | No |
| `sessions[].details.folder` | The folder | Yes | No |
| `sessions[].details.repo` | The repository in which the agent makes its changes now, which can be another | Yes | No |
| `sessions[].details.addedFolders` | Folders added to the session | Yes | No |
| `sessions[].details.branch` | The Git branch | Yes | No |
| `sessions[].details.worktree` | The Git worktree | Yes | No |
| `sessions[].details.linesAdded` | Lines added | Yes | No |
| `sessions[].details.linesRemoved` | Lines removed | Yes | No |
| `sessions[].details.uncommittedAdded` | Lines added and not committed | Yes | No |
| `sessions[].details.uncommittedRemoved` | Lines removed and not committed | Yes | No |
| `sessions[].details.contextPercent` | How full the context is | Yes | No |
| `sessions[].details.contextWindow` | The size of the model's context | Yes | No |
| `sessions[].details.compactAt` | The size near which Claude summarizes the conversation by itself | Yes | No |
| `sessions[].details.compactSet` | The size that you have set for that, where another one is in force | Yes | No |
| `sessions[].details.autoCompact` | Whether Claude does that here | Yes | No |
| `sessions[].details.tokensIn` | How many tokens stand in the context now | Yes | No |
| `sessions[].details.tokensOut` | Tokens out | Yes | No |
| `sessions[].details.costUsd` | Cost in US dollars | Yes | No |
| `sessions[].details.model` | The model | Yes | No |
| `sessions[].details.effort` | The effort | Yes | No |
| `sessions[].details.thinking` | Whether thinking is on | Yes | No |
| `sessions[].details.agent` | The agent | Yes | No |
| `sessions[].details.account` | The Claude account | Yes | No |
| `sessions[].details.accountId` | A hash of the ids of the account and its organization, which tells two accounts apart. Never an e-mail address | Yes | No |
| `sessions[].details.organization` | The organization of the account | Yes | No |
| `sessions[].details.plan` | The plan of the account | Yes | No |
| `sessions[].details.limits` | The usage limits | Yes | No |
| `sessions[].details.limits[].name` | Which limit, in words | Yes | No |
| `sessions[].details.limits[].window` | What it is of: five hours, seven days or a month | Yes | No |
| `sessions[].details.limits[].model` | The model, where the limit is that of one model alone | Yes | No |
| `sessions[].details.limits[].percent` | How much of it is used | Yes | No |
| `sessions[].details.limits[].resetsAt` | When it starts again | Yes | No |
| `sessions[].details.limits[].spent` | Of a budget: what is spent of it | Yes | No |
| `sessions[].details.limits[].budget` | Of a budget: how much it is | Yes | No |
| `sessions[].details.limits[].currency` | Of a budget: in which currency | Yes | No |
| `sessions[].details.limits[].note` | A remark about it, which can be an amount of money | Yes | No |
| `sessions[].details.limitsAt` | When the limits were read | Yes | No |
| `sessions[].details.claudeVersion` | The version of Claude Code | Yes | No |
| `sessions[].details.shipwrightVersion` | The version of Shipwright | Yes | No |
| `sessions[].details.name` | The session's whole name | Yes | No |
| `sessions[].details.title` | The title that Claude made up, which can come from other work | Yes | No |
| `sessions[].details.runningMs` | How long it has run | Yes | No |
| `ended` | Sessions that are gone | Yes | Those of the projects |
| `ended[].id` | The session's number | Yes | Yes |
| `ended[].how` | Closed or crashed | Yes | Yes |
| `ended[].at` | When | Yes | Yes |

## The Epic check

When a command starts on an Epic, the machine is to ask each server that gets the project who else is on
it. The server answers this already; Shipwright does not ask yet.

| Field | What it is | Own server | Team server |
|---|---|---|---|
| `v` | The version of the format | Yes | Yes |
| `scope` | `everything` or `work` | Yes | Yes |
| `project` | The project | Yes | Yes |
| `project.id` | As `projects[].id` above | Yes | Yes, never a hash |
| `project.name` | The project's name | Yes | Yes |
| `project.key` | The key in `project.yml` | Yes | Yes |
| `project.approval` | Whether joining needs an admin | Yes | Yes |
| `key` | The Epic's key | Yes | Yes |
| `sessionId` | The asking session's number | Yes | Yes |

## Which repository a team sees

What you do beside a Shipwright command can be private. So the others read only a repository of the
command that gave the session its project, and only one of its family:

- the repository of its specs;
- of a command that writes code, the first other repository in which it makes a change, whoever owns it;
- and each repository that has the owner of one of these two.

Where in doubt they read none. When the command is over, the name stays. A command that you broke off
looks like one that still runs, so before private work type `/clear` or start a new session.

## What is kept on your machine

Once a server is connected, the reporter keeps these files in `~/.claude/dev-workflows/`, readable by you
alone:

- **The servers**: each one's address, API key and what it receives, until you disconnect it.
- **A snapshot of the status line** for each session: all that Claude Code hands the status line, with the
  branch, changed lines, account, plan and usage limits. It is written for any connected server, also
  where only a team's is connected and none of it is sent.
- **The folders of changed files** for each session, with the time: no file's name and no content, the
  last 1,000 to 2,000.
- **Marks** of a session's start, its time alone, of its end, and of the kind of failure that stopped it.
- **The state and the health** of the reporter: the sessions and projects it has seen, what each server
  has, and how each answers. No key. Those of a container or a Claude folder that has written nothing for
  7 days are removed; those of the running one stay until you disconnect the last server.
- **Which Claude account was signed in when**, in that state, and only where a server gets everything: for
  each account the hash, its name, its organization and its plan, from when to when it was signed in, and
  when its seven days end. By this the reporter tells whose a session is, and says nothing where it is not
  certain. At most the last 100 times and 20 ends of each account. No e-mail address and no token.

A running reporter removes the snapshots, folders of changed files and marks a day after they were written
last. Those of a running session stay, and so do the folders of changed files of a session that can be
resumed with an open command. Those of the sessions of a container that was stopped stay until its state
goes, after about 7 days. Where you disconnect the last server, all of it is removed, but for the command and
one small file that says where the plugin is.

## Who sees what on the server

- You see all that your own reports hold.
- The size below which you want to be warned that Claude compacts a session stands in your profile on the
  server, and in no report. Nobody else sees it.
- Others who are in the same project see your session as a team gets it: person, project, Epic,
  command, repository, state, summary and since when. This holds also where your report held everything.
  They never see the path of your folder, nor your branch, nor where you make changes now, nor why a
  session waits or stopped, nor a title that Claude made up. Where the summary is empty, they see none.
- The server's admins see your sessions of the projects that you are in, as a team gets them, also
  where they are not in the project themselves.
- A session without a project, or in a project without `project.yml`, is shown to you alone. But once one of
  your machines has reported the project's name, a session that another one still reports under the old
  address stands in the named project, where its members see it as a team gets it, until an admin forgets
  the project.
- The server stores the present state only, and keeps no history.
- The server sends nothing anywhere on its own. It calls Google or Microsoft only where you set up
  signing in with them. A picture in a profile is loaded by the browser from its own address.

Whoever runs the server can read its database. So connect a machine with *everything* only to a
server that you trust with all of it.
