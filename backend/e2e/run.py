"""Own a fresh, loopback-only stack for one Playwright invocation."""

import argparse
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import time
from contextlib import ExitStack
from datetime import date, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

from PIL import Image

BACKEND = Path(__file__).resolve().parents[1]
FRONTEND = BACKEND.parent / "frontend"
HOST = "127.0.0.1"
PROJECTS = {
    "all": ("contracts", "desktop", "phone"),
    "desktop": ("contracts", "desktop"),
    "phone": ("phone",),
}


def container(stack, image, port, *options):
    # Only remove an immutable ID returned by this invocation. No named volumes.
    # -v also drops the anonymous volumes the image declares; -f alone leaks them.
    cid = subprocess.check_output([
        "docker", "run", "--rm", "-d", "-p", f"{HOST}::{port}", *options, image,
    ], text=True).strip()
    if not re.fullmatch(r"[0-9a-f]{64}", cid):
        raise RuntimeError("Expected a new container ID")
    stack.callback(subprocess.run, ["docker", "rm", "-f", "-v", cid], check=True,
                   stdout=subprocess.DEVNULL)
    mapping = subprocess.check_output(["docker", "port", cid, str(port)], text=True)
    address, published = mapping.strip().rsplit(":", 1)
    if address != HOST or not published.isdecimal():
        raise RuntimeError("Expected a private loopback port")
    return published


def free_port():
    with socket.socket() as sock:
        sock.bind((HOST, 0))
        return str(sock.getsockname()[1])


def wait_for(label, ready):
    for _ in range(120):
        if ready():
            return
        time.sleep(0.25)
    raise RuntimeError(f"{label} did not become ready")


def stop(process):
    if process.poll() is None:
        os.killpg(process.pid, signal.SIGTERM)
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait()


def serve(stack, cwd, env, *command):
    # ASGI access logs may include WebSocket credentials or private share URLs.
    process = subprocess.Popen(command, cwd=cwd, env=env, start_new_session=True,
                               stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    stack.callback(stop, process)
    return process


def seed(projects):
    import django

    sys.path.insert(0, str(BACKEND))
    django.setup()
    from django.utils import timezone
    from e2e.attention import seed_attention
    from e2e.budget import seed_budget
    from e2e.captaincy import seed_captaincy
    from e2e.chat_history import seed_chat_history
    from e2e.checklist import seed_checklist
    from e2e.close_out import seed_close_out
    from e2e.dashboard_access import seed_dashboard_access
    from e2e.documents import seed_documents
    from e2e.draft_review import seed_draft_review
    from e2e.expense_ledger import seed_expense_ledger
    from e2e.expense_report import seed_expense_report
    from e2e.expense_split import seed_expense_group
    from e2e.itinerary import seed_itinerary
    from e2e.member_removal import seed_member_removal
    from e2e.poll_fixtures import seed_poll_trip
    from e2e.proposal_fixtures import seed_proposal_trip
    from e2e.receipt_fixtures import seed_receipt_trip
    from e2e.today import seed_today
    from e2e.web_contracts import seed_web_contracts
    from friends.models import Friendship
    from test_helpers import create_completed_user, create_verified_user
    from trips.models import TripInviteLink
    from trips.services import create_trip, send_trip_invitations

    if "contracts" in projects:
        seed_web_contracts()
        seed_poll_trip(2, "contract")
        seed_checklist(2, "contract")
        seed_captaincy(2, "contracts")
    for index, device in enumerate(("desktop", "phone")):
        if device not in projects:
            continue
        seed_attention(index, device)
        push_user = create_completed_user(f"push-{device}@example.test", "push", f"PSH{index}00")
        seed_budget(index, device)
        seed_captaincy(index, device)
        seed_chat_history(index, device)
        seed_checklist(index, device)
        seed_checklist(index + 3, f"lifecycle-{device}")
        seed_close_out(index, device)
        seed_dashboard_access(index, device)
        seed_documents(index, device)
        seed_documents(index + 2, f"qr-{device}")
        seed_documents(index + 4, f"pdf-{device}")
        seed_draft_review(index, device)
        # Keep each review journey within its captain's normal request budget.
        seed_draft_review(index + 2, f"stale-{device}")
        if device == "phone":
            seed_draft_review(index + 4, "cancel-phone")
        seed_expense_group(index, device)
        # Switching between captain and member views must not share the
        # active account or its read budget with settlement tests.
        seed_expense_group(index + 2, f"installed-{device}")
        seed_expense_report(index, device)
        seed_expense_ledger(index, device)
        seed_itinerary(index, device)
        seed_member_removal(index, device)
        seed_poll_trip(index, device)
        seed_proposal_trip(index, device)
        seed_receipt_trip(index, device)
        seed_today(index, device)
        # Keep each offline journey within the normal per-user request budget.
        for scenario, offset in (("read", 2), ("tabs", 4), ("session", 6)):
            seed_today(index + offset, f"offline-{scenario}-{device}")
        users = [
            create_completed_user(
                f"{role}-{device}@example.test", role, f"WEB{index}{i}0",
                display_name=name,
            )
            for i, (role, name) in enumerate([("captain", "Alex Lake"), ("guest", "Sam Hill")])
        ]
        create_completed_user(
            f"artist-{device}@example.test", "artist", f"ART{index}00", display_name="Taylor Bay",
        )
        host = create_completed_user(f"host-{device}@example.test", "host", f"HST{index}00", display_name="Jo Lake")
        create_completed_user(f"visitor-{device}@example.test", "visitor", f"VIS{index}00", display_name="Lee Park")
        create_verified_user(f"new-{device}@example.test")
        create_completed_user(f"seeker-{device}@example.test", "seeker", f"SEK{index}00", display_name="Rin Vale")
        create_completed_user(f"wanderer-{device}@example.test", "wanderer", f"WND{index}00", display_name="Mai Ford")
        create_completed_user(f"planner-{device}@example.test", "planner", f"PLN{index}00", display_name="Kai Moss")
        trip = create_trip(
            captain=host, name="Island weekend", destination="Phu Quoc",
            start_date=date.today(), end_date=date.today(),
        )
        TripInviteLink.objects.create(
            trip=trip, issued_at=timezone.now() - timedelta(days=8),
            expires_at=timezone.now() - timedelta(days=1),
        )
        push_host = create_completed_user(f"pushhost-{device}@example.test", "pushhost", f"PST{index}00")
        low, high = sorted((push_host, push_user), key=lambda user: user.pk)
        Friendship.objects.create(user_low=low, user_high=high)
        push_trip = create_trip(
            captain=push_host, name="Private getaway", destination="Hue",
            start_date=date.today(), end_date=date.today(),
        )
        send_trip_invitations(push_trip, push_host, [push_user.pk])
        low, high = sorted(users, key=lambda user: user.pk)
        Friendship.objects.create(user_low=low, user_high=high)


def playwright_command(suite, part=None):
    command = ["node", "node_modules/@playwright/test/cli.js", "test"]
    if suite != "all":
        command.extend(f"--project={project}" for project in PROJECTS[suite])
    # Keep real, minute-long throttle waits off the ordinary shards.
    if part in ("trip", "recovery"):
        command.extend(["--grep", f"@window-{part}\\b"])
    elif part:
        command.extend(["--grep-invert", "@window-(trip|recovery)\\b", f"--shard={part}"])
    return command


def run(stack, tmp, suite, part):
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    started = time.monotonic()

    def mark(phase):
        nonlocal started
        now = time.monotonic()
        message = f"{phase} took {now - started:.1f}s"
        print(message, flush=True)
        if summary:
            with open(summary, "a", encoding="utf-8") as report:
                print(f"- {message}", file=report)
        started = now

    web_port, api_port = free_port(), free_port()
    while api_port == web_port:
        api_port = free_port()
    web = f"http://{HOST}:{web_port}"
    # Never import a developer's dotenv files, build output or service settings.
    base = {"HOME": os.environ["HOME"], "PATH": os.environ["PATH"], "TMPDIR": str(tmp)}
    frontend = tmp / "frontend"
    shutil.copytree(FRONTEND, frontend, symlinks=True, ignore=shutil.ignore_patterns(
        ".env*", ".next", "*.tsbuildinfo", "test-results", "playwright-report",
    ))
    browser = dict(base, NEXT_PUBLIC_APP_BASE_URL=web, NEXT_TELEMETRY_DISABLED="1",
                   NEXT_PUBLIC_API_BASE_URL=f"http://{HOST}:{api_port}",
                   NEXT_PUBLIC_WS_URL=f"ws://{HOST}:{api_port}")
    # The build needs only the allocated origins. Prepare the disposable
    # services while it runs, and stop its process group on early exit.
    build = subprocess.Popen(["node", "node_modules/next/dist/bin/next", "build"],
                             cwd=frontend, env=browser, start_new_session=True)
    stack.callback(stop, build)
    mark("Copy and start Next.js build")
    os.environ.clear()
    os.environ.update(base, DOCKER_HOST="unix:///var/run/docker.sock")
    proxy_secret = secrets.token_hex(32)
    password = secrets.token_hex(24)
    db = container(stack, "postgres:16-alpine", 5432, "-e", "POSTGRES_DB=goplan_e2e",
                   "-e", f"POSTGRES_PASSWORD={password}")
    redis = "redis://" + HOST + ":" + container(stack, "redis:7-alpine", 6379)
    os.environ.update(
        GOPLAN_INTERNAL_PROXY_SECRET=proxy_secret,
        WEB_PUSH_PRIVATE_KEY=secrets.token_urlsafe(32), WEB_PUSH_SUBJECT="mailto:push@example.test",
        DJANGO_SETTINGS_MODULE="e2e.settings", DJANGO_DEBUG="1",
        DJANGO_SECRET_KEY=secrets.token_hex(48), DJANGO_ALLOWED_HOSTS=HOST,
        DB_NAME="goplan_e2e", DB_HOST=HOST, DB_PORT=db, DB_USER="postgres", DB_PASSWORD=password,
        REDIS_URL=redis + "/0", CELERY_BROKER_URL=redis + "/1",
        CELERY_RESULT_BACKEND=redis + "/2", REDIS_CACHE_URL=redis + "/3",
        CORS_ALLOWED_ORIGINS=web, CSRF_TRUSTED_ORIGINS=web, FRONTEND_BASE_URL=web,
    )
    import psycopg

    def database_ready():
        try:
            with psycopg.connect(host=HOST, port=db, dbname="goplan_e2e", user="postgres",
                                 password=password, connect_timeout=2):
                return True
        except psycopg.OperationalError:
            return False

    wait_for("PostgreSQL", database_ready)
    subprocess.run([sys.executable, "manage.py", "migrate", "--noinput", "--verbosity=0"],
                   cwd=BACKEND, check=True)
    mark("Containers and migrations")
    seed(PROJECTS[suite])
    from e2e.documents import write_pdf
    write_pdf(tmp / "voucher.pdf")
    for index in range(5):
        Image.new("RGB", (320, 180), (40 * index, 120, 200)).save(tmp / f"{index}.jpg")

    mark("Seed and media fixtures")
    if build.wait():
        raise subprocess.CalledProcessError(build.returncode, build.args)
    mark("Remaining wait for Next.js build")
    worker = serve(stack, BACKEND, os.environ, sys.executable, "-m", "e2e.worker")
    api = serve(stack, BACKEND, os.environ, sys.executable, "-m", "daphne",
                "-b", HOST, "-p", api_port, "configs.asgi:application")
    app = serve(stack, frontend, dict(browser, GOPLAN_INTERNAL_PROXY_SECRET=proxy_secret),
                "node", "node_modules/next/dist/bin/next",
                "start", "-H", HOST, "-p", web_port)

    def listening():
        for process in (worker, api, app):
            if process.poll() is not None:
                raise RuntimeError(f"{process.args[0:3]} exited with {process.returncode}")
        for port in (web_port, api_port):
            with socket.socket() as sock:
                if sock.connect_ex((HOST, int(port))) != 0:
                    return False
        return True

    wait_for("Web stack", listening)
    mark("Server startup")
    with subprocess.Popen(playwright_command(suite, part), cwd=frontend, env=browser,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True) as tests:
        for line in tests.stdout:
            print(redact(line), end="", flush=True)
        result = tests.wait()
        mark("Playwright")
    if result:
        print_failure_context(frontend / "test-results")
    return result


def redact(line):
    line = re.sub(r"[0-9a-f]{32}(?::|%3A)[A-Za-z0-9_-]{43}", "[redacted]", line)
    return re.sub(r"(/share/memories/)[^\s'\"]+", r"\1[redacted]", line)


def print_failure_context(results):
    # Playwright's error context is the page's accessibility tree as text. It is
    # printed before cleanup because the temporary directory is never uploaded.
    for context in sorted(results.glob("*/error-context.md")):
        print(f"\n--- Failure context: {context.parent.name} ---", flush=True)
        text = context.read_text(encoding="utf-8", errors="replace")
        print(redact(text).rstrip("\n"), flush=True)
        print(f"--- End failure context: {context.parent.name} ---", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--suite", choices=PROJECTS, default="all")
    parser.add_argument("--part", help="Run trip, recovery or a Playwright shard such as 1/4")
    parser.add_argument("--list", action="store_true", help="List tests without starting services")
    args = parser.parse_args()
    if args.part is not None and not re.fullmatch(r"trip|recovery|[1-9]\d*/[1-9]\d*", args.part):
        parser.error("Expected trip, recovery or a shard such as 1/4")
    if args.list:
        env = dict(HOME=os.environ["HOME"], PATH=os.environ["PATH"],
                   NEXT_PUBLIC_APP_BASE_URL="http://127.0.0.1:3000",
                   NEXT_PUBLIC_API_BASE_URL="http://127.0.0.1:8000")
        sys.exit(subprocess.call([*playwright_command(args.suite, args.part), "--list"], cwd=FRONTEND, env=env))
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
    with ExitStack() as stack:
        root = stack.enter_context(TemporaryDirectory(prefix="goplan-browser-"))
        sys.exit(run(stack, Path(root), args.suite, args.part))
