# Backup, restore, update

All that the server knows is in one SQLite database, `/data/watchbill.db`, in the volume of the
compose file. Run these commands in the folder of the compose file. They work with `compose.yaml` and,
with `COMPOSE_FILE` in `.env` as [install.md](install.md#on-the-internet-with-https) says, with
`compose.https.yaml`.

## Back up

Do not copy the file of a running server: the copy can be damaged, and the newest changes can be
missing. Let SQLite write a whole copy with `VACUUM INTO`, while the server runs:

```
docker compose exec watchbill node -e "new (require('node:sqlite').DatabaseSync)('/data/watchbill.db').exec(\"VACUUM INTO '/data/backup.db'\")"
```

Fetch the copy:

```
docker compose cp watchbill:/data/backup.db ./watchbill-backup.db
```

Remove it from the server, since SQLite does not write over a file that is there:

```
docker compose exec watchbill rm /data/backup.db
```

The copy holds hashes of passwords and keys, e-mail addresses and what your sessions work on. Keep it
where nobody else can read it:

```
chmod 600 watchbill-backup.db
```

Your `.env` is not in it. Keep it too.

## Restore

This puts a backup back, in place of what the server holds now. On a new machine, first do the steps
in [install.md](install.md#build-and-start).

```
docker compose stop watchbill
```

```
docker compose run --rm -T --no-deps watchbill sh -c 'rm -f /data/watchbill.db-wal /data/watchbill.db-shm && cat > /data/watchbill.db' < watchbill-backup.db
```

```
docker compose start watchbill
```

The server then knows what it knew on the day of the backup. What was ended since is back: people whom
you removed, API keys that were revoked, sign-ins, links, and old passwords. So after a restore:

- Look at the page **People**, and remove whoever should be gone.
- Look at the page **Projects**: who is in a project, and whether joining it needs an admin, is as it was
  on that day too. Remove whoever you had removed since.
- Ask each person to look at their **Keys**.
- Where somebody had got in who should not have, make a **Reset link** for that person. Setting a new
  password ends their sign-ins and the links that they made, and their keys too where they tick that.

## Update

Back up first. A new version changes the database when it starts, and an older version refuses a
database that a newer one has changed.

**First the server, then Shipwright's plugin on your machines.** A newer server understands what an older
reporter sends. But an older server refuses a whole report that holds something it does not know, and the
sessions of that machine turn to *No signal* until the server is updated too.

Pages that are open load themselves anew after the update, once nobody has used them for five minutes. A page
waits longer where something would be lost: with a panel open, something typed, or a key that is shown only
once.

**After the first update to a version that does this, load each open page by hand once**, also on a screen
at the wall: a page from before does not know how.

First note the version that you run now, in case you want to go back. Where you build the image
yourself, it is the commit in your folder:

```
git rev-parse --short HEAD
```

Where you use the published image, this prints its version, such as `0.1.0`, while the server runs:

```
docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' $(docker compose ps -q watchbill)
```

An empty line means that you built the image yourself.

Until the first release, fetch the new code and build it. `--pull` also fetches the newest Node.js image that it is built
on:

```
git pull
```

```
docker compose build --pull
```

With `compose.https.yaml`, also fetch the newest Caddy:

```
docker compose pull caddy
```

```
docker compose up -d
```

After the first release, fetch the new image. This fetches Caddy too:

```
git pull
```

```
docker compose pull
```

```
docker compose up -d
```

## Go back to an older version

You need the backup that you made before the update. What was reported and changed since then is lost.
Where the plugin on a machine is newer than the server that you go back to, take its older version too.

Where you build the image yourself, check out the commit that you noted, in place of `a1b2c3d`, and
build it:

```
git checkout a1b2c3d
```

```
docker compose build
```

Where you use the published image, name the version that you ran before, in place of `0.1.0`, and
fetch it:

```
echo 'WATCHBILL_VERSION=0.1.0' >> .env
```

```
docker compose pull watchbill
```

If this fails, do not go on: `docker compose up` would then build the code in your folder, and give it
the name of the old version. Take the line with `WATCHBILL_VERSION` out of `.env` again, and look whether
the version was the right one.

Then, in both cases, stop the server, put the backup back, and start the old version:

```
docker compose stop watchbill
```

```
docker compose run --rm -T --no-deps watchbill sh -c 'rm -f /data/watchbill.db-wal /data/watchbill.db-shm && cat > /data/watchbill.db' < watchbill-backup.db
```

```
docker compose up -d
```

To update again later: after `git checkout`, first run `git switch main`; with `WATCHBILL_VERSION`,
remove that line from `.env`.

## Reset the admin's password

Where the admin cannot sign in, this prints a link that sets a new password. It works once, within one
day. The server has to run.

```
docker compose exec watchbill node server/cli.ts reset-admin-password
```

It is for the admin who was made first. For another admin, give the address:

```
docker compose exec watchbill node server/cli.ts reset-admin-password --email ana@example.com
```

For anybody else, an admin makes the link on the page People, with **Reset link**.
