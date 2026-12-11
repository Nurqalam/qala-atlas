#!/usr/bin/env python3
"""Export the tracked QALA source tree, or verify an extracted source archive.

Python 3.10+ standard library only. Runtime databases, uploads, dependency
directories, checkout credentials and .git are never part of this export.
"""
from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys
import tempfile
import zipfile


ARCHIVE_ROOT = "QALA_Atlas"
MANIFEST_NAME = "PROJECT_MANIFEST.json"
CHECKSUM_NAME = "FILES_SHA256.txt"
GENERATED_NAMES = {MANIFEST_NAME, CHECKSUM_NAME, "SOURCE_STATE.json", "PROJECT_INVENTORY.md"}
DENIED_PARTS = {
    ".git", "node_modules", ".wrangler", ".sites-runtime", ".next", ".vinext",
    "dist", "out", "coverage", "outputs", "work", ".agents", ".codex",
    "__pycache__", ".pytest_cache", ".cache", ".venv", "venv", "uploads",
    "backups", "backup", "credentials", ".ssh", ".aws", ".azure",
}
DENIED_SUFFIXES = {".pem", ".key", ".pfx", ".p12", ".db", ".sqlite", ".sqlite3", ".log", ".pyc", ".tsbuildinfo", ".zip", ".bundle"}
TEXT_SUFFIXES = {".ts", ".tsx", ".js", ".mjs", ".cjs", ".py", ".json", ".jsonc", ".md", ".txt", ".yml", ".yaml", ".toml", ".sh", ".cmd", ".sql", ".css", ".html"}
SECRET_PATTERNS = [
    ("private key", re.compile(rb"-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----")),
    ("credential token", re.compile(rb"(?:gh[pousr]_|github_pat_|sk-proj-|sk_live_|AKIA)[A-Za-z0-9_-]{20,}")),
    ("credential URL", re.compile(rb"https?://[^/\s:@]+:[^/\s@]{3,}@")),
    ("npm credential", re.compile(rb"(?im)^\s*(?://[^\r\n]*:)?(?:_authToken|_auth|password)\s*=\s*(?!\$\{)[^\s]{12,}")),
    ("assigned credential", re.compile(rb"(?im)^\s*(?:export\s+)?[A-Z][A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]*\s*=\s*[\"']?(?!\$\{)[A-Za-z0-9_+/=-]{20,}")),
]


class ExportError(Exception):
    pass


def json_bytes(value: object) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8")


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def git(root: Path, *arguments: str) -> bytes:
    result = subprocess.run(["git", "-C", str(root), *arguments], capture_output=True, check=False,
                            env={**os.environ, "GIT_OPTIONAL_LOCKS": "0"})
    if result.returncode:
        # Do not print stderr: a remote URL or an environment value can occur there.
        raise ExportError(f"Git command failed: {' '.join(arguments[:2])} (exit {result.returncode}).")
    return result.stdout


def safe_relative(name: str) -> PurePosixPath:
    if not name or "\\" in name or "\x00" in name:
        raise ExportError(f"Invalid archive path: {name!r}")
    item = PurePosixPath(name)
    if item.is_absolute() or any(part in {"", ".", ".."} for part in name.split("/")):
        raise ExportError(f"Unsafe archive path: {name!r}")
    for part in item.parts:
        if any(character in part for character in '<>:"|?*') or part[-1:] in {" ", "."}:
            raise ExportError(f"Path cannot be restored safely on Windows: {name!r}")
        if re.match(r"^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)", part, re.IGNORECASE):
            raise ExportError(f"Reserved Windows path: {name!r}")
    return item


def exclusion_reason(name: str) -> str | None:
    item = safe_relative(name)
    parts = {part.casefold() for part in item.parts}
    if parts & DENIED_PARTS:
        return "runtime, dependency, credential or generated directory"
    lowered = item.name.casefold()
    if lowered.startswith((".env", ".dev.vars")) or lowered in {".ds_store", "thumbs.db", "next-env.d.ts", ".netrc", ".git-credentials"}:
        return "local environment or runtime file"
    if item.suffix.casefold() in DENIED_SUFFIXES:
        return "private state, key, cache or nested archive"
    if lowered in {value.casefold() for value in GENERATED_NAMES}:
        return "reserved generated inventory name"
    return None


def read_regular(root: Path, name: str) -> tuple[bytes, bool]:
    relative = safe_relative(name)
    current = root
    try:
        for part in relative.parts:
            current = current / part
            info = current.lstat()
            if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400):
                raise ExportError(f"Symlinks and Windows reparse points are not source files: {name}")
        info = current.stat()
        if not stat.S_ISREG(info.st_mode):
            raise ExportError(f"Not a regular file: {name}")
        data = current.read_bytes()
    except OSError as error:
        raise ExportError(f"Cannot read source file: {name} ({error.__class__.__name__}).") from error
    return data, bool(info.st_mode & stat.S_IXUSR)


def check_secrets(name: str, data: bytes) -> None:
    if PurePosixPath(name).suffix.casefold() not in TEXT_SUFFIXES and PurePosixPath(name).name != ".npmrc":
        return
    for label, pattern in SECRET_PATTERNS:
        if pattern.search(data):
            raise ExportError(f"Potential {label} in {name}; export stopped. Review this file before exporting. No value is printed.")


def tracked_files(root: Path) -> list[str]:
    files = []
    for entry in git(root, "ls-files", "--stage", "-z").split(b"\x00"):
        if not entry:
            continue
        meta, raw_name = entry.split(b"\t", 1)
        mode, _, stage = meta.decode("ascii").split()
        name = raw_name.decode("utf-8")
        safe_relative(name)
        if stage != "0":
            raise ExportError("Resolve all merge conflicts before exporting.")
        if mode not in {"100644", "100755"}:
            raise ExportError(f"Unsupported Git entry mode {mode}: {name}")
        files.append(name)
    return sorted(files)


def source_history(root: Path) -> list[dict]:
    result = []
    for line in git(root, "log", "--format=%H%x00%cI%x00%s", "HEAD").decode("utf-8").splitlines():
        commit, timestamp, subject = line.split("\x00", 2)
        version = None
        try:
            version = json.loads(git(root, "show", f"{commit}:package.json"))["version"]
        except (ExportError, json.JSONDecodeError, KeyError):
            pass
        result.append({"commit": commit, "committedAt": timestamp, "version": version, "subject": subject})
    return result


def category(name: str) -> str:
    if name.startswith("public/data/aktau/"):
        return "aktau_geometry_sources_and_evidence"
    if name.startswith("public/pdfjs/"):
        return "local_pdf_viewer_assets"
    if name.startswith("docs/"):
        return "documentation_and_progress"
    if name.startswith("tests/"):
        return "tests"
    if name.startswith(("drizzle/", "schema/")):
        return "database_schema_and_migrations"
    if name.startswith("public/"):
        return "other_static_assets"
    return "application_source_and_configuration"


def write_zip_entry(archive: zipfile.ZipFile, name: str, data: bytes, executable: bool = False) -> None:
    item = zipfile.ZipInfo(f"{ARCHIVE_ROOT}/{name}", date_time=(2026, 1, 1, 0, 0, 0))
    item.create_system = 3
    item.external_attr = (stat.S_IFREG | (0o755 if executable else 0o644)) << 16
    item.compress_type = zipfile.ZIP_DEFLATED
    archive.writestr(item, data, compresslevel=6)


def export_project(root: Path, output: Path, includes: list[str], allow_dirty: bool = False) -> dict:
    root = root.resolve(strict=True)
    output = output.resolve()
    if output == root or root in output.parents:
        raise ExportError("Write the ZIP outside the project directory so it cannot enter a later source export.")
    if output.exists():
        raise ExportError("The output ZIP already exists. Choose a new filename; existing archives are never overwritten.")
    if output.suffix.casefold() != ".zip":
        raise ExportError("The output filename must end with .zip.")
    dirty = bool(git(root, "status", "--porcelain=v1", "--untracked-files=no"))
    if dirty and not allow_dirty:
        raise ExportError("Tracked files differ from HEAD. Commit the project first or explicitly use --allow-dirty.")
    selected = {name: "git-tracked" for name in tracked_files(root)}
    for name in includes:
        name = safe_relative(name).as_posix()
        reason = exclusion_reason(name)
        if reason:
            raise ExportError(f"Cannot explicitly include {name}: {reason}.")
        selected.setdefault(name, "explicit-untracked")
    excluded = []
    for name in list(selected):
        reason = exclusion_reason(name)
        if reason:
            excluded.append({"path": name, "reason": reason})
            del selected[name]
    folded = {}
    for name in selected:
        if name.casefold() in folded:
            raise ExportError(f"Case-insensitive filename collision: {folded[name.casefold()]} / {name}")
        folded[name.casefold()] = name
    required = ["package.json", "package-lock.json", "vite.config.ts", ".openai/hosting.json", "START_QALA.cmd", "CHECK_QALA.cmd", "scripts/local-project.mjs", "scripts/wrangler.local.jsonc", "scripts/export-local-project.py", "docs/LOCAL_SETUP_WINDOWS.md", "docs/PROJECT_PROGRESS.md", "public/data/aktau/aktau-city.glb", "public/data/aktau/manifest.json", "public/data/aktau/LICENSE.txt"]
    missing = [name for name in required if name not in selected]
    if missing:
        raise ExportError(f"Required files are not selected: {', '.join(missing)}. Commit them or add an explicit --include for each file.")
    version = json.loads(read_regular(root, "package.json")[0])["version"]
    generated_at = datetime.now(timezone.utc).isoformat()
    source = {
        "project": "QALA Atlas", "version": version, "headCommit": git(root, "rev-parse", "HEAD").decode().strip(),
        "createdAt": generated_at, "trackedChangesIncluded": dirty,
        "explicitUntrackedPaths": [name for name, origin in sorted(selected.items()) if origin == "explicit-untracked"],
        "gitHistoryIncluded": False, "historyIndex": source_history(root),
        "runtimeDatabaseIncluded": False, "uploadedFilesIncluded": False, "dependenciesIncluded": False,
        "sourceSelection": "git ls-files plus explicitly named files; never a recursive working-directory copy",
        "excludedTrackedFiles": excluded,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(prefix="qala-source-", suffix=".zip", dir=output.parent)
    os.close(descriptor)
    temporary = Path(temporary_name)
    entries = []
    try:
        with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_DEFLATED, allowZip64=True) as archive:
            for name, origin in sorted(selected.items()):
                data, executable = read_regular(root, name)
                check_secrets(name, data)
                write_zip_entry(archive, name, data, executable)
                entries.append({"path": name, "bytes": len(data), "sha256": digest(data), "category": category(name), "origin": origin})
            counts = Counter(item["category"] for item in entries)
            sizes = Counter()
            for item in entries:
                sizes[item["category"]] += item["bytes"]
            inventory = [
                f"# QALA Atlas {version} · состав исходников", "", f"Сформировано: {generated_at}",
                f"Коммит: `{source['headCommit']}`", "", "| Группа | Файлов | Байтов |", "| --- | ---: | ---: |",
                *[f"| {name} | {counts[name]} | {sizes[name]} |" for name in sorted(counts)], "",
                "## Начало работы", "", "1. Откройте `docs/LOCAL_SETUP_WINDOWS.md`.",
                "2. Запустите `START_QALA.cmd` для локальной работы.",
                "3. Запустите `CHECK_QALA.cmd` для сборки, проверки типов и тестов.",
                "4. История функциональности: `docs/PROJECT_PROGRESS.md`; история коммитов: `SOURCE_STATE.json`.", "",
                "Геометрия Актау, сохранённые документы, фотографии, лицензии, исходные ссылки, PDF.js, код, тесты и миграции входят в состав.",
                "Данные опубликованной D1 и загруженные пользователями R2-файлы сюда не включены. Локальный запуск создаёт отдельную базу.",
                "Каталог `.git` отсутствует. Отдельный git bundle при его передаче содержит историю разработки.",
                "Полный список файлов и SHA-256: `PROJECT_MANIFEST.json` и `FILES_SHA256.txt`.", "",
            ]
            for name, data in [("SOURCE_STATE.json", json_bytes(source)), ("PROJECT_INVENTORY.md", "\n".join(inventory).encode("utf-8"))]:
                write_zip_entry(archive, name, data)
                entries.append({"path": name, "bytes": len(data), "sha256": digest(data), "category": "export_inventory", "origin": "generated"})
            metadata = {
                "format": "qala-local-source", "formatVersion": 1, "project": "QALA Atlas", "version": version,
                "createdAt": generated_at, "headCommit": source["headCommit"], "archiveRoot": ARCHIVE_ROOT,
                "fileCount": len(entries), "totalBytes": sum(item["bytes"] for item in entries),
                "source": source, "files": sorted(entries, key=lambda item: item["path"]),
                "integrityNote": "The manifest lists payload and generated inventory files. FILES_SHA256 also hashes the manifest; it does not hash itself. Hashes verify transfer integrity, not publisher identity.",
            }
            metadata_data = json_bytes(metadata)
            write_zip_entry(archive, MANIFEST_NAME, metadata_data)
            checksums = "".join(f"{item['sha256']}  {item['path']}\n" for item in metadata["files"])
            checksums += f"{digest(metadata_data)}  {MANIFEST_NAME}\n"
            write_zip_entry(archive, CHECKSUM_NAME, checksums.encode("utf-8"))
        with zipfile.ZipFile(temporary, "r") as archive:
            if archive.testzip() is not None:
                raise ExportError("ZIP integrity check failed.")
        # Link atomically, without replacing an archive that appeared concurrently.
        try:
            os.link(temporary, output)
        except FileExistsError as error:
            raise ExportError("The output ZIP appeared while exporting; it was not overwritten.") from error
        except OSError:
            with output.open("xb") as destination, temporary.open("rb") as incoming:
                while chunk := incoming.read(1024 * 1024):
                    destination.write(chunk)
        archive_hash = hashlib.sha256()
        with output.open("rb") as handle:
            while chunk := handle.read(1024 * 1024):
                archive_hash.update(chunk)
        checksum = output.with_suffix(output.suffix + ".sha256")
        with checksum.open("x", encoding="utf-8", newline="\n") as handle:
            handle.write(f"{archive_hash.hexdigest()}  {output.name}\n")
        return {"path": str(output), "version": version, "headCommit": source["headCommit"], "fileCount": len(entries) + 2, "bytes": output.stat().st_size, "sha256": archive_hash.hexdigest(), "excludedTrackedFiles": len(excluded)}
    finally:
        temporary.unlink(missing_ok=True)


def verify_project(root: Path) -> dict:
    root = root.resolve(strict=True)
    metadata_bytes, _ = read_regular(root, MANIFEST_NAME)
    metadata = json.loads(metadata_bytes)
    if metadata.get("format") != "qala-local-source" or metadata.get("formatVersion") != 1:
        raise ExportError("Unknown manifest format.")
    checksums, _ = read_regular(root, CHECKSUM_NAME)
    expected_manifest = f"{digest(metadata_bytes)}  {MANIFEST_NAME}"
    if expected_manifest not in checksums.decode("utf-8").splitlines():
        raise ExportError("Manifest checksum does not match FILES_SHA256.txt.")
    failures = []
    seen = set()
    for entry in metadata["files"]:
        name = safe_relative(entry["path"]).as_posix()
        if name.casefold() in seen:
            raise ExportError(f"Duplicate path in manifest: {name}")
        seen.add(name.casefold())
        try:
            data, _ = read_regular(root, name)
            if len(data) != entry["bytes"] or digest(data) != entry["sha256"]:
                failures.append(f"modified: {name}")
        except ExportError:
            failures.append(f"missing or unsafe: {name}")
    if failures:
        raise ExportError("Source verification failed:\n" + "\n".join(failures))
    return {"verified": True, "version": metadata["version"], "headCommit": metadata["headCommit"], "files": len(metadata["files"]) + 2}


def verify_archive(filename: Path, expected_sha256: str, compare_root: Path | None = None, expected_commit: str | None = None) -> dict:
    """Read a release ZIP in place. Never extract it, fetch Git objects or update a checkout."""
    if not re.fullmatch(r"[0-9a-fA-F]{64}", expected_sha256 or ""):
        raise ExportError("--sha256 must be the full SHA-256 received with the trusted release, not a value taken from inside the ZIP.")
    if expected_commit is not None and not re.fullmatch(r"[0-9a-f]{40}", expected_commit):
        raise ExportError("--expected-commit must be the full 40-character release commit.")
    filename = filename.resolve(strict=True)
    actual_hash = hashlib.sha256()
    # Keep the same open file for hashing and ZIP reads; no unchecked replacement
    # can be substituted by renaming a second file onto this path between steps.
    with filename.open("rb") as incoming:
        while chunk := incoming.read(1024 * 1024):
            actual_hash.update(chunk)
        if actual_hash.hexdigest() != expected_sha256.lower():
            raise ExportError("Source ZIP SHA-256 differs from the expected release hash.")
        incoming.seek(0)
        with zipfile.ZipFile(incoming) as archive:
            members: dict[str, zipfile.ZipInfo] = {}
            folded: dict[str, str] = {}
            for member in archive.infolist():
                if member.orig_filename != member.filename:
                    raise ExportError("A ZIP entry contains an invalid or truncated filename.")
                full = safe_relative(member.filename)
                if len(full.parts) < 2 or full.parts[0] != ARCHIVE_ROOT:
                    raise ExportError("Every ZIP entry must be a file under QALA_Atlas/.")
                name = safe_relative("/".join(full.parts[1:])).as_posix()
                if member.is_dir() or stat.S_IFMT(member.external_attr >> 16) not in {0, stat.S_IFREG}:
                    raise ExportError(f"Only regular files are allowed in a source ZIP: {name}")
                if member.flag_bits & 1:
                    raise ExportError(f"Encrypted ZIP entries are not supported: {name}")
                if name.casefold() in folded:
                    raise ExportError(f"Duplicate or Windows case-insensitive ZIP path: {name}")
                folded[name.casefold()] = name
                members[name] = member
            for name in members:
                for parent in PurePosixPath(name).parents:
                    if parent.as_posix() != "." and parent.as_posix().casefold() in folded:
                        raise ExportError(f"A ZIP path is both a file and a parent directory: {name}")

            def control(name: str) -> bytes:
                member = members.get(name)
                if member is None or member.file_size > 16 * 1024 * 1024:
                    raise ExportError(f"Missing or oversized release metadata: {name}")
                return archive.read(member)

            metadata_bytes = control(MANIFEST_NAME)
            metadata = json.loads(metadata_bytes)
            if not isinstance(metadata, dict) or metadata.get("format") != "qala-local-source" or metadata.get("formatVersion") != 1 or metadata.get("archiveRoot") != ARCHIVE_ROOT:
                raise ExportError("Unknown source archive manifest format.")
            commit = metadata.get("headCommit", "")
            if not isinstance(commit, str) or not re.fullmatch(r"[0-9a-f]{40}", commit) or expected_commit is not None and commit != expected_commit:
                raise ExportError("The source archive does not identify the expected release commit.")
            entries = metadata.get("files")
            if not isinstance(entries, list) or not entries:
                raise ExportError("The source manifest has no file inventory.")
            listed: dict[str, dict] = {}
            source_names: set[str] = set()
            seen: set[str] = set()
            total_bytes = 0
            for entry in entries:
                if not isinstance(entry, dict):
                    raise ExportError("A manifest file entry is not an object.")
                name = safe_relative(entry["path"]).as_posix()
                if name.casefold() in seen or name in {MANIFEST_NAME, CHECKSUM_NAME}:
                    raise ExportError(f"Duplicate or reserved manifest entry: {name}")
                seen.add(name.casefold())
                if type(entry.get("bytes")) is not int or entry["bytes"] < 0 or not re.fullmatch(r"[0-9a-f]{64}", entry.get("sha256", "")):
                    raise ExportError(f"Invalid size or hash in manifest: {name}")
                generated = name in {"SOURCE_STATE.json", "PROJECT_INVENTORY.md"}
                if entry.get("origin") != ("generated" if generated else "git-tracked"):
                    raise ExportError(f"Release files must be committed source or known generated inventory: {name}")
                if not generated:
                    if exclusion_reason(name):
                        raise ExportError(f"A source release contains excluded runtime or private state: {name}")
                    source_names.add(name)
                listed[name] = entry
                total_bytes += entry["bytes"]
            if set(members) != set(listed) | {MANIFEST_NAME, CHECKSUM_NAME}:
                raise ExportError("ZIP members differ from the complete manifest inventory (extra or missing files).")
            if metadata.get("fileCount") != len(entries) or metadata.get("totalBytes") != total_bytes:
                raise ExportError("Manifest file count or total size is inconsistent.")
            expected_checksums = "".join(f"{entry['sha256']}  {entry['path']}\n" for entry in entries)
            expected_checksums += f"{digest(metadata_bytes)}  {MANIFEST_NAME}\n"
            if control(CHECKSUM_NAME) != expected_checksums.encode("utf-8"):
                raise ExportError("FILES_SHA256.txt differs from the complete manifest and its checksum.")
            for name, entry in listed.items():
                member = members[name]
                if member.file_size != entry["bytes"]:
                    raise ExportError(f"ZIP size differs from manifest: {name}")
                content_hash = hashlib.sha256()
                with archive.open(member) as payload:
                    while chunk := payload.read(1024 * 1024):
                        content_hash.update(chunk)
                if content_hash.hexdigest() != entry["sha256"]:
                    raise ExportError(f"ZIP content differs from manifest: {name}")
            source = json.loads(control("SOURCE_STATE.json"))
            package = json.loads(control("package.json"))
            if not isinstance(source, dict) or not isinstance(package, dict) or not isinstance(metadata.get("version"), str):
                raise ExportError("Package version or source state is invalid.")
            if source != metadata.get("source") or source.get("headCommit") != commit or source.get("version") != metadata.get("version") or package.get("version") != metadata.get("version"):
                raise ExportError("Package version, source state and manifest identify different releases.")
            if source.get("trackedChangesIncluded") is not False or source.get("explicitUntrackedPaths") != []:
                raise ExportError("A release must come from committed source; dirty candidate exports cannot be installed as a release.")
            if not {"SOURCE_STATE.json", "PROJECT_INVENTORY.md"}.issubset(listed):
                raise ExportError("The release inventory is incomplete.")

            if compare_root is not None:
                compare_root = compare_root.resolve(strict=True)
                reported_root = Path(git(compare_root, "rev-parse", "--show-toplevel").decode().strip()).resolve(strict=True)
                if reported_root != compare_root:
                    raise ExportError("--compare-root must name the Git working-tree root.")
                if git(compare_root, "rev-parse", "HEAD").decode().strip() != commit:
                    raise ExportError("Working-tree HEAD differs from the source release commit.")
                if git(compare_root, "status", "--porcelain=v1", "--untracked-files=no"):
                    raise ExportError("Working-tree source or index differs from HEAD; no files were changed by this verifier.")
                tracked_source = set(tracked_files(compare_root))
                if any(exclusion_reason(name) is not None for name in tracked_source):
                    raise ExportError("The release Git tree tracks excluded runtime, private or generated files; it cannot be applied as a safe source-only update.")
                if tracked_source != source_names:
                    raise ExportError("Manifest source paths differ from all Git-tracked files (missing or extra tracked source).")
                for name in sorted(source_names):
                    data, _ = read_regular(compare_root, name)
                    if len(data) != listed[name]["bytes"] or digest(data) != listed[name]["sha256"]:
                        raise ExportError(f"Working-tree bytes differ from the source release: {name}")
    return {"verified": True, "stage": "working-tree" if compare_root is not None else "archive", "version": metadata["version"],
            "headCommit": commit, "sourceArchiveSha256": actual_hash.hexdigest(), "files": len(members), "sourceFiles": len(source_names),
            "trackedSourceCompared": compare_root is not None, "extracted": False, "filesChanged": False,
            "integrityNote": "The expected hash and commit must come from the trusted release. This check is not a digital signature."}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--output", type=Path, help="New ZIP path outside the project directory")
    mode.add_argument("--verify", type=Path, help="Verify an extracted QALA_Atlas directory")
    mode.add_argument("--verify-archive", type=Path, help="Verify a source ZIP without extracting or changing files")
    parser.add_argument("--sha256", help="Expected source ZIP SHA-256 from the trusted release (required for --verify-archive)")
    parser.add_argument("--expected-commit", help="Expected full release commit for --verify-archive")
    parser.add_argument("--compare-root", type=Path, help="Also compare every eligible Git-tracked file and HEAD in this existing checkout")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent)
    parser.add_argument("--include", action="append", default=[], help="One explicitly named untracked source file; repeat as needed")
    parser.add_argument("--allow-dirty", action="store_true", help="Record and include tracked changes that differ from HEAD")
    args = parser.parse_args()
    try:
        if args.verify_archive:
            if args.include or args.allow_dirty:
                raise ExportError("--include and --allow-dirty do not apply to release verification.")
            result = verify_archive(args.verify_archive, args.sha256 or "", args.compare_root, args.expected_commit)
        else:
            if args.sha256 or args.expected_commit or args.compare_root:
                raise ExportError("--sha256, --expected-commit and --compare-root require --verify-archive.")
            result = verify_project(args.verify) if args.verify else export_project(args.root, args.output, args.include, args.allow_dirty)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except (ExportError, OSError, ValueError, KeyError, UnicodeError, TypeError, zipfile.BadZipFile) as error:
        print(f"Export error: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
