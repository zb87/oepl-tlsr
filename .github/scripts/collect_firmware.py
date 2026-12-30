#!/usr/bin/env python3
"""Collect, verify, and summarize built TLSR8258 firmware binaries and manifest.json."""

from __future__ import annotations

import argparse
import binascii
import datetime as dt
import hashlib
import json
import re
import shutil
import sys
from pathlib import Path

MAX_BANK_SIZE_BYTES = 128 * 1024  # 128 KB OTA bank ceiling
TELINK_BOOT_MAGIC = b"\x5d\x02"
TELINK_KNLT_MAGIC = b"KNLT"
TELINK_MFR_CODE = 0x1141
MANIFEST_SCHEMA_VERSION = 1

TARGETS = (
    {
        "target": "m3na",
        "path": "tag/bin/tlsr-oepl-m3na.bin",
        "hardware": 'Hanshow Stellar-M3N@ (2.13" BWR)',
        "hw_type": 0x45,
        "image_type": 0x0231,
        "kind": "tag",
    },
    {
        "target": "xm3na",
        "path": "tag/bin/tlsr-oepl-xm3na.bin",
        "hardware": 'Hanshow Stellar-XM3N@ (2.66" BWR)',
        "hw_type": 0x56,
        "image_type": 0x0226,
        "kind": "tag",
    },
    {
        "target": "xl3na",
        "path": "tag/bin/tlsr-oepl-xl3na.bin",
        "hardware": 'Hanshow Stellar-XL3N@ (4.2" BWR)',
        "hw_type": 0x63,
        "image_type": 0x0242,
        "kind": "tag",
    },
    {
        "target": "endor0420",
        "path": "tag/bin/tlsr-oepl-endor0420.bin",
        "hardware": 'BLOZI Endor 4.2" BWR',
        "hw_type": 0x63,
        "image_type": 0x0243,
        "kind": "tag",
    },
    {
        "target": "endor0750",
        "path": "tag/bin/tlsr-oepl-endor0750.bin",
        "hardware": 'BLOZI Endor 7.5" BWR (1-byte CDI)',
        "hw_type": 0x36,
        "image_type": 0x0244,
        "kind": "tag",
    },
    {
        "target": "endor0750-nfc",
        "path": "tag/bin/tlsr-oepl-endor0750-nfc.bin",
        "hardware": 'BLOZI Endor 7.5" NFC BWR (UC8179)',
        "hw_type": 0x36,
        "image_type": 0x0245,
        "kind": "tag",
    },
    {
        "target": "ap-radio",
        "path": "ap-radio/bin/oepl_tlsr_ap.bin",
        "hardware": "TLSR8258 AP Radio Coprocessor (1 Mbaud)",
        "hw_type": 0xF8,
        "image_type": 0x02F8,
        "kind": "ap",
    },
)


def parse_define_int(header_text: str, macro: str, path: Path) -> int:
    match = re.search(
        rf"^\s*#define\s+{re.escape(macro)}\s+(0x[0-9a-fA-F]+|\d+)\b",
        header_text,
        re.MULTILINE,
    )
    if not match:
        raise ValueError(f"Could not find #define {macro} in {path}")
    return int(match.group(1), 0)


def parse_versions(repo_root: Path) -> dict[str, object]:
    tag_header = repo_root / "tag" / "src" / "version_cfg.h"
    tag_text = tag_header.read_text(encoding="utf-8")
    app_release = parse_define_int(tag_text, "APP_RELEASE", tag_header)
    app_build = parse_define_int(tag_text, "APP_BUILD", tag_header)
    stack_release = parse_define_int(tag_text, "STACK_RELEASE", tag_header)
    stack_build = parse_define_int(tag_text, "STACK_BUILD", tag_header)

    for name, val in (
        ("APP_RELEASE", app_release),
        ("APP_BUILD", app_build),
        ("STACK_RELEASE", stack_release),
        ("STACK_BUILD", stack_build),
    ):
        if not (0 <= val <= 0xFF):
            raise ValueError(f"{tag_header}: {name}={val} out of uint8 range (0..255)")

    tag_version = f"{app_release}.{app_build:02d}"
    tag_sw_version = (app_release << 8) | app_build
    tag_file_version = (app_release << 24) | (app_build << 16) | (stack_release << 8) | stack_build

    ap_header = repo_root / "ap-radio" / "src" / "version_cfg.h"
    ap_text = ap_header.read_text(encoding="utf-8")
    ap_major = parse_define_int(ap_text, "AP_VER_MAJOR", ap_header)
    ap_minor = parse_define_int(ap_text, "AP_VER_MINOR", ap_header)
    ap_patch = parse_define_int(ap_text, "AP_VER_PATCH", ap_header)

    for name, val, limit in (
        ("AP_VER_MAJOR", ap_major, 0xFF),
        ("AP_VER_MINOR", ap_minor, 0xFF),
        ("AP_VER_PATCH", ap_patch, 0xFFFF),
    ):
        if not (0 <= val <= limit):
            raise ValueError(f"{ap_header}: {name}={val} out of range (0..{limit})")

    ap_version = f"{ap_major}.{ap_minor}.{ap_patch}"
    ap_fw_version = (ap_major << 8) | ap_minor
    ap_file_version = (ap_major << 24) | (ap_minor << 16) | ap_patch

    return {
        "tag_version": tag_version,
        "tag_sw_version": tag_sw_version,
        "tag_file_version": tag_file_version,
        "ap_version": ap_version,
        "ap_fw_version": ap_fw_version,
        "ap_file_version": ap_file_version,
    }


def verify_binary(
    src_path: Path,
    expected_image_type: int,
    expected_file_version: int,
) -> tuple[int, int, str]:
    if not src_path.is_file():
        raise FileNotFoundError(f"Missing firmware binary: {src_path}")

    data = src_path.read_bytes()
    size = len(data)
    if size < 64:
        raise ValueError(f"{src_path}: invalid size {size} bytes (must be >= 64)")
    if size > MAX_BANK_SIZE_BYTES:
        raise ValueError(
            f"{src_path}: size {size} bytes exceeds 128 KB OTA bank limit ({MAX_BANK_SIZE_BYTES} bytes)"
        )
    if (size % 16) != 4:
        raise ValueError(f"{src_path}: size {size} bytes is not 16-byte aligned + 4-byte CRC")

    magic = data[6:8]
    if magic != TELINK_BOOT_MAGIC:
        raise ValueError(f"{src_path}: bad Telink boot magic {magic.hex()} (expected 5d02)")

    knlt = data[8:12]
    if knlt != TELINK_KNLT_MAGIC:
        raise ValueError(f"{src_path}: bad Telink KNLT signature {knlt!r}")

    mfr_code = int.from_bytes(data[0x12:0x14], "little")
    if mfr_code != TELINK_MFR_CODE:
        raise ValueError(
            f"{src_path}: unexpected manufacturer code 0x{mfr_code:04X} (expected 0x{TELINK_MFR_CODE:04X})"
        )

    image_type = int.from_bytes(data[0x14:0x16], "little")
    if image_type != expected_image_type:
        raise ValueError(
            f"{src_path}: unexpected IMAGE_TYPE 0x{image_type:04X} (expected 0x{expected_image_type:04X})"
        )

    file_version = int.from_bytes(data[0x02:0x06], "little")
    if file_version != expected_file_version:
        raise ValueError(
            f"{src_path}: FILE_VERSION mismatch in header (0x{file_version:08X} != 0x{expected_file_version:08X})"
        )

    header_len = int.from_bytes(data[0x18:0x1C], "little")
    if header_len != size:
        raise ValueError(
            f"{src_path}: patched length mismatch in header ({header_len} != actual {size})"
        )

    expected_crc = binascii.crc32(data[:-4]) ^ 0xFFFFFFFF
    actual_crc = int.from_bytes(data[-4:], "little")
    if expected_crc != actual_crc:
        raise ValueError(
            f"{src_path}: CRC-32 mismatch (header 0x{actual_crc:08X} != computed 0x{expected_crc:08X})"
        )

    sha256 = hashlib.sha256(data).hexdigest()
    return size, actual_crc, sha256


def format_size(size: int) -> str:
    return f"{size:,} B ({size / 1024:.1f} KiB)"


def build_manifest_base(
    entries: list[dict[str, object]],
    versions: dict[str, object],
    repo: str,
    commit: str,
    built_at_iso: str,
) -> dict[str, object]:
    ap_entry = next(e for e in entries if e["kind"] == "ap")
    tag_entries = [e for e in entries if e["kind"] == "tag"]

    ap_file_version = int(versions["ap_file_version"])
    ap_fw_version = int(versions["ap_fw_version"])
    tag_file_version = int(versions["tag_file_version"])
    tag_sw_version = int(versions["tag_sw_version"])

    return {
        "schema_version": MANIFEST_SCHEMA_VERSION,
        "repo": repo,
        "channel": "",
        "release_tag": "",
        "commit": commit,
        "built_at": built_at_iso,
        "ap_radio": {
            "target": ap_entry["target"],
            "version": versions["ap_version"],
            "fw_version": ap_fw_version,
            "fw_version_hex": f"0x{ap_fw_version:04X}",
            "file_version": ap_file_version,
            "file_version_hex": f"0x{ap_file_version:08X}",
            "hw_type": ap_entry["hw_type"],
            "hw_type_hex": f"0x{int(ap_entry['hw_type']):02X}",
            "image_type": ap_entry["image_type"],
            "image_type_hex": f"0x{int(ap_entry['image_type']):04X}",
            "filename": ap_entry["filename"],
            "url": "",
            "size": ap_entry["size"],
            "crc32": ap_entry["crc32"],
            "crc32_hex": f"0x{int(ap_entry['crc32']):08X}",
            "sha256": ap_entry["sha256"],
        },
        "tags": [
            {
                "target": e["target"],
                "hardware": e["hardware"],
                "version": versions["tag_version"],
                "sw_version": tag_sw_version,
                "sw_version_hex": f"0x{tag_sw_version:04X}",
                "file_version": tag_file_version,
                "file_version_hex": f"0x{tag_file_version:08X}",
                "hw_type": e["hw_type"],
                "hw_type_hex": f"0x{int(e['hw_type']):02X}",
                "image_type": e["image_type"],
                "image_type_hex": f"0x{int(e['image_type']):04X}",
                "filename": e["filename"],
                "url": "",
                "size": e["size"],
                "crc32": e["crc32"],
                "crc32_hex": f"0x{int(e['crc32']):08X}",
                "sha256": e["sha256"],
            }
            for e in tag_entries
        ],
    }


def finalize_manifest(base_path: Path, release_tag: str, channel: str, out_path: Path) -> None:
    manifest = json.loads(base_path.read_text(encoding="utf-8"))
    repo = manifest["repo"]
    dl_prefix = f"https://github.com/{repo}/releases/download/{release_tag}"

    manifest["channel"] = channel
    manifest["release_tag"] = release_tag
    manifest["ap_radio"]["url"] = f"{dl_prefix}/{manifest['ap_radio']['filename']}"
    for tag in manifest["tags"]:
        tag["url"] = f"{dl_prefix}/{tag['filename']}"

    out_path.parent.mkdir(parents=True, exist_ok=True)
    rendered = json.dumps(manifest, indent=2) + "\n"
    out_path.write_text(rendered, encoding="utf-8")
    print(f"Wrote {out_path} ({len(rendered.encode('utf-8'))} B) for tag={release_tag} channel={channel}")


def build_notes(
    entries: list[dict[str, object]],
    versions: dict[str, object],
    repo: str,
    commit: str,
    ref_name: str,
    timestamp_utc: str,
) -> str:
    short_commit = commit[:7] if commit else "unknown"
    tag_ver = str(versions["tag_version"])
    tag_sw = int(versions["tag_sw_version"])
    ap_ver = str(versions["ap_version"])
    ap_fv = int(versions["ap_file_version"])

    lines = [
        "## TLSR8258 Pre-built Firmware",
        "",
        f"- **Tag Firmware Version:** `v{tag_ver}` (`0x{tag_sw:04X}`)",
        f"- **AP Radio Firmware Version:** `v{ap_ver}` (`0x{ap_fv:08X}`)",
        f"- **Ref:** `{ref_name or 'unknown'}`",
        f"- **Commit:** `{short_commit}`" + (f" (`{commit}`)" if commit and commit != short_commit else ""),
        f"- **Built (UTC):** `{timestamp_utc}`",
        "",
        "| Target | Hardware | `hwType` | `IMAGE_TYPE` | File | Size | SHA-256 |",
        "| :--- | :--- | :---: | :---: | :--- | ---: | :--- |",
    ]
    for entry in entries:
        sha_short = str(entry["sha256"])[:12]
        hw_type_hex = f"0x{int(entry['hw_type']):02X}"
        image_type_hex = f"0x{int(entry['image_type']):04X}"
        lines.append(
            f"| `{entry['target']}` | {entry['hardware']} | `{hw_type_hex}` | `{image_type_hex}` "
            f"| `{entry['filename']}` | {format_size(int(entry['size']))} | `{sha_short}` |"
        )
    lines.extend(
        [
            "",
            "### Verification, Manifest & Flashing",
            "",
            "- Verify downloaded binaries with `sha256sum -c SHA256SUMS.txt`.",
            f"- Machine-readable OTA manifest: `manifest.json` (stable CDN URL: `https://github.com/{repo}/releases/latest/download/manifest.json`).",
            f"- Tag flashing (SWS / wireless OTA): see [`tag/README.md`](https://github.com/{repo}/blob/main/tag/README.md).",
            f"- AP radio flashing (SWS / UART OTA): see [`ap-radio/README.md`](https://github.com/{repo}/blob/main/ap-radio/README.md).",
            "",
            "> ESP32 host firmware is not included because it depends on your specific ESP32 board configuration (ESPHome component under `esphome/`).",
            "",
        ]
    )
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Collect and verify TLSR8258 firmware binaries.")
    parser.add_argument("--finalize-manifest", default="", help="Path to manifest_base.json to finalize")
    parser.add_argument("--release-tag", default="", help="GitHub Release tag for finalized manifest URLs")
    parser.add_argument("--channel", choices=("stable", "prerelease"), default="stable", help="Release channel")
    parser.add_argument("--out", default="", help="Output path for finalized manifest.json")

    parser.add_argument("--repo-root", default=".", help="Repository root directory (default: .)")
    parser.add_argument("--repo", default="zb87/oepl-tlsr", help="GitHub owner/repo slug")
    parser.add_argument("--dist-dir", default="dist", help="Output directory for collected assets")
    parser.add_argument("--notes-out", default="release_notes.md", help="Output Markdown notes path")
    parser.add_argument("--manifest-base-out", default="", help="Output path for manifest_base.json")
    parser.add_argument("--versions-out", default="", help="Output path for versions.env")
    parser.add_argument("--summary-out", default="", help="Optional path to append Markdown summary")
    parser.add_argument("--commit", default="", help="Git commit SHA")
    parser.add_argument("--ref-name", default="", help="Git ref name (branch or tag)")
    args = parser.parse_args()

    if args.finalize_manifest:
        if not args.release_tag or not args.out:
            raise ValueError("--finalize-manifest requires --release-tag and --out")
        finalize_manifest(Path(args.finalize_manifest), args.release_tag, args.channel, Path(args.out))
        return 0

    repo_root = Path(args.repo_root).resolve()
    dist_dir = Path(args.dist_dir)
    notes_out = Path(args.notes_out)

    versions = parse_versions(repo_root)

    if dist_dir.exists():
        shutil.rmtree(dist_dir)
    dist_dir.mkdir(parents=True, exist_ok=True)

    entries: list[dict[str, object]] = []
    sha_lines: list[str] = []

    for spec in TARGETS:
        src_path = repo_root / str(spec["path"])
        expected_fv = int(
            versions["ap_file_version"] if spec["kind"] == "ap" else versions["tag_file_version"]
        )
        size, crc32, sha256 = verify_binary(src_path, int(spec["image_type"]), expected_fv)
        filename = src_path.name
        shutil.copy2(src_path, dist_dir / filename)
        sha_lines.append(f"{sha256}  {filename}")
        entries.append(
            {
                "target": spec["target"],
                "hardware": spec["hardware"],
                "hw_type": spec["hw_type"],
                "image_type": spec["image_type"],
                "kind": spec["kind"],
                "filename": filename,
                "size": size,
                "crc32": crc32,
                "sha256": sha256,
            }
        )
        print(
            f"OK  {filename:<28s} {size:6d} B  img=0x{int(spec['image_type']):04X} "
            f"crc=0x{crc32:08X} sha256={sha256[:12]}"
        )

    checksums_path = dist_dir / "SHA256SUMS.txt"
    checksums_path.write_text("\n".join(sha_lines) + "\n", encoding="utf-8")

    now_utc = dt.datetime.now(dt.timezone.utc)
    timestamp_utc = now_utc.strftime("%Y-%m-%d %H:%M:%S UTC")
    built_at_iso = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")

    notes = build_notes(entries, versions, args.repo, args.commit, args.ref_name, timestamp_utc)
    notes_out.parent.mkdir(parents=True, exist_ok=True)
    notes_out.write_text(notes, encoding="utf-8")

    if args.manifest_base_out:
        manifest_base = build_manifest_base(entries, versions, args.repo, args.commit, built_at_iso)
        mb_path = Path(args.manifest_base_out)
        mb_path.parent.mkdir(parents=True, exist_ok=True)
        mb_path.write_text(json.dumps(manifest_base, indent=2) + "\n", encoding="utf-8")

    if args.versions_out:
        tag_ver = str(versions["tag_version"])
        ap_ver = str(versions["ap_version"])
        auto_tag = f"fw-tag{tag_ver}-ap{ap_ver}"
        title = f"TLSR8258 Firmware — Tag v{tag_ver} / AP v{ap_ver}"
        versions_text = (
            f"TAG_VERSION={tag_ver}\n"
            f"AP_VERSION={ap_ver}\n"
            f"AUTO_RELEASE_TAG={auto_tag}\n"
            f"RELEASE_TITLE={json.dumps(title, ensure_ascii=False)}\n"
        )
        v_path = Path(args.versions_out)
        v_path.parent.mkdir(parents=True, exist_ok=True)
        v_path.write_text(versions_text, encoding="utf-8")

    if args.summary_out:
        summary_path = Path(args.summary_out)
        summary_path.parent.mkdir(parents=True, exist_ok=True)
        with summary_path.open("a", encoding="utf-8") as fh:
            fh.write(notes)

    print(
        f"Collected {len(entries)} binaries (Tag v{versions['tag_version']}, AP v{versions['ap_version']}) "
        f"into {dist_dir}/ and wrote {checksums_path} + {notes_out}"
    )
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:  # pragma: no cover - CLI error reporting
        print(f"ERROR: {exc}", file=sys.stderr)
        raise SystemExit(1)
