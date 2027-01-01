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

These four are read by the compose files, not by the server:

| Variable | What it is |
|---|---|
| `WATCHBILL_PORT` | `compose.yaml` only: the port on your machine. Default `8080`. |
| `WATCHBILL_ADDRESS` | `compose.yaml` only: the address on your machine that the port is opened on. Default `0.0.0.0`, which is all of them. `127.0.0.1` opens it to this machine alone. |
| `COMPOSE_FILE` | Which compose file `docker compose` uses. |
| `DOMAIN` | `compose.https.yaml` only: the name of the server, such as `watch.example.com`. |

## At home, over http

`compose.yaml` is for your own machine or your home network. Other machines reach the server at port
8080 of this machine. Set `PUBLIC_URL` to the name they use:

```
echo 'PUBLIC_URL=http://homeserver:8080' >> .env
```

```
docker compose up -d
```

From then on, open the pages under that name only, also on the server's own machine.

Over http, passwords and API keys cross the network unprotected. Use it only on a network that you
trust, and never on the internet.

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
WATCHBILL_ADDRESS=127.0.0.1
```

- `TRUST_PROXY=on` assumes **exactly one** proxy in front. With two, every caller looks the same.
- The server's own port must not be reachable around the proxy. A caller who reaches it directly can
  write the `X-Forwarded-For` header and escape the limit on sign-in tries. `WATCHBILL_ADDRESS` above
  sees to this for a proxy on the same machine.
- The proxy has to add the caller's address to `X-Forwarded-For`.
- `/api/v1/events` is a stream that stays open. The proxy must not hold it back.

## Many open tabs

Over HTTP/1.1 a browser opens about six connections to one server, and each visible page of Watchbill
holds one. With six visible windows of it, a seventh waits. HTTP/2 lifts this. A proxy gives you
HTTP/2 over https; Caddy does it by itself.

## Your sessions on the wall

The reporter, the program that sends your real sessions, does not exist yet. The pages show the command
`watchbill connect`, which does not exist yet either.

To see the wall at work, let the simulator send made-up sessions. It needs Node.js 24.15 or newer on
the machine you run it from, and the folder that you cloned.

1. In the browser, open **Keys**, and make a key. Copy it: it is shown once.
2. In the folder, get what the simulator needs:

```
npm ci --omit=dev
```

3. Give it the key, with your own in place of `wbk_...`:

```
export WATCHBILL_KEY=wbk_...
```

4. Start it, with the address of your server:

```
npm run simulate -- --server http://localhost:8080
```

The wall shows 25 sessions on 4 machines, which change as time goes by. One of them turns grey after
two minutes, on purpose. Ctrl-C stops the simulator; its sessions turn grey two minutes later, and
leave the wall after three days. You can revoke the key under Keys.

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
