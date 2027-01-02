# Watchbill

You run several Claude Code sessions, on several machines, and lose track of which one is waiting for
you. Watchbill is one page, open all day, that says where to go next: which machine, which screen, which
virtual desktop, which part of it. It also shows which machine is overloaded, and in a team, who is
already working on the Epic that you are about to start.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/wall-dark.png">
  <img src="docs/images/wall-light.png" alt="The wall: 25 made-up sessions on 4 machines in a grid of machines and virtual desktops, each session with its state, project, summary and how full its context is. Above it three subscriptions with their limits, and a warning that Claude shortens four sessions too early, which their cards say too. Beside it the list Go here next.">
</picture>

Watchbill is a server that you host yourself, for your own sessions or your team's. It belongs to
[Shipwright](https://github.com/ihudak/shipwright), a set of workflows for Claude Code. It is free
software under the [MIT license](LICENSE).

## Status

**The server and its pages work, and your sessions can reach it.** The reporter, the program on your
machine that sends them, is part of Shipwright, in the plugin `workflows-core`: you need a version that has
the command `/workflows-core:watchbill`.
[Connect a machine](https://github.com/ihudak/shipwright/blob/main/plugins/workflows-core/docs/commands/watchbill.md) in three steps.

A team's server gets a session only where the project's `.dev-workflows/project.yml` names it. [`/workflows-core:project`](https://github.com/ihudak/shipwright/blob/main/plugins/workflows-core/docs/commands/project.md) writes that file, on any git host, and [gives the project its name](docs/install.md#a-projects-name). The Epic check and the state of a project by BRD, PRD and Epic come later. To see the wall without Shipwright, the simulator shows it with made-up sessions.

No image is published yet: you build it from this repository.

## Try it

You need Docker with Compose, Git, and for the simulator Node.js 24.15 or newer.

```
git clone https://github.com/ihudak/shipwright-watchbill.git
```

```
cd shipwright-watchbill
```

```
docker compose up -d --build
```

```
docker compose logs watchbill
```

Open <http://localhost:8080>, and set the server up with the `Setup code` from the log. Then make a key
under **Keys**, and run:

```
npm ci --omit=dev
```

The next line waits: paste the key and press Enter. Nothing shows, and the key does not land in your
shell's history.

```
read -rs WATCHBILL_KEY && export WATCHBILL_KEY
```

```
npm run simulate -- --server http://localhost:8080
```

## Documentation

- [Installing](docs/install.md): settings, home network, HTTPS, reverse proxy
- [Signing in with Google](docs/sign-in-google.md) and [with Microsoft](docs/sign-in-microsoft.md)
- [Backup, restore, update](docs/backup-and-update.md), and resetting the admin's password
- [What is sent to whom](docs/what-is-sent.md)
- [The API for reporters](docs/api.md)
- [The design](docs/superpowers/specs/2026-12-31-watchbill-design.md)

## What it keeps

The present state only: no history, no statistics. One SQLite file. It never writes to a repository,
controls no session, and needs no access to your code.

## Developing

Node.js 24.15 or newer. The server runs TypeScript as it is; only the pages are built.

```
npm ci
```

```
npm run check
```

```
npm test
```

```
npm run build
```

```
npm run e2e
```

`npm run e2e` uses the Chromium of your system, or Playwright's own:
`npx playwright install chromium`. The test of the image needs Docker:

```
bash test/docker.sh
```
