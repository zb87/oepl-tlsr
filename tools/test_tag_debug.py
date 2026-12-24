#!/usr/bin/env python3
"""Unit tests for tools/tag_debug.py using a local mock AP HTTP server."""

from __future__ import annotations

import json
import subprocess
import sys
import threading
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List

TOOL = str(Path(__file__).resolve().parent / "tag_debug.py")


class MockApState:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.logs: List[Dict[str, Any]] = []
        self.next_id = 1
        self.last_cmd: Dict[str, Any] = {}
        self.last_raw: bytes = b""
        self.pending = 0


def make_handler(state: MockApState):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:  # noqa: A002
            return

        def _send_json(self, code: int, obj: Any) -> None:
            raw = json.dumps(obj).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _push_chunk(self, mac: str, ver: str, dtype: int, part: int, final: bool, payload: bytes) -> None:
            with state.lock:
                lid = state.next_id
                state.next_id += 1
                txt = payload.decode("utf-8", errors="replace") if dtype in (0xD0, 0xD2) else ""
                state.logs.append(
                    {
                        "id": lid,
                        "ts": 1700000000 + lid,
                        "ts_ms": lid * 100,
                        "mac": mac,
                        "alias": "BenchTag",
                        "rssi": -55,
                        "lqi": 140,
                        "ver": ver,
                        "datatype": dtype,
                        "part": part,
                        "final": final,
                        "len": len(payload),
                        "hex": payload.hex().upper(),
                        "text": txt,
                    }
                )

        def do_GET(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            qs = urllib.parse.parse_qs(parsed.query)
            if parsed.path == "/debug_logs":
                mac = qs.get("mac", [""])[0].upper()
                since = int(qs.get("since", ["0"])[0])
                limit = int(qs.get("limit", ["64"])[0])
                with state.lock:
                    rows = [m for m in state.logs if m["id"] > since and (not mac or m["mac"] == mac)]
                    latest = state.next_id - 1
                self._send_json(200, {"ok": True, "latest_id": latest, "logs": rows[-limit:]})
                return
            if parsed.path == "/get_db":
                mac = qs.get("mac", [""])[0].upper()
                self._send_json(200, {"tags": [{"mac": mac, "pending": state.pending}]})
                return
            self._send_json(404, {"ok": False})

        def do_POST(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            qs = urllib.parse.parse_qs(parsed.query)
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(length) if length > 0 else b""
            ct = self.headers.get("Content-Type", "")

            if parsed.path == "/debug_logs/clear":
                mac = qs.get("mac", [""])[0].upper()
                with state.lock:
                    if mac:
                        state.logs = [m for m in state.logs if m["mac"] != mac]
                    else:
                        state.logs.clear()
                self._send_json(200, {"ok": True})
                return

            if parsed.path == "/debug_cmd":
                if "application/json" in ct:
                    doc = json.loads(body.decode("utf-8"))
                    mac = doc["mac"].upper()
                    op = int(str(doc["op"]), 0)
                    raw_pld = bytes.fromhex(doc["hex"]) if "hex" in doc else doc.get("text", "").encode("utf-8")
                    ver = f"db6000{op:02x}{state.next_id:08x}"
                    state.last_cmd = doc
                    state.last_raw = raw_pld
                else:
                    mac = qs["mac"][0].upper()
                    op = int(qs["op"][0], 0)
                    raw_pld = body
                    ver = f"db6000{op:02x}{state.next_id:08x}"
                    state.last_cmd = {"mac": mac, "op": op, "bytes": len(body)}
                    state.last_raw = raw_pld

                if op == 0xF0:
                    self._push_chunk(mac, ver, 0xD2, 0, True, b"pong proto=1 hw=0x63")
                elif op == 0x01:
                    # Split into 2 chunks to test reassembly
                    mid = max(1, len(raw_pld) // 2)
                    self._push_chunk(mac, ver, 0xD2, 0, False, raw_pld[:mid])
                    self._push_chunk(mac, ver, 0xD2, 1, True, raw_pld[mid:])
                elif op == 0xF1:
                    self._push_chunk(mac, ver, 0xD2, 0, True, b"poll interval=2s duration=60s")
                elif op == 0x03:
                    self._push_chunk(mac, ver, 0xD2, 0, True, b"splash_started")
                    self._push_chunk(mac, "d000000000000099", 0xD0, 0, True, b"EPD done OK ms=1420 busy=0")

                self._send_json(200, {"ok": True, "mac": mac, "op": op, "ver": ver, "bytes": len(raw_pld), "ttl": 10})
                return

            if parsed.path == "/tag_ota":
                state.pending = 0
                self._send_json(200, {"ok": True, "bytes": len(body)})
                return

            self._send_json(404, {"ok": False})

    return Handler


class TagDebugCliTest(unittest.TestCase):
    def setUp(self) -> None:
        self.state = MockApState()
        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.state))
        self.port = self.srv.server_address[1]
        self.base_url = f"http://127.0.0.1:{self.port}"
        self.mac = "AABBCCFEFF010203"
        self.thread = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.srv.shutdown()
        self.srv.server_close()

    def _run(self, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, TOOL, "--ap", self.base_url, "--mac", self.mac, "--json", *args],
            capture_output=True,
            text=True,
            check=False,
        )

    def test_ping_and_poll(self) -> None:
        p = self._run("ping", "--wait", "3")
        self.assertEqual(p.returncode, 0, p.stderr + p.stdout)
        data = json.loads(p.stdout)
        self.assertTrue(data["ok"])
        self.assertIn("pong proto=1", data["response"]["text"])

        pl = self._run("poll", "--interval", "2", "--duration", "60", "--wait", "3")
        self.assertEqual(pl.returncode, 0, pl.stderr + pl.stdout)
        pdata = json.loads(pl.stdout)
        self.assertTrue(pdata["ok"])
        self.assertEqual(self.state.last_raw, b"\x02\x00\x3c\x00")

    def test_multipart_reassembly_and_until_regex(self) -> None:
        r = self._run("send", "--op", "0x01", "--text", "hello-multipart-world", "--wait", "3")
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        data = json.loads(r.stdout)
        self.assertTrue(data["ok"])
        self.assertEqual(data["response"]["parts"], 2)
        self.assertEqual(data["response"]["text"], "hello-multipart-world")

        u = self._run("send", "--op", "0x03", "--wait", "3", "--until", "EPD done")
        self.assertEqual(u.returncode, 0, u.stderr + u.stdout)
        udata = json.loads(u.stdout)
        self.assertTrue(udata["ok"])
        self.assertEqual(udata["response"]["text"], "splash_started")
        self.assertTrue(any("EPD done OK ms=1420" in m["text"] for m in udata["logs"]))

    def test_logs_and_clear(self) -> None:
        self._run("ping", "--wait", "3")
        lg = self._run("logs")
        self.assertEqual(lg.returncode, 0, lg.stderr + lg.stdout)
        ldata = json.loads(lg.stdout)
        self.assertGreaterEqual(len(ldata["logs"]), 1)

        cl = self._run("logs", "--clear")
        self.assertEqual(cl.returncode, 0, cl.stderr + cl.stdout)
        lg2 = self._run("logs")
        self.assertEqual(len(json.loads(lg2.stdout)["logs"]), 0)


if __name__ == "__main__":
    unittest.main()
