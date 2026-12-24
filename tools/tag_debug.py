#!/usr/bin/env python3
"""Agent-friendly CLI for the OEPL TLSR8258 Debug Protocol.

Uses Python 3 stdlib only (no pip dependencies). Talks to the ESP32 AP HTTP API
(/debug_cmd, /debug_logs, /debug_logs/clear, /tag_ota, /get_db) so tags flashed
with DEBUG_PROTO=1 can be driven and inspected without modifying the AP.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import struct
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any, Dict, List, Optional, Tuple


DT_LOG = 0xD0
DT_BIN = 0xD1
DT_RESP = 0xD2
DT_NAMES = {DT_LOG: "LOG", DT_BIN: "BIN", DT_RESP: "RESP"}

OP_PING = 0xF0
OP_SET_POLL = 0xF1
OP_FLUSH_LOGS = 0xF2


def normalize_base_url(url: str) -> str:
    url = url.strip()
    if not url:
        raise ValueError("Missing AP base URL (--ap or OEPL_AP_URL)")
    if not url.startswith(("http://", "https://")):
        url = "http://" + url
    return url.rstrip("/")


def normalize_mac(mac: str) -> str:
    clean = mac.strip().replace(":", "").replace("-", "").upper()
    if len(clean) not in (12, 16) or not re.fullmatch(r"[0-9A-F]+", clean):
        raise ValueError(f"Invalid MAC address: {mac!r}")
    return clean


def parse_opcode(val: str) -> int:
    op = int(val.strip(), 0)
    if op < 0 or op > 255:
        raise ValueError(f"Opcode out of range (0..255): {val!r}")
    return op


def http_json(
    method: str,
    url: str,
    body: Optional[bytes] = None,
    content_type: Optional[str] = None,
    timeout: float = 15.0,
) -> Any:
    headers = {"Connection": "close"}
    if content_type:
        headers["Content-Type"] = content_type
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {exc.code} from {url}: {err_body}") from exc


def fetch_logs(
    base_url: str,
    mac: Optional[str] = None,
    since: int = 0,
    limit: int = 128,
) -> Tuple[int, List[Dict[str, Any]]]:
    params: Dict[str, str] = {"since": str(max(0, since)), "limit": str(max(1, min(128, limit)))}
    if mac:
        params["mac"] = mac
    url = f"{base_url}/debug_logs?{urllib.parse.urlencode(params)}"
    data = http_json("GET", url)
    latest_id = int(data.get("latest_id", 0))
    logs = list(data.get("logs", []))
    return latest_id, logs


def clear_logs(base_url: str, mac: Optional[str] = None) -> Dict[str, Any]:
    qs = f"?{urllib.parse.urlencode({'mac': mac})}" if mac else ""
    return http_json("POST", f"{base_url}/debug_logs/clear{qs}", body=b"")


def send_debug_cmd(
    base_url: str,
    mac: str,
    op: int,
    payload_bytes: Optional[bytes] = None,
    payload_text: Optional[str] = None,
    payload_hex: Optional[str] = None,
    next_checkin: Optional[int] = None,
    ttl: int = 10,
    ver: Optional[str] = None,
    force_binary: bool = False,
) -> Dict[str, Any]:
    raw_len = len(payload_bytes) if payload_bytes is not None else 0
    if force_binary or (payload_bytes is not None and raw_len > 2048):
        params: Dict[str, str] = {"mac": mac, "op": str(op), "ttl": str(ttl)}
        if next_checkin is not None and next_checkin > 0:
            params["next_checkin"] = str(next_checkin)
        if ver:
            params["ver"] = ver
        url = f"{base_url}/debug_cmd?{urllib.parse.urlencode(params)}"
        return http_json(
            "POST",
            url,
            body=payload_bytes or b"",
            content_type="application/octet-stream",
            timeout=20.0,
        )

    doc: Dict[str, Any] = {"mac": mac, "op": op, "ttl": ttl}
    if next_checkin is not None and next_checkin > 0:
        doc["next_checkin"] = next_checkin
    if ver:
        doc["ver"] = ver
    if payload_bytes is not None:
        if payload_bytes:
            doc["hex"] = payload_bytes.hex().upper()
    elif payload_hex is not None:
        doc["hex"] = payload_hex
    elif payload_text is not None:
        doc["text"] = payload_text
    body = json.dumps(doc).encode("utf-8")
    return http_json("POST", f"{base_url}/debug_cmd", body=body, content_type="application/json")


class ChunkReassembler:
    """Reassembles multi-part PKT_TAG_RETURN_DATA frames keyed by (mac, ver, datatype)."""

    def __init__(self) -> None:
        self._pending: Dict[Tuple[str, str, int], Dict[int, Dict[str, Any]]] = {}

    def feed(self, item: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        key = (
            str(item.get("mac", "")).upper(),
            str(item.get("ver", "")).lower(),
            int(item.get("datatype", 0)),
        )
        part = int(item.get("part", 0))
        is_final = bool(item.get("final", False))
        bucket = self._pending.setdefault(key, {})
        bucket[part] = item

        if not is_final:
            return None

        ordered_parts = [bucket[k] for k in sorted(bucket.keys())]
        del self._pending[key]

        raw = bytearray()
        for p in ordered_parts:
            hx = str(p.get("hex", ""))
            if hx:
                raw.extend(bytes.fromhex(hx))
        raw_bytes = bytes(raw)
        dtype = key[2]
        text = ""
        if dtype in (DT_LOG, DT_RESP):
            text = raw_bytes.decode("utf-8", errors="replace")
        elif all(32 <= b <= 126 or b in (9, 10, 13) for b in raw_bytes) and raw_bytes:
            text = raw_bytes.decode("ascii", errors="replace")

        last = ordered_parts[-1]
        return {
            "id": last.get("id"),
            "ts": last.get("ts"),
            "ts_ms": last.get("ts_ms"),
            "mac": key[0],
            "alias": last.get("alias", ""),
            "ver": key[1],
            "datatype": dtype,
            "type_name": DT_NAMES.get(dtype, f"0x{dtype:02X}"),
            "parts": len(ordered_parts),
            "len": len(raw_bytes),
            "rssi": last.get("rssi"),
            "lqi": last.get("lqi"),
            "hex": raw_bytes.hex().upper(),
            "text": text,
        }


def encode_multipart(fields: Dict[str, str], file_field: str, filename: str, data: bytes) -> Tuple[bytes, str]:
    boundary = f"----oepldbg{uuid.uuid4().hex}"
    parts: List[bytes] = []
    for k, v in fields.items():
        parts.append(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="{k}"\r\n\r\n'
            f"{v}\r\n".encode("utf-8")
        )
    parts.append(
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="{file_field}"; filename="{filename}"\r\n'
        f"Content-Type: application/octet-stream\r\n\r\n".encode("utf-8")
    )
    parts.append(data)
    parts.append(f"\r\n--{boundary}--\r\n".encode("utf-8"))
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def format_msg_line(m: Dict[str, Any]) -> str:
    body = m["text"] if m["text"] else (m["hex"] or "(empty)")
    return (
        f"[#{m['id']} {m['type_name']} ver={m['ver'][-8:]} "
        f"p={m['parts']} {m['len']}B rssi={m['rssi']} lqi={m['lqi']}] {body}"
    )


def wait_for_response(
    base_url: str,
    mac: str,
    since_id: int,
    target_ver: str,
    wait_sec: float,
    wait_extra: float = 0.0,
    until_regex: Optional[str] = None,
) -> Tuple[Optional[Dict[str, Any]], List[Dict[str, Any]], bool]:
    reasm = ChunkReassembler()
    cursor = since_id
    deadline = time.monotonic() + wait_sec
    resp_msg: Optional[Dict[str, Any]] = None
    extra_logs: List[Dict[str, Any]] = []
    pattern = re.compile(until_regex) if until_regex else None
    pattern_matched = pattern is None

    def stop_condition() -> bool:
        if resp_msg is None:
            return False
        if pattern is not None and not pattern_matched:
            return False
        return wait_extra <= 0.0

    extra_deadline: Optional[float] = None
    while True:
        _, rows = fetch_logs(base_url, mac=mac, since=cursor, limit=128)
        for row in rows:
            rid = int(row.get("id", 0))
            if rid > cursor:
                cursor = rid
            merged = reasm.feed(row)
            if merged is None:
                continue
            if merged["ver"] == target_ver.lower() and resp_msg is None:
                resp_msg = merged
                if pattern is not None and pattern.search(merged["text"]):
                    pattern_matched = True
            else:
                extra_logs.append(merged)
                if pattern is not None and pattern.search(merged["text"]):
                    pattern_matched = True

        if stop_condition():
            return resp_msg, extra_logs, True
        if resp_msg is not None and pattern_matched and wait_extra > 0.0:
            if extra_deadline is None:
                extra_deadline = time.monotonic() + wait_extra
            if time.monotonic() >= extra_deadline:
                return resp_msg, extra_logs, True
        if time.monotonic() >= deadline:
            return resp_msg, extra_logs, (resp_msg is not None and pattern_matched)
        time.sleep(0.3)


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="OEPL TLSR8258 Debug Protocol CLI")
    p.add_argument("--ap", default=os.environ.get("OEPL_AP_URL", ""), help="AP base URL (or env OEPL_AP_URL)")
    p.add_argument("--mac", default=os.environ.get("OEPL_TAG_MAC", ""), help="Target tag MAC (or env OEPL_TAG_MAC)")
    p.add_argument("--json", action="store_true", help="Emit machine-readable JSON output")
    sub = p.add_subparsers(dest="cmd", required=True)

    ps = sub.add_parser("send", help="Send a custom debug command (0x00..0xFF)")
    ps.add_argument("--op", required=True, help="Opcode (decimal or 0x hex)")
    grp = ps.add_mutually_exclusive_group()
    grp.add_argument("--text", help="UTF-8 text payload")
    grp.add_argument("--hex", help="Hex-encoded payload bytes")
    grp.add_argument("--file", help="Path to binary payload file (<=64 KB)")
    ps.add_argument("--next-checkin", type=int, default=None, help="Override nextCheckIn in seconds (1..3600)")
    ps.add_argument("--ttl", type=int, default=10, help="Queue TTL in minutes (default 10)")
    ps.add_argument("--ver", default=None, help="Optional explicit 16-hex dataVer")
    ps.add_argument("--wait", type=float, default=0.0, help="Wait up to N seconds for matching response")
    ps.add_argument("--wait-extra", type=float, default=0.0, help="Keep collecting logs for N extra seconds after response")
    ps.add_argument("--until", default=None, help="Continue waiting until a response/log matches REGEX")

    pp = sub.add_parser("ping", help="Send built-in DEBUG_OP_PING (0xF0)")
    pp.add_argument("--text", default="", help="Optional echo text")
    pp.add_argument("--wait", type=float, default=10.0, help="Wait seconds for pong (default 10)")

    ppl = sub.add_parser("poll", help="Configure fast-poll debug session (DEBUG_OP_SET_POLL 0xF1)")
    ppl.add_argument("--interval", type=int, required=True, help="Poll interval in seconds (0 disables, 1..60)")
    ppl.add_argument("--duration", type=int, required=True, help="Session duration in seconds (0 disables, 1..3600)")
    ppl.add_argument("--wait", type=float, default=10.0, help="Wait seconds for ack (default 10)")

    pl = sub.add_parser("logs", help="Read, follow, or clear tag return logs")
    pl.add_argument("--since", type=int, default=0, help="Only show log IDs > SINCE")
    pl.add_argument("--limit", type=int, default=64, help="Max raw chunks to fetch (1..128)")
    pl.add_argument("--follow", action="store_true", help="Continuously stream new logs")
    pl.add_argument("--clear", action="store_true", help="Clear AP debug log ring buffer")

    po = sub.add_parser("ota", help="Upload tag firmware via /tag_ota")
    po.add_argument("firmware", help="Path to tag .bin file")
    po.add_argument("--force", action="store_true", help="Skip IMAGE_TYPE check")
    po.add_argument("--ttl", type=int, default=15, help="OTA TTL in minutes (default 15)")
    po.add_argument("--wait", type=float, default=0.0, help="Wait up to N seconds for pending OTA to clear")
    return p


def main(argv: Optional[List[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        base_url = normalize_base_url(args.ap)
        mac = normalize_mac(args.mac) if args.mac else ""

        if args.cmd == "logs":
            if args.clear:
                res = clear_logs(base_url, mac=mac or None)
                if args.json:
                    print(json.dumps(res))
                else:
                    print("Logs cleared." + (f" (mac={mac})" if mac else ""))
                return 0
            reasm = ChunkReassembler()
            cursor = args.since
            while True:
                latest_id, rows = fetch_logs(base_url, mac=mac or None, since=cursor, limit=args.limit)
                merged_list: List[Dict[str, Any]] = []
                for row in rows:
                    rid = int(row.get("id", 0))
                    if rid > cursor:
                        cursor = rid
                    merged = reasm.feed(row)
                    if merged is not None:
                        merged_list.append(merged)
                if args.json:
                    if merged_list or not args.follow:
                        print(json.dumps({"latest_id": latest_id, "logs": merged_list}), flush=True)
                else:
                    for m in merged_list:
                        print(format_msg_line(m), flush=True)
                if not args.follow:
                    return 0
                time.sleep(0.5)

        if not mac:
            raise ValueError("Missing target tag MAC (--mac or OEPL_TAG_MAC)")

        if args.cmd == "ota":
            with open(args.firmware, "rb") as fh:
                fw_data = fh.read()
            fields = {"mac": mac, "ttl": str(args.ttl)}
            if args.force:
                fields["force"] = "1"
            body, ctype = encode_multipart(fields, "file", os.path.basename(args.firmware), fw_data)
            res = http_json("POST", f"{base_url}/tag_ota", body=body, content_type=ctype, timeout=30.0)
            if args.wait > 0:
                deadline = time.monotonic() + args.wait
                completed = False
                while time.monotonic() < deadline:
                    db = http_json("GET", f"{base_url}/get_db?{urllib.parse.urlencode({'mac': mac})}")
                    tags = db.get("tags", [])
                    if tags and int(tags[0].get("pending", 0)) == 0:
                        completed = True
                        break
                    time.sleep(1.0)
                res["completed"] = completed
                if args.json:
                    print(json.dumps(res))
                else:
                    print(json.dumps(res, indent=2))
                return 0 if completed else 2
            if args.json:
                print(json.dumps(res))
            else:
                print(json.dumps(res, indent=2))
            return 0

        if args.cmd == "send":
            op = parse_opcode(args.op)
            payload_bytes: Optional[bytes] = None
            force_bin = False
            if args.file:
                with open(args.file, "rb") as fh:
                    payload_bytes = fh.read()
                force_bin = True
            next_ci = args.next_checkin
            ttl = args.ttl
            ver = args.ver
            text = args.text
            hx = args.hex
            wait_sec = args.wait
            wait_extra = args.wait_extra
            until_re = args.until
        elif args.cmd == "ping":
            op = OP_PING
            payload_bytes = None
            force_bin = False
            next_ci = None
            ttl = 10
            ver = None
            text = args.text
            hx = None
            wait_sec = args.wait
            wait_extra = 0.0
            until_re = None
        elif args.cmd == "poll":
            op = OP_SET_POLL
            payload_bytes = struct.pack("<HH", max(0, args.interval), max(0, args.duration))
            force_bin = False
            next_ci = max(1, min(60, args.interval)) if args.interval > 0 else None
            ttl = 10
            ver = None
            text = None
            hx = None
            wait_sec = args.wait
            wait_extra = 0.0
            until_re = None
        else:
            raise ValueError(f"Unknown command: {args.cmd}")

        baseline_id, _ = fetch_logs(base_url, mac=mac, since=0, limit=1) if wait_sec > 0 else (0, [])
        send_res = send_debug_cmd(
            base_url,
            mac=mac,
            op=op,
            payload_bytes=payload_bytes,
            payload_text=text,
            payload_hex=hx,
            next_checkin=next_ci,
            ttl=ttl,
            ver=ver,
            force_binary=force_bin,
        )
        if wait_sec <= 0:
            if args.json:
                print(json.dumps(send_res))
            else:
                print(f"Queued op=0x{send_res['op']:02X} ver={send_res['ver']} bytes={send_res['bytes']}")
            return 0

        resp_msg, extra_logs, ok = wait_for_response(
            base_url,
            mac=mac,
            since_id=baseline_id,
            target_ver=str(send_res["ver"]),
            wait_sec=wait_sec,
            wait_extra=wait_extra,
            until_regex=until_re,
        )
        out = {"ok": ok, "cmd": send_res, "response": resp_msg, "logs": extra_logs}
        if args.json:
            print(json.dumps(out))
        else:
            print(f"Queued op=0x{send_res['op']:02X} ver={send_res['ver']} bytes={send_res['bytes']}")
            if resp_msg:
                print(format_msg_line(resp_msg))
            else:
                print("TIMEOUT waiting for response.")
            for m in extra_logs:
                print(format_msg_line(m))
        return 0 if ok else 2
    except Exception as exc:
        if args.json:
            print(json.dumps({"ok": False, "error": str(exc)}))
        else:
            print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
