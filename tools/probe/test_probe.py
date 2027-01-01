"""Tests for what the probe leaves out and when it writes.

Run: python3 -m unittest discover -s tools/probe
"""

import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stderr
from unittest import mock

import probe

LONG_ID = "0123abcd-4567-89ab-cdef-0123456789ab"


class Clean(unittest.TestCase):
    def test_leaves_out_every_name_and_folder(self):
        raw = json.dumps([{
            "pid": 42, "kind": "interactive", "status": "waiting",
            "waitingFor": "input needed", "sessionId": LONG_ID,
            "name": "secret name", "cwd": "/home/someone/secret", "id": "abc",
            "startedAt": 1, "somethingNew": "secret too",
        }])
        self.assertEqual(probe.clean(raw), [{
            "pid": 42, "kind": "interactive", "status": "waiting",
            "waitingFor": "input needed", "sessionId": "0123abcd",
        }])

    def test_output_that_is_no_list_of_sessions_is_an_error_without_its_text(self):
        for raw in ("boom /home/someone", "{}", '["x"]', None):
            self.assertEqual(probe.clean(raw), {"error": True}, raw)

    def test_a_free_text_value_is_not_written(self):
        raw = json.dumps([{"kind": "background", "state": "/home/someone",
                           "waitingFor": "Bash(cat /etc/x)", "sessionId": None}])
        self.assertEqual(probe.clean(raw), [{
            "kind": "background", "state": "other", "waitingFor": "other",
        }])

    def test_a_session_id_of_another_shape_is_not_written(self):
        for value in ("/home/someone", "someone-s-laptop", "0123abcd", "0123abcg-4567", 7):
            raw = json.dumps([{"sessionId": value}])
            self.assertEqual(probe.clean(raw), [{"sessionId": "other"}], value)


def sample(status="busy", cpu=10):
    return {"agents": [{"status": status}], "cpu": cpu, "mem": 50, "disk": 60}


class Write(unittest.TestCase):
    def run_over(self, samples):
        out = io.StringIO()
        last = None
        for number, current in enumerate(samples):
            last = probe.write_if_changed(out, current, last, f"t{number}")
        return [json.loads(line) for line in out.getvalue().splitlines()]

    def test_writes_the_first_sample_with_the_time(self):
        self.assertEqual(self.run_over([sample()]), [{"t": "t0", **sample()}])

    def test_writes_nothing_while_nothing_changes(self):
        self.assertEqual(len(self.run_over([sample(), sample(), sample()])), 1)

    def test_writes_when_a_session_changes(self):
        lines = self.run_over([sample("busy"), sample("waiting")])
        self.assertEqual([line["t"] for line in lines], ["t0", "t1"])

    def test_load_has_to_move_by_five_points_since_the_last_line(self):
        lines = self.run_over([sample(cpu=c) for c in (10, 14, 13, 15, 12, 10)])
        self.assertEqual([line["cpu"] for line in lines], [10, 15, 10])

    def test_writes_when_a_load_value_appears_or_goes(self):
        lines = self.run_over([sample(cpu=None), sample(cpu=None), sample(cpu=1)])
        self.assertEqual(len(lines), 2)


class MovingLoad:
    """A load that changes at every reading, so that every sample is a line."""

    def __init__(self):
        self.readings = 0

    def cpu(self):
        self.readings += 10
        return self.readings

    def memory(self):
        return 50

    def disk(self):
        return 60


class ClaudeThatGivesNothing(unittest.TestCase):
    def record(self, script):
        """Records for a moment with only `script` as claude on the PATH."""
        with tempfile.TemporaryDirectory() as folder:
            if script is not None:
                claude = os.path.join(folder, "claude")
                with open(claude, "w", encoding="ascii") as file:
                    file.write("#!/bin/sh\n" + script + "\n")
                os.chmod(claude, 0o700)
            out = os.path.join(folder, "out.jsonl")
            with mock.patch.dict(os.environ, {"PATH": folder}), \
                    mock.patch("sys.argv", ["probe.py", "--out", out, "--seconds", "1"]), \
                    mock.patch.object(probe, "Load", MovingLoad), \
                    mock.patch.object(probe, "INTERVAL", 0.05), \
                    mock.patch.object(probe, "TIMEOUT", 0.2), \
                    redirect_stderr(io.StringIO()):
                probe.main()
            with open(out, encoding="utf-8") as file:
                return [json.loads(line) for line in file]

    def assert_errors_and_goes_on(self, script):
        lines = self.record(script)
        self.assertGreater(len(lines), 2)
        for line in lines:
            self.assertEqual(line["agents"], {"error": True})

    def test_a_missing_claude(self):
        self.assert_errors_and_goes_on(None)

    def test_a_failing_claude(self):
        self.assert_errors_and_goes_on("echo '[]'; echo /home/someone >&2; exit 1")

    def test_a_hanging_claude(self):
        self.assert_errors_and_goes_on("echo '[]'; exec /bin/sleep 30")


class Load(unittest.TestCase):
    def test_linux_memory_is_what_is_not_available(self):
        text = "MemTotal: 1000 kB\nMemFree: 100 kB\nMemAvailable: 250 kB\n"
        self.assertEqual(probe.linux_memory(text), 75)

    def test_linux_cpu_is_the_share_that_was_not_idle(self):
        before = "cpu  100 0 100 700 100 0 0 0 0 0\n"
        after = "cpu  150 0 150 750 150 0 0 0 0 0\n"
        self.assertEqual(probe.linux_cpu(before, after), 50)

    def test_mac_cpu_is_read_from_the_last_sample_of_top(self):
        text = ("CPU usage: 90.0% user, 5.0% sys, 5.0% idle\n"
                "CPU usage: 10.0% user, 5.0% sys, 85.0% idle\n")
        self.assertEqual(probe.mac_cpu(text), 15)

    def test_mac_memory_is_active_wired_and_compressed(self):
        text = ("Mach Virtual Memory Statistics: (page size of 100 bytes)\n"
                "Pages free: 5.\nPages active: 2.\nPages wired down: 1.\n"
                "Pages occupied by compressor: 1.\nPages inactive: 9.\n")
        self.assertEqual(probe.mac_memory(text, 1000), 40)


if __name__ == "__main__":
    unittest.main()
