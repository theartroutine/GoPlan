"""Private Linux stack for a single bounded benchmark run."""

import json
import logging
import os
import platform
import secrets
import shutil
import signal
import subprocess
import sys
import traceback
from contextlib import ExitStack
from importlib.metadata import version
from pathlib import Path
from tempfile import TemporaryDirectory

import httpx
import psycopg

import scenarios

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))
from e2e.run import BACKEND, FRONTEND, HOST, container, free_port, serve, wait_for


def limit_resources():
    # Enter a user scope locally. CI supplies an equivalent system scope.
    group = Path("/proc/self/cgroup").read_text().strip().split("::")[-1]
    limit = (Path("/sys/fs/cgroup" + group) / "memory.max").read_text().strip()
    if not limit.isdecimal() or int(limit) > 4 * 1024**3:
        if "--scoped" in sys.argv:
            raise RuntimeError("Memory limit unavailable")
        os.execvp("systemd-run", [
            "systemd-run", "--quiet", "--user", "--scope", "-p", "MemoryMax=4G",
            "-p", "CPUQuota=200%", "-p", "TasksMax=256", "-p", "RuntimeMaxSec=420",
            sys.executable, *sys.argv, "--scoped",
        ])
    os.sched_setaffinity(0, sorted(os.sched_getaffinity(0))[:2])


def services(stack, base, web):
    # Neither Docker contexts nor app credentials survive the environment reset.
    os.environ.clear()
    os.environ.update(base, DOCKER_HOST="unix:///var/run/docker.sock")
    limits = ("--pull=never", "--cpus=1", "--pids-limit=100")
    os.environ["POSTGRES_PASSWORD"] = secrets.token_hex(24)
    db = container(stack, "postgres:16-alpine", 5432, *limits, "--memory=512m",
                   "-e", "POSTGRES_DB=goplan_e2e", "-e", "POSTGRES_PASSWORD")
    password = os.environ.pop("POSTGRES_PASSWORD")
    port = container(stack, "redis:7-alpine", 6379, *limits, "--memory=128m")
    redis = f"redis://{HOST}:{port}"
    os.environ.update(
        GOPLAN_INTERNAL_PROXY_SECRET=secrets.token_hex(32),
        DJANGO_SETTINGS_MODULE="e2e.settings", DJANGO_DEBUG="1",
        DJANGO_SECRET_KEY=secrets.token_hex(48), DJANGO_ALLOWED_HOSTS=HOST,
        DB_NAME="goplan_e2e", DB_HOST=HOST, DB_PORT=db, DB_USER="postgres", DB_PASSWORD=password,
        REDIS_URL=redis + "/0", CELERY_BROKER_URL=redis + "/1",
        CELERY_RESULT_BACKEND=redis + "/2", REDIS_CACHE_URL=redis + "/3",
        CORS_ALLOWED_ORIGINS=web, CSRF_TRUSTED_ORIGINS=web, FRONTEND_BASE_URL=web,
    )

    def ready():
        try:
            with psycopg.connect(host=HOST, port=db, dbname="goplan_e2e", user="postgres",
                                 password=password, connect_timeout=2):
                return True
        except psycopg.OperationalError:
            return False

    wait_for("PostgreSQL", ready)
    subprocess.run([sys.executable, "manage.py", "migrate", "--noinput", "--verbosity=0"],
                   cwd=BACKEND, check=True, timeout=60, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL)


def benchmark(stack, tmp, profile):
    web_port, api_port = free_port(), free_port()
    while api_port == web_port:
        api_port = free_port()
    web, api = f"http://{HOST}:{web_port}", f"http://{HOST}:{api_port}"
    base = dict(HOME=str(tmp), PATH=os.environ["PATH"], TMPDIR=str(tmp))
    browser = dict(base, NEXT_PUBLIC_APP_BASE_URL=web, NEXT_TELEMETRY_DISABLED="1",
                   NEXT_PUBLIC_API_BASE_URL=api, NEXT_PUBLIC_WS_URL=f"ws://{HOST}:{api_port}",
                   RAYON_NUM_THREADS="2", NODE_OPTIONS="--max-old-space-size=2048")
    frontend = tmp / "frontend"
    print("Building private Next.js copy", file=sys.stderr)
    shutil.copytree(FRONTEND, frontend, symlinks=True, ignore=shutil.ignore_patterns(
        ".env*", ".next", "*.tsbuildinfo", "test-results", "playwright-report",
    ))
    next_cli = ["node", "node_modules/next/dist/bin/next"]
    subprocess.run([*next_cli, "build"], cwd=frontend, env=browser, check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, timeout=240)

    print("Preparing disposable database and fixtures", file=sys.stderr)
    services(stack, base, web)
    import django
    django.setup()
    logging.disable(logging.CRITICAL)
    fixture = scenarios.seed()
    server = serve(stack, BACKEND, os.environ, sys.executable, "-m", "daphne",
                   "-b", HOST, "-p", api_port, "configs.asgi:application")
    app = serve(stack, frontend, dict(browser, GOPLAN_INTERNAL_PROXY_SECRET=os.environ["GOPLAN_INTERNAL_PROXY_SECRET"]),
                *next_cli, "start", "-H", HOST, "-p", web_port)

    def ready():
        if app.poll() is not None or server.poll() is not None:
            raise RuntimeError("Server exited")
        try:
            with httpx.Client(trust_env=False, timeout=3) as client:
                return (client.get(api + "/health/ready/").status_code == 200
                        and client.get(web + "/api/auth/me").status_code == 401)
        except httpx.TransportError:
            return False

    wait_for("Web stack", ready)
    print("Measuring", profile, file=sys.stderr)
    results = scenarios.measure(profile, fixture, web, api)
    return {
        "schema": 2, "profile": profile,
        "environment": {
            "revision": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
            "arch": platform.machine(), "python": platform.python_version(),
            "node": subprocess.check_output(["node", "-v"], text=True).strip(),
            "next": json.loads((frontend / "node_modules/next/package.json").read_text())["version"],
            "django": version("django"), "daphne": version("daphne"),
            "postgres": "16-alpine", "redis": "7-alpine", "debug": True,
            "cpus": len(os.sched_getaffinity(0)),
        },
        "scenarios": results,
    }


def main():
    args = sys.argv[1:]
    if args[-1:] == ["--scoped"]:
        args.pop()
    if args not in ([], ["smoke"], ["periodic"]):
        print("Usage: run.py [smoke|periodic]", file=sys.stderr)
        return 2
    limit_resources()
    for sig in (signal.SIGTERM, signal.SIGALRM):
        signal.signal(sig, lambda *_: sys.exit(2))
    signal.alarm(390)
    with ExitStack() as stack:
        tmp = stack.enter_context(TemporaryDirectory(prefix="goplan-bench-", dir="/tmp"))
        report = benchmark(stack, Path(tmp), args[0] if args else "smoke")
    print(json.dumps(report, indent=2, allow_nan=False))
    return int(any(row["errors"] for row in report["scenarios"].values()))


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:
        # Exceptions can contain URLs, headers, payloads or service settings.
        lines = [f"{Path(frame.filename).name}:{frame.lineno}"
                 for frame in traceback.extract_tb(error.__traceback__)
                 if Path(frame.filename).parent == Path(__file__).parent]
        print("Benchmark failed:", type(error).__name__, *lines, file=sys.stderr)
        sys.exit(2)
