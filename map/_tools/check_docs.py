#!/usr/bin/env python3
"""Check ICM documentation health across the repository. Exit 1 on errors.

    python3 -I map/_tools/check_docs.py

Checks:
  1. Relative links across the repo via map/_tools/links.py
  2. No hardcoded local file:/// links in markdown files
  3. Every map/ object/process card's `entity` exists and `src/...:line` citations are in-bounds
  4. Stale detection: fails if an object card's `entity` changed in git between `verified_commit` and HEAD
  5. Every map/objects/<cluster>/_index.md lists all cards in that cluster
Standard library only.
"""
import re
import subprocess
import sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

SKIP_DIRS = {".git", "node_modules", "_archive", "_templates", "out", "release", ".agent-data", ".abpp"}
NOT_NOTES = {"_index.md", "index.md", "log.md", "context.md", "agents.md", "claude.md", "gemini.md"}
LOCAL_FILE_URI = re.compile(r"\]\(file:///(?:home|Users|[A-Za-z]:)/[^)]+\)")
SRC_LINE_CITE = re.compile(r"\b(src/[A-Za-z0-9_./-]+\.[a-z]+):(\d+)(?:-(\d+))?")


def split_frontmatter(text: str):
    if text.startswith("---"):
        end = text.find("\n---", 3)
        if end != -1:
            return text[3:end], text[end + 4:]
    return "", text


def fm_field(front: str, name: str) -> str:
    m = re.search(rf"^{name}:\s*(.+)$", front, re.M)
    if not m:
        return ""
    val = m.group(1).strip()
    if val[:1] not in "\"'":
        val = re.split(r"\s+#", val, maxsplit=1)[0].strip()
    return val.strip("\"'")


def iter_md_files(root: Path):
    for p in sorted(root.rglob("*.md")):
        rel = p.relative_to(root)
        if any(part in SKIP_DIRS or part.startswith(".") for part in rel.parts[:-1]):
            continue
        yield p


def git_changed_since(root: Path, commit: str, rel_path: str) -> bool:
    if not commit:
        return False
    res = subprocess.run(
        ["git", "diff", "--name-only", f"{commit}..HEAD", "--", rel_path],
        cwd=root,
        capture_output=True,
        text=True,
    )
    return res.returncode == 0 and bool(res.stdout.strip())


def main() -> int:
    map_root = Path(__file__).resolve().parent.parent
    repo_root = map_root.parent
    errors: list[str] = []
    warnings: list[str] = []

    # 1. Run links.py on repo root
    links_script = map_root / "_tools" / "links.py"
    if links_script.is_file():
        res = subprocess.run(
            [sys.executable, "-I", str(links_script), str(repo_root)],
            cwd=repo_root,
            capture_output=True,
            text=True,
        )
        if res.returncode != 0:
            errors.append(f"links.py failed:\n{(res.stdout + res.stderr).strip()}")

    # 2. Forbid hardcoded local file:/// links in markdown
    for md in iter_md_files(repo_root):
        text = md.read_text(encoding="utf-8-sig", errors="replace")
        rel = md.relative_to(repo_root).as_posix()
        for lineno, line in enumerate(text.splitlines(), 1):
            if LOCAL_FILE_URI.search(line):
                errors.append(f"{rel}:{lineno}: hardcoded local file:/// link (use a relative path)")

    # 3 & 4. Check map object & process cards
    cards = sorted(
        list((map_root / "objects").rglob("*.md")) + list((map_root / "processes").glob("*.md"))
    )
    for card in cards:
        if card.name.lower() in NOT_NOTES:
            continue
        rel = card.relative_to(repo_root).as_posix()
        text = card.read_text(encoding="utf-8-sig", errors="replace")
        front, body = split_frontmatter(text)
        card_type = fm_field(front, "type")
        status = fm_field(front, "status")
        entity = fm_field(front, "entity")
        verified_commit = fm_field(front, "verified_commit")

        if card_type == "object":
            if not entity:
                errors.append(f"{rel}: missing `entity:` in frontmatter")
            elif not (repo_root / entity).is_file():
                errors.append(f"{rel}: entity file not found: {entity}")
            elif status == "verified" and verified_commit:
                if git_changed_since(repo_root, verified_commit, entity):
                    errors.append(
                        f"{rel}: STALE — `{entity}` changed since verified_commit `{verified_commit}` (run icm-sync)"
                    )

        # Verify every src/...:line citation is in-bounds
        for m in SRC_LINE_CITE.finditer(body):
            src_rel, start_s, end_s = m.group(1), m.group(2), m.group(3)
            src_path = repo_root / src_rel
            if not src_path.is_file():
                errors.append(f"{rel}: cited file does not exist: {src_rel}")
                continue
            line_count = len(src_path.read_text(encoding="utf-8", errors="replace").splitlines())
            start = int(start_s)
            end = int(end_s) if end_s else start
            if start < 1 or end > line_count:
                errors.append(f"{rel}: out-of-range citation {src_rel}:{start_s} (file has {line_count} lines)")

    # 5. Check cluster _index.md completeness
    objects_dir = map_root / "objects"
    if objects_dir.is_dir():
        for cluster in sorted(d for d in objects_dir.iterdir() if d.is_dir()):
            index_file = cluster / "_index.md"
            expected = sorted(f.name for f in cluster.glob("*.md") if f.name.lower() not in NOT_NOTES)
            if not index_file.is_file():
                errors.append(f"{cluster.relative_to(repo_root).as_posix()}/_index.md missing (run index.py)")
                continue
            idx_text = index_file.read_text(encoding="utf-8", errors="replace")
            for fname in expected:
                if f"({fname})" not in idx_text:
                    errors.append(
                        f"{index_file.relative_to(repo_root).as_posix()}: missing `{fname}` (run map/_tools/index.py)"
                    )

    for w in warnings:
        print(f"WARN: {w}")
    if errors:
        for e in errors:
            print(f"ERR:  {e}")
        print(f"\ndocs:check failed with {len(errors)} error(s).")
        return 1

    print(f"docs:check passed ({len(cards)} map cards checked, 0 errors).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
