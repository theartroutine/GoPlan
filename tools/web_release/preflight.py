"""Inspect committed GoPlan web release inputs without checking out or deploying."""

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile


OVERLAY = {
    "backend/.env.example", "backend/configs/settings.py", "deploy/RUNBOOK.md",
    "frontend/.containerignore", "frontend/.dockerignore", "frontend/.env.example",
    "frontend/Containerfile", "frontend/next.config.ts", "podman-compose.prod.yml",
}
PUBLIC_ARGS = {"NEXT_PUBLIC_API_BASE_URL", "NEXT_PUBLIC_APP_BASE_URL", "NEXT_PUBLIC_WS_URL"}
PROXY = "GOPLAN_INTERNAL_PROXY_SECRET"
SCHEDULED = ("dispatch_timeline_reminders", "recover_ai_interactions", "recover_memory_renders")


def git(*args):
    return subprocess.check_output(
        ["git", "--no-lazy-fetch", *args], stderr=subprocess.PIPE, text=True,
    ).strip()


def names(template):
    # Include documented, commented-out production overrides. Never print values.
    return set(re.findall(r"(?m)^\s*#?\s*([A-Z][A-Z0-9_]*)\s*=", template))


def inspect_candidate(tree, production):
    files = set(git("ls-tree", "-r", "--name-only", tree).splitlines())
    errors = []

    def read(path):
        if path not in files:
            errors.append(f"missing {path}")
            return ""
        return git("cat-file", "blob", f"{tree}:{path}")

    def require(path, text, markers):
        for marker in sorted(markers):
            if marker not in text:
                errors.append(f"{path} missing {marker}")

    require("candidate", files, OVERLAY | {"backend/Containerfile"})

    package = json.loads(read("frontend/package.json"))
    manager = package.get("packageManager", "")
    container = re.sub(r"(?m)^[ \t]*#.*", "", read("frontend/Containerfile"))
    compose = re.sub(r"(?m)^[ \t]*#.*\n?|[ \t]+#.*", "", read("podman-compose.prod.yml"))
    settings = re.sub(r"(?m)^[ \t]*#.*", "", read("backend/configs/settings.py"))
    if "package-lock.json" in container or "npm ci" in container:
        errors.append("frontend/Containerfile still uses package-lock.json or npm ci")
    if isinstance(manager, str) and re.fullmatch(r"pnpm@\d+\.\d+\.\d+", manager):
        print("Frontend package manager:", manager)
        require("candidate", files, {"frontend/pnpm-lock.yaml", "frontend/pnpm-workspace.yaml"})
        require("frontend/Containerfile", container, {
            "pnpm-lock.yaml", "pnpm-workspace.yaml", "pnpm install", "--frozen-lockfile",
            "pnpm build", ".next/standalone", "server.js",
        })
    else:
        errors.append("review frontend packageManager (expected pinned pnpm)")
    require("frontend/next.config.ts", read("frontend/next.config.ts"), {'output: "standalone"'})
    require("frontend/Containerfile", container, {"ARG " + key for key in PUBLIC_ARGS})
    # Check the current single-line commands by service. Leave Compose expansion
    # and runtime readiness to the separate operator checks.
    services = dict(re.findall(r"(?ms)^  ([\w-]+):\n(.*?)(?=^  \S|^\S|\Z)", compose))
    for service, markers in {
        "postgresql-goplan": {"./backend/db.env"},
        "frontend": {"./frontend/.env.local"},
        "backend": {"manage.py migrate", "configs.asgi:application"},
        "backend-worker": {"celery -A configs worker"},
        "backend-memory-render-worker": {"celery -A configs worker", "-Q memory_render"},
        "backend-scheduler": {"manage.py " + command for command in SCHEDULED},
    }.items():
        if service.startswith("backend"):
            markers.update({"./backend/.env", "CELERY_BROKER_URL", "CELERY_RESULT_BACKEND"})
        require("compose " + service, services.get(service, ""), markers)
    # Next inlines public URLs at build time. Runtime environment entries cannot supply them.
    build = re.search(r"(?ms)^    build:\n(.*?)(?=^    \S|\Z)", services.get("frontend", ""))
    args = re.search(r"(?ms)^      args:\n(.*?)(?=^      \S|\Z)", build[1] if build else "")
    keys = set(re.findall(r"(?m)^        (\w+):", args[1] if args else ""))
    require("compose frontend.build.args", keys, PUBLIC_ARGS)
    if "manage.py migrate" in compose:
        print("Review automatic migration startup. Hold workers and scheduler until migrate --check passes.")
    require("backend/configs/asgi.py", read("backend/configs/asgi.py"),
            {"OriginValidator", "WebSocketAuthMiddleware", "application ="})
    require("backend/configs/settings.py", settings, {
        "memory_render", "CELERY_TASK_ROUTES", "DJANGO_SECURE_SSL_REDIRECT", PROXY,
    })
    require("BFF", read("frontend/app/api/_lib/upstream-headers.ts"), {PROXY})
    require("BFF", read("frontend/shared/http/config.ts"), {"NEXT_PUBLIC_API_BASE_URL"})
    for command in SCHEDULED:
        if not any(path.startswith("backend/") and path.endswith(f"/management/commands/{command}.py")
                   for path in files):
            errors.append(f"missing management command {command}")

    required = set(re.findall(r"""os\.environ\[['"]([A-Z_0-9]+)['"]\]""", settings))
    for path, expected in {
        "backend/.env.example": required | {
            PROXY, "DJANGO_SECURE_SSL_REDIRECT", "CORS_ALLOWED_ORIGINS", "PUBLIC_APP_BASE_URL",
            "REDIS_URL", "REDIS_CACHE_URL", "CELERY_BROKER_URL", "CELERY_RESULT_BACKEND",
        },
        "backend/db.env.example": {"POSTGRES_DB", "POSTGRES_USER", "POSTGRES_PASSWORD"},
        "frontend/.env.example": PUBLIC_ARGS | {PROXY},
    }.items():
        current = names(read(path))
        previous = names(git("cat-file", "blob", f"{production}:{path}"))
        require(path, current, expected)
        if path == "backend/.env.example":
            optional = set(re.findall(
                r"""(?:os\.environ\.get|env_\w+)\(\s*['"]([A-Z_0-9]+)['"]""", settings,
            ))
            if optional - current:
                print("Review defaulted settings absent from template:", *sorted(optional - current))
        for sign, delta in [("+", current - previous), ("-", previous - current)]:
            if delta:
                print(path, sign, *sorted(delta))
    return errors


def compare(app, production):
    app, production = [
        git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}")
        for ref in (app, production)
    ]
    base = git("merge-base", production, app)
    print(f"App {app}\nProduction {production}\nMerge base {base}")
    overlay = git("diff", "--name-only", "--no-renames", base, production).splitlines()
    errors = []
    for path in overlay:
        print("Overlay:", path)
        if path not in OVERLAY:
            errors.append(f"unexpected production change: {path}")

    # Merge in deployment direction. Only the temporary object store receives writes.
    try:
        tree = git("merge-tree", "--write-tree", "--name-only", "--no-messages", production, app)
    except subprocess.CalledProcessError as exc:
        if exc.returncode != 1:
            raise
        paths = exc.output.splitlines()[1:]
        return errors + ["merge conflict: " + path for path in paths or ["unknown path"]]
    print("Clean merge tree", tree)
    changes = git("diff", "--name-status", "--no-renames", production, tree, "--",
                  ":(glob)backend/*/migrations/[0-9]*.py")
    for line in changes.splitlines():
        print("Migration:", line)
        if not line.startswith("A\t"):
            errors.append("review rewritten migration: " + line)
    return errors + inspect_candidate(tree, production)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", nargs="?", default="origin/main")
    parser.add_argument("production", nargs="?", default="origin/production")
    args = parser.parse_args()
    try:
        objects = git("rev-parse", "--path-format=absolute", "--git-path", "objects")
        with tempfile.TemporaryDirectory() as temporary:
            os.environ["GIT_ALTERNATE_OBJECT_DIRECTORIES"] = objects
            os.environ["GIT_OBJECT_DIRECTORY"] = temporary
            errors = compare(args.app, args.production)
    except (subprocess.CalledProcessError, OSError, ValueError) as exc:
        print(f"Cannot inspect local commits ({type(exc).__name__}). Check Git version, refs and objects.",
              file=sys.stderr)
        return 2
    for error in errors:
        print("BLOCK:", error)
    print("Review migration order, worker startup and restore gates in tools/web_release/README.md.")
    return int(bool(errors))


if __name__ == "__main__":
    sys.exit(main())
