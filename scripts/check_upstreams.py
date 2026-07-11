#!/usr/bin/env python3
"""Validate the upstream lock and optionally compare it with GitHub releases."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import sys
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
LOCK = ROOT / "upstreams.lock.yaml"


def parse_lock(text: str) -> dict[str, dict[str, str]]:
    upstreams: dict[str, dict[str, str]] = {}
    in_upstreams = False
    current: str | None = None
    for raw in text.splitlines():
        if raw.strip() == "upstreams:":
            in_upstreams = True
            continue
        if not in_upstreams or not raw.strip() or raw.lstrip().startswith("#"):
            continue
        section = re.match(r"^  ([a-z0-9_-]+):\s*$", raw)
        if section:
            current = section.group(1)
            upstreams[current] = {}
            continue
        field = re.match(r'^    ([a-z0-9_-]+):\s+"?([^"#]+?)"?\s*$', raw)
        if field and current:
            upstreams[current][field.group(1)] = field.group(2).strip()
    return upstreams


def validate(upstreams: dict[str, dict[str, str]]) -> list[str]:
    errors: list[str] = []
    required_projects = {"hermes", "opencode", "openwork"}
    missing = required_projects - upstreams.keys()
    if missing:
        errors.append(f"missing upstream sections: {', '.join(sorted(missing))}")
    for name, item in upstreams.items():
        for field in ("repository", "version", "tag", "commit", "compatibility_status"):
            if not item.get(field):
                errors.append(f"{name}: missing {field}")
        commit = item.get("commit", "")
        if commit and not re.fullmatch(r"[0-9a-f]{40}", commit):
            errors.append(f"{name}: commit must be a full 40-character lowercase SHA")
    return errors


def latest_release(repository: str, token: str | None) -> dict[str, object]:
    request = urllib.request.Request(
        f"https://api.github.com/repos/{repository}/releases/latest",
        headers={
            "Accept": "application/vnd.github+json",
            "User-Agent": "hermes-octopus-upstream-checker",
            **({"Authorization": f"Bearer {token}"} if token else {}),
        },
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--validate-only", action="store_true")
    parser.add_argument("--fail-on-update", action="store_true")
    args = parser.parse_args()

    upstreams = parse_lock(LOCK.read_text(encoding="utf-8"))
    errors = validate(upstreams)
    if errors:
        print("Upstream lock validation failed:")
        for error in errors:
            print(f"- {error}")
        return 1
    if args.validate_only:
        print("upstreams.lock.yaml is valid")
        return 0

    updates: list[tuple[str, str, str, str]] = []
    token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
    for name, item in upstreams.items():
        try:
            release = latest_release(item["repository"], token)
        except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError) as error:
            print(f"- {name}: release check failed: {error}")
            continue
        latest_tag = str(release.get("tag_name", ""))
        published = str(release.get("published_at", ""))
        current_tag = item["tag"]
        state = "current" if latest_tag == current_tag else "update available"
        print(f"- {name}: locked {current_tag}; latest {latest_tag}; {state}")
        if latest_tag and latest_tag != current_tag:
            updates.append((name, current_tag, latest_tag, published))

    if updates:
        print("\n## Upstream updates detected\n")
        print("| Project | Locked tag | Latest tag | Published |")
        print("|---|---|---|---|")
        for name, current, latest, published in updates:
            print(f"| {name} | `{current}` | `{latest}` | {published or 'unknown'} |")
        print("\nNo supported version was changed automatically. Open a compatibility proposal and run the full test matrix.")
        return 2 if args.fail_on_update else 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
