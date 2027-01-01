# The probe

Records what Claude Code tells about the sessions on a machine or in a container, and the load. It
answers the questions in *To try out first* of the design. What is known so far:
[the findings](../../docs/findings/2026-12-31-claude-code-signals.md).

Two steps need you. Skip one knowingly:

- **Step 4** decides whether `claude agents --json` alone says which session needs you, background sessions included, or the reporter needs hooks for it too.
- **Step 5** decides whether a reporter in a container can trust its list of sessions, and whose load a machine's card shows.

## Step 4: a question, a permission, a background session (5 minutes)

Run these on one machine. Do one part after the other, so that the lines can be told apart.

**Terminal 1**, in the folder of this repository. Leave it running; you stop it at the end:

```
python3 tools/probe/probe.py --out ~/step4.jsonl
```

**Terminal 2, a question:**

```
mkdir -p ~/watchbill-probe
cd ~/watchbill-probe
claude --permission-mode default
```

Accept the question about trusting the folder. Type:

```
Use your question tool to ask me which of three colors I like best. Do nothing else.
```

Leave the question open for 30 seconds. Answer it, wait 15 seconds, then type `/exit`.

**Terminal 2, a permission:**

```
claude --permission-mode default
```

Type:

```
Create a file named probe.txt that holds the word hi.
```

Leave the permission prompt open for 30 seconds. Allow it, wait 15 seconds, then type `/exit`.
If no prompt appears, note that.

**Terminal 2, a background session that works and finishes:**

```
claude --bg "Write a story of 800 words about a lighthouse. Use no tools."
```

Note the short id it prints. Wait 60 seconds.

**Terminal 2, a background session that asks:**

```
claude --bg "Use your question tool to ask me which of three colors I like best. Do nothing else."
```

Note its short id. Wait 30 seconds. Then stop the first of the two, wait 10 seconds, and stop the
second:

```
claude stop <first id>
```

```
claude stop <second id>
```

Wait 10 seconds, then press Ctrl+C in **terminal 1**. Remove both sessions:

```
claude rm <first id>
```

```
claude rm <second id>
```

**Hand back** `~/step4.jsonl`, and anything that went differently from the above. After you have
handed it back, tidy up:

```
rm -r ~/watchbill-probe ~/step4.jsonl
```

## Step 5: containers, when you next run two containers, or sit at the Mac

About 5 minutes on Linux, 5 on the Mac. Each of the two parts can be done alone.

`bookstore` stands for a project of yours that has AI-Containers, in `~/dev/bookstore`. Put your own
folder in its place. The probe is copied into the project folder, which a container sees as
`/workspace/bookstore`. `SANDBOX_COPIES=off` makes both containers use that folder itself, so the
files they write are in your folder afterwards.

If the project's work folder is a named volume (`SANDBOX_WORKDIR=@app`), the folder in the container is
`/workspace/app`, and its files do not land on the host. Use it in place of `/workspace/bookstore` below.
Two steps are different then, and both need the running container, whose name is printed at launch. Copy
the probe in when the container is up, from a terminal on the host, in the folder of this repository:

```
docker cp tools/probe/probe.py <container>:/workspace/app/watchbill-probe.py
```

And copy each result out before you leave the container: the steps below say when.

### Two containers of one group, on Linux

**Terminal 1**, in the folder of this repository:

```
cp tools/probe/probe.py ~/dev/bookstore/watchbill-probe.py
```

**Terminal 2**, container A:

```
cd ~/dev/bookstore/.ai-containers
SANDBOX_COPIES=off ./runme.sh
```

**Terminal 3**, container B, of the same project and so of the same group:

```
cd ~/dev/bookstore/.ai-containers
SANDBOX_COPIES=off ./runme.sh
```

When both containers are up, **terminal 1**, the host, for the load to compare with:

```
python3 tools/probe/probe.py --out ~/step5-linux-host.jsonl
```

Then **terminal 2**, inside container A:

```
cd /workspace/bookstore
python3 watchbill-probe.py --out step5-a.jsonl &
claude
```

Type `say hi`. Wait 30 seconds, then **terminal 3**, inside container B:

```
cd /workspace/bookstore
python3 watchbill-probe.py --out step5-b.jsonl &
claude
```

Type `say hi`. Leave both sessions open for 3 more minutes, then type `/exit` in each. In **terminal
2** and **terminal 3**, stop the probe, and stay in the container:

```
kill %1
```

**Only where the work folder is a named volume:** copy both results out, in a new terminal on the host:

```
docker cp <container A>:/workspace/app/step5-a.jsonl ~/
```

```
docker cp <container B>:/workspace/app/step5-b.jsonl ~/
```

Then remove them inside the containers, in **terminal 2** and in **terminal 3**:

```
rm -f watchbill-probe.py step5-a.jsonl step5-b.jsonl
```

In all cases, leave both containers, in **terminal 2** and **terminal 3**:

```
exit
```

Then press Ctrl+C in **terminal 1**.

### A container on the Mac, beside the Mac

The same project on the Mac, with this repository there too.

**Terminal 1**, in the folder of this repository:

```
cp tools/probe/probe.py ~/dev/bookstore/watchbill-probe.py
```

**Terminal 2**:

```
cd ~/dev/bookstore/.ai-containers
SANDBOX_COPIES=off ./runme.sh
```

When the container is up, **terminal 1**:

```
python3 tools/probe/probe.py --out ~/step5-mac-host.jsonl
```

**Terminal 2**, inside the container:

```
cd /workspace/bookstore
python3 watchbill-probe.py --out step5-mac-container.jsonl &
claude
```

Type `say hi`.

**Terminal 3**, a session on the Mac itself:

```
mkdir -p ~/watchbill-probe
cd ~/watchbill-probe
claude
```

Type `say hi`. Leave both sessions open for 3 minutes, then type `/exit` in each. In **terminal 2**,
stop the probe, and stay in the container:

```
kill %1
```

**Only where the work folder is a named volume:** copy the result out, in a new terminal on the Mac:

```
docker cp <container>:/workspace/app/step5-mac-container.jsonl ~/
```

Then remove it inside the container, in **terminal 2**:

```
rm -f watchbill-probe.py step5-mac-container.jsonl
```

In all cases, leave the container, in **terminal 2**:

```
exit
```

Then press Ctrl+C in **terminal 1**.

### Hand back and tidy up

The files are `~/step5-linux-host.jsonl`, `~/dev/bookstore/step5-a.jsonl`,
`~/dev/bookstore/step5-b.jsonl`, and from the Mac `~/step5-mac-host.jsonl` and
`~/dev/bookstore/step5-mac-container.jsonl`. What you copied out of a named volume is in your home
folder instead. After you have handed them back, on Linux:

```
rm -f ~/step5-linux-host.jsonl
rm -f ~/step5-a.jsonl
rm -f ~/step5-b.jsonl
rm -f ~/dev/bookstore/step5-a.jsonl
rm -f ~/dev/bookstore/step5-b.jsonl
rm -f ~/dev/bookstore/watchbill-probe.py
```

On the Mac:

```
rm -f ~/step5-mac-host.jsonl
rm -f ~/step5-mac-container.jsonl
rm -f ~/dev/bookstore/step5-mac-container.jsonl
rm -f ~/dev/bookstore/watchbill-probe.py
rm -rf ~/watchbill-probe
```

## If you ever hit a usage limit

Nobody can cause this on purpose. When a session says it reached the limit, start the probe at once,
leave it while the session waits or shows its menu, and hand back the file. Run it in the folder of
this repository:

```
python3 tools/probe/probe.py --out ~/limit.jsonl --seconds 120
```

After you have handed it back: `rm ~/limit.jsonl`.

## About the probe

```
python3 tools/probe/probe.py --out <file> [--seconds N]
```

Every 2 seconds it reads `claude agents --json` and the load, and appends one line of JSON when a
session changed or a load value moved by 5 points or more. Without `--seconds` it runs until Ctrl+C.
It needs Python 3 and `claude`, on Linux or macOS.

A line holds the time, and per session only `pid`, `kind`, `status`, `state`, `waitingFor`, and the
first 8 characters of the session id (`other` for an id of another shape). No name, folder, account,
or host name is written, and no error text. Look through a file before you hand it back.

Tests: `python3 -m unittest discover -s tools/probe`

Use a new `--out` file for each try: the probe appends.

