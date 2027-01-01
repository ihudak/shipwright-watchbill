#!/usr/bin/env python3
"""Records what Claude Code tells about the sessions here, and the load.

Usage: python3 probe.py --out <file> [--seconds N]

Every 2 seconds it reads `claude agents --json` and the load, and appends one
JSON line when something changed. It writes no name, folder, account or host:
the findings are published. Python's standard library alone, Linux and macOS.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone

INTERVAL = 2.0
LOAD_STEP = 5  # percent: smaller moves of the load are no change
TIMEOUT = 20  # seconds a command may take
SESSION_ID = re.compile(r"[0-9a-fA-F]{8}-")

# Only these fields are written, and for the words only those Claude Code documents.
WORDS = {
    "kind": {"interactive", "background"},
    "status": {"busy", "waiting", "idle"},
    "state": {"working", "blocked", "done", "failed", "stopped"},
    "waitingFor": {"permission prompt", "input needed", "sandbox request",
                   "worker request", "dialog open"},
}


def clean(raw):
    """The sessions in the output of `claude agents --json`, without names."""
    try:
        entries = json.loads(raw)
        if not isinstance(entries, list):
            raise ValueError
        return [clean_entry(entry) for entry in entries]
    except (TypeError, ValueError, AttributeError):
        return {"error": True}


def clean_entry(entry):
    kept = {}
    if isinstance(entry.get("pid"), int):
        kept["pid"] = entry["pid"]
    for field, words in WORDS.items():
        value = entry.get(field)
        if value is not None:
            kept[field] = value if value in words else "other"
    session = entry.get("sessionId")
    if session is not None:
        known = isinstance(session, str) and SESSION_ID.match(session)
        kept["sessionId"] = session[:8] if known else "other"
    return kept


def changed(sample, last):
    if last is None or sample["agents"] != last["agents"]:
        return True
    for key in ("cpu", "mem", "disk"):
        now, before = sample[key], last[key]
        if now is None or before is None:
            if now != before:
                return True
        elif abs(now - before) >= LOAD_STEP:
            return True
    return False


def write_if_changed(out, sample, last, now):
    """Appends the sample when it differs. Returns the last sample written."""
    if not changed(sample, last):
        return last
    out.write(json.dumps({"t": now, **sample}) + "\n")
    out.flush()
    return sample


def output_of(command):
    """The command's output, or None. Error output is dropped: it can name things."""
    try:
        done = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              stdin=subprocess.DEVNULL, text=True, timeout=TIMEOUT,
                              env={**os.environ, "LC_ALL": "C"})
    except (OSError, subprocess.SubprocessError, UnicodeError):
        return None
    return done.stdout if done.returncode == 0 else None


def percent(part, whole):
    return round(100 * part / whole)


def linux_memory(meminfo):
    values = {line.split(":")[0]: int(line.split()[1]) for line in meminfo.splitlines() if line}
    return percent(values["MemTotal"] - values["MemAvailable"], values["MemTotal"])


def linux_cpu(before, after):
    """Share of CPU time between two readings of /proc/stat that was not idle."""
    def times(stat):
        # user nice system idle iowait irq softirq steal; guest time is in user.
        values = [int(v) for v in stat.split("\n", 1)[0].split()[1:9]]
        return sum(values), values[3] + values[4]
    total_before, idle_before = times(before)
    total_after, idle_after = times(after)
    total = total_after - total_before
    return percent(total - (idle_after - idle_before), total) if total > 0 else None


def mac_cpu(top):
    idle = re.findall(r"CPU usage:.*?([\d.]+)% idle", top or "")
    return round(100 - float(idle[-1])) if idle else None


def mac_memory(vm_stat, total_bytes):
    page = int(re.search(r"page size of (\d+) bytes", vm_stat).group(1))
    used = sum(int(re.search(rf"{name}:\s+(\d+)", vm_stat).group(1))
               for name in ("Pages active", "Pages wired down", "Pages occupied by compressor"))
    return percent(used * page, total_bytes)


def read(path):
    with open(path, encoding="ascii", errors="replace") as file:
        return file.read()


class Load:
    """CPU, memory and the disk of the home folder, in percent."""

    def __init__(self):
        self.stat = None
        if sys.platform != "darwin":
            self.stat = read("/proc/stat")
            time.sleep(0.5)

    def cpu(self):
        if sys.platform == "darwin":
            # The first sample of top is the average since boot: take the second.
            return mac_cpu(output_of(["top", "-l", "2", "-n", "0", "-s", "1"]))
        before, self.stat = self.stat, read("/proc/stat")
        return linux_cpu(before, self.stat)

    def memory(self):
        if sys.platform != "darwin":
            return linux_memory(read("/proc/meminfo"))
        try:
            return mac_memory(output_of(["vm_stat"]), int(output_of(["sysctl", "-n", "hw.memsize"])))
        except (TypeError, ValueError, AttributeError):
            return None

    def disk(self):
        usage = shutil.disk_usage(os.path.expanduser("~"))
        return percent(usage.used, usage.total)


def main():
    parser = argparse.ArgumentParser(description="Record Claude Code's sessions and the load.")
    parser.add_argument("--out", required=True, help="file to append to")
    parser.add_argument("--seconds", type=float, help="stop after this time (default: at Ctrl+C)")
    args = parser.parse_args()
    load = Load()
    last = None
    end = time.monotonic() + args.seconds if args.seconds is not None else float("inf")
    with open(args.out, "a", encoding="utf-8") as out:
        print("Recording. Ctrl+C stops." if args.seconds is None
              else f"Recording for {args.seconds:g} seconds.", file=sys.stderr)
        while time.monotonic() < end:
            started = time.monotonic()
            sample = {"agents": clean(output_of(["claude", "agents", "--json"])),
                      "cpu": load.cpu(), "mem": load.memory(), "disk": load.disk()}
            now = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
            last = write_if_changed(out, sample, last, now)
            time.sleep(max(0.0, min(started + INTERVAL, end) - time.monotonic()))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
