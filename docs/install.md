# Installing Watchbill

You need a machine with [Docker](https://docs.docker.com/engine/install/) and its Compose plugin, and
Git. The server runs on x86-64 and on ARM.

## Build and start

No image is published yet, so you build it yourself. This takes a few minutes the first time.

```
git clone https://github.com/ihudak/shipwright-watchbill.git
```

```
cd shipwright-watchbill
```

```
docker compose up -d --build
```

After the first release you will not have to build: leave `--build` away, and Compose fetches
`ghcr.io/ihudak/shipwright-watchbill`.

The image takes about 290 MB on disk.

## Set it up

The server prints a setup code to its log.

```
docker compose logs watchbill
```

Look for the line `Setup code: XXXX-XXXX`. Then open <http://localhost:8080> in a browser on the same
machine, and enter the code, your name, e-mail address and a password of at least 12 characters. You
are the admin.

Choose **Just me** or **A team**. You can change it later under People. In a team you invite people by
their e-mail address. The server sends no mail: you pass the link on yourself.

Until somebody has set the server up, each start prints a new code.

## Settings

Settings are environment variables. With the compose files, write them into a file named `.env` beside
the compose file, one `NAME=value` on each line. The file can hold secrets, so let nobody else read it:

```
touch .env && chmod 600 .env
```

After a change, start the server again with the new settings:

```
docker compose up -d
```

| Variable | What it is |
|---|---|
| `PUBLIC_URL` | The address at which people open the pages, such as `http://homeserver:8080`: `http` or `https`, without a path. It has to be exactly what stands in the browser, or the server refuses each change with *Another site may not do this*. The links that it makes begin with it. `compose.yaml` uses `http://localhost:8080` unless you set it. `compose.https.yaml` makes it from `DOMAIN`. |
| `PORT` | The port that the server listens on. Default `8080`. The compose files fix it inside the container; to change the port outside, see `WATCHBILL_PORT` below. |
| `DATA_DIR` | The folder of the database. Default `/data`. The compose files keep it in a volume; leave it. |
| `TRUST_PROXY` | `on` where exactly one reverse proxy stands in front, else `off`, which is the default. Then the server counts sign-in tries by the caller's address that the proxy names. |
| `GOOGLE_CLIENT_ID` | For [signing in with Google](sign-in-google.md). Set it together with the secret, or neither. |
| `GOOGLE_CLIENT_SECRET` | The secret of that client. |
| `MICROSOFT_CLIENT_ID` | For [signing in with Microsoft](sign-in-microsoft.md). Set it together with the secret and the tenant, or none of them. |
| `MICROSOFT_CLIENT_SECRET` | The value of the client secret. |
| `MICROSOFT_TENANT` | The ID of one tenant, or `consumers`. |

## Settings of the compose files

These five are read by the compose files, not by the server:

| Variable | What it is |
|---|---|
| `WATCHBILL_PORT` | `compose.yaml` only: the port on your machine. Default `8080`. |
| `WATCHBILL_ADDRESS` | `compose.yaml` only: the address on your machine that the port is opened on. Default `127.0.0.1`, which is this machine alone. `0.0.0.0` is all of them. |
| `WATCHBILL_VERSION` | The version of the published image, such as `0.1.0`. Default `latest`. See [going back](backup-and-update.md#go-back-to-an-older-version). |
| `COMPOSE_FILE` | Which compose file `docker compose` uses. |
| `DOMAIN` | `compose.https.yaml` only: the name of the server, such as `watch.example.com`. |

## At home, over http

As it comes, `compose.yaml` opens the server to its own machine alone. To reach it from other machines
in your home network, open it, and set `PUBLIC_URL` to the name that they use for this machine:

```
echo 'WATCHBILL_ADDRESS=0.0.0.0' >> .env
```

```
echo 'PUBLIC_URL=http://homeserver:8080' >> .env
```

```
docker compose up -d
```

From then on, open the pages under that name only, also on the server's own machine.

Before you do this:

- Over http, passwords and API keys cross the network **unencrypted**. Anybody on that network can
  read them.
- A port that Docker publishes usually gets past a firewall on the machine, such as `ufw`. Do not
  count on the firewall to keep others out.
- For anything beyond your own network, use [`compose.https.yaml`](#on-the-internet-with-https).

## On the internet, with HTTPS

`compose.https.yaml` puts [Caddy](https://caddyserver.com/) in front. Caddy gets a certificate and
renews it. You need:

- a domain name that points to this machine;
- ports 80 and 443 reachable from the internet.

Write the two settings into `.env`, with your own name:

```
echo 'COMPOSE_FILE=compose.https.yaml' >> .env
```

```
echo 'DOMAIN=watch.example.com' >> .env
```

```
docker compose up -d --build
```

Then open `https://watch.example.com` and set the server up as above. Every other command in this
documentation works as it stands. Open the setup page soon: whoever has the setup code can set the
server up, and only you can read the log.

Only Caddy's ports are open. The server has no port on the machine.

## Behind a proxy of your own

Use `compose.yaml`, and set in `.env`:

```
PUBLIC_URL=https://watch.example.com
TRUST_PROXY=on
```

The proxy on the same machine forwards to `http://127.0.0.1:8080`.

- `TRUST_PROXY=on` assumes **exactly one** proxy in front. With two, every caller looks the same.
- The server's own port must not be reachable around the proxy. A caller who reaches it directly can
  write the `X-Forwarded-For` header and escape the limit on sign-in tries. So leave
  `WATCHBILL_ADDRESS` unset.
- The proxy has to add the caller's address to `X-Forwarded-For`.
- `/api/v1/events` is a stream that stays open. The proxy must not hold it back.

A proxy that runs **in a container of its own** cannot reach `127.0.0.1` of the machine. Put it into
the network of Watchbill instead, and let it forward to `http://watchbill:8080`. With your proxy's
container name in place of `my-proxy`:

```
docker network connect watchbill_default my-proxy
```

This lasts until that container is made anew. To keep it, name `watchbill_default` as an external
network in the proxy's compose file. Put no other container into this network: it could reach the
server around the proxy.

## Many open tabs

Over HTTP/1.1 a browser opens about six connections to one server, and each visible page of Watchbill
holds one. With six visible windows of it, a seventh waits. HTTP/2 lifts this. A proxy gives you
HTTP/2 over https; Caddy does it by itself.

## Your sessions on the wall

The reporter, the program that sends your real sessions, is part of
[Shipwright](https://github.com/ihudak/shipwright), in the plugin `workflows-core`: you need a version that
has the command `/workflows-core:watchbill`.
On each machine, with Claude Code and
[that plugin installed](https://github.com/ihudak/shipwright/blob/main/plugins/workflows-core/docs/getting-started.md):

1. In Claude Code, type `/workflows-core:watchbill`. It sets up the command `watchbill`.
2. In the browser, open **Keys**, and make a key for this machine. It is shown once.
3. In a terminal, not in Claude, run this with the address of your server, and paste the key when it asks:

```
watchbill connect <address>
```

[The reporter's page](https://github.com/ihudak/shipwright/blob/main/plugins/workflows-core/docs/commands/watchbill.md) says what you see then, and how several machines, containers and a team's
server work. Use the same address on every machine, and a key of its own for each.

The reporter sends over `http` only to its own machine and to addresses of a home network, and uses no
proxy. The pages themselves can be opened by everybody who reaches the port, so a server that can be
reached from the internet needs `https`.

In a restricted container of AI-Containers, the server's name has to stand in the project's
`allowlist-domains.d/custom.txt`, or its address in `allowlist-cidrs.d/custom.txt`.

### A project's name

Until a project has a name of its own, your wall shows it under its repository's name, and a team's server does not get it. To name it, type this in Claude Code:

```
/workflows-core:project <path of the specs repository>
```

It works with any git host. Merge the pull request that it leads you to. The next Shipwright command on each machine reads the name, and what the wall had before moves to the new name. [The command's page](https://github.com/ihudak/shipwright/blob/main/plugins/workflows-core/docs/commands/project.md) says the rest, such as how to name your team's server in the file.

### Made-up sessions

To see the wall at work without Shipwright, let the simulator send made-up sessions. It needs Node.js
24.15 or newer on the machine you run it from, and the folder that you cloned.

1. In the browser, open **Keys**, and make a key. Copy it: it is shown once.
2. In the folder, get what the simulator needs:

```
npm ci --omit=dev
```

3. Give it the key. This line waits: paste the key and press Enter. Nothing shows, and the key does not
   land in your shell's history.

```
read -rs WATCHBILL_KEY && export WATCHBILL_KEY
```

4. Start it, with the address of your server:

```
npm run simulate -- --server http://localhost:8080
```

With `compose.https.yaml` the server has no port on the machine: give `https://` and your domain, such
as `https://watch.example.com`.

The wall shows 25 sessions on 4 machines, which change as time goes by. One of them turns grey after
two minutes, on purpose. Ctrl-C stops the simulator; its sessions turn grey two minutes later, and
leave the wall after three days. You can revoke the key under Keys. The simulator's three projects,
Bookstore, Lantern and Orchard, stay on the page Projects until an admin forgets them there. With
`--wall screens` it is another desk: 17 sessions on 3 machines, on two screens each, most in containers.

## Stop and remove

Stop the server and keep its data:

```
docker compose down
```

Remove the server **and all its data**:

```
docker compose down --volumes
```

Next: [back up and update](backup-and-update.md).
