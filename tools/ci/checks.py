"""Decide which CI checks run and validate their results without filename output."""

import json
import os
import subprocess
import sys

APPLICATION = {"django", "web", "browser"}
JOBS = APPLICATION | {"prototype", "benchmarks"}
DOCUMENTS = {
    "README.md", "AGENTS.md", "CLAUDE.md", "DESIGN.md", "PRODUCT.md",
    "frontend/AGENTS.md", "frontend/CLAUDE.md", "frontend/README.md",
    "frontend/e2e/README.md", "backend/OPERATIONS.md",
    "backend/notifications/README.md", "backend/documents/README.md",
    "backend/ai/tests/scenarios/README.md", "tools/benchmarks/README.md",
    "tools/design-system/README.md", "tools/navigation/README.md",
}


def select(paths):
    jobs = set()
    for path in paths:
        if path in DOCUMENTS or path.startswith(".github/assets/readme/"):
            continue
        if path in (".nvmrc", "frontend/package.json", "frontend/pnpm-lock.yaml", "frontend/pnpm-workspace.yaml"):
            jobs.add("prototype")
        if path.startswith("frontend/"):
            jobs.update(("web", "browser"))
        elif path.startswith("backend/"):
            jobs.update(("django", "browser"))
            if path in ("backend/e2e/run.py", "backend/requirements.txt"):
                jobs.add("benchmarks")
        elif path.startswith(("tools/design-system/", "tools/navigation/")) or path in (
            "tools/verify-design-system.cjs", "tools/verify-navigation.cjs",
        ):
            jobs.add("prototype")
        elif path.startswith("tools/benchmarks/"):
            jobs.add("benchmarks")
        elif path.startswith((".github/workflows/", "tools/ci/")):
            jobs.update(JOBS)
        else:
            jobs.update(APPLICATION)
    return jobs if paths else APPLICATION


def plan(event, paths):
    """Pull requests run what their diff needs. Every other event checks the whole tree."""
    return select(paths) if event == "pull_request" else set(JOBS)


def validate(needs):
    scope = needs["scope"]
    if scope["result"] != "success":
        raise SystemExit("Scope check did not succeed")
    for name in sorted(JOBS):
        expected = {"true": "success", "false": "skipped"}[scope["outputs"][name]]
        actual = needs[name]["result"]
        if actual != expected:
            raise SystemExit(f"{name} was {actual}, expected {expected}")


if __name__ == "__main__":
    if sys.argv[1:] == ["gate"]:
        validate(json.loads(os.environ["NEEDS"]))
    else:
        event = os.environ.get("GITHUB_EVENT_NAME", "pull_request")
        paths = []
        if event == "pull_request":
            changes = subprocess.check_output([
                "git", "diff", "--name-only", "--no-renames", "-z",
                os.environ["BASE_SHA"], "HEAD", "--",
            ])
            paths = os.fsdecode(changes).rstrip("\0").split("\0") if changes else []
        jobs = plan(event, paths)
        for name in sorted(JOBS):
            print(f"{name}={str(name in jobs).lower()}")
