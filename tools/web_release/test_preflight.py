"""Exercise the CLI against local, synthetic, diverging Git histories."""

from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class PreflightTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.repo = Path(directory.name)
        self.git("init", "-q", "-b", "app")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "user.name", "Test")
        self.write("frontend/package.json", '{"packageManager":"pnpm@11.9.0"}')
        self.write("frontend/pnpm-lock.yaml")
        self.write("frontend/pnpm-workspace.yaml")
        self.write("frontend/app/api/_lib/upstream-headers.ts", "GOPLAN_INTERNAL_PROXY_SECRET")
        self.write("frontend/shared/http/config.ts", "NEXT_PUBLIC_API_BASE_URL")
        self.write("backend/configs/settings.py", '''
DB = os.environ["DB_NAME"]
GOPLAN_INTERNAL_PROXY_SECRET = ""
CELERY_TASK_ROUTES = {"render": "memory_render"}
''')
        self.write("backend/configs/asgi.py", "application = OriginValidator(WebSocketAuthMiddleware())")
        self.write("backend/Containerfile")
        self.write("backend/db.env.example", "POSTGRES_DB=\nPOSTGRES_USER=\nPOSTGRES_PASSWORD=\n")
        for job in ("dispatch_timeline_reminders", "recover_ai_interactions", "recover_memory_renders"):
            self.write(f"backend/demo/management/commands/{job}.py")
        self.commit()

        self.git("switch", "-qc", "overlay")
        self.write("deploy/RUNBOOK.md")
        self.write("frontend/.dockerignore")
        self.write("frontend/.containerignore")
        self.write("frontend/next.config.ts", 'output: "standalone"')
        self.write("backend/.env.example", """GOPLAN_INTERNAL_PROXY_SECRET=private-marker
# DJANGO_SECURE_SSL_REDIRECT=0
CORS_ALLOWED_ORIGINS=
PUBLIC_APP_BASE_URL=
REDIS_URL=
REDIS_CACHE_URL=
CELERY_BROKER_URL=
CELERY_RESULT_BACKEND=
DB_NAME=
""")
        with (self.repo / "backend/configs/settings.py").open("a") as settings:
            settings.write('SECURE_SSL_REDIRECT = env_bool("DJANGO_SECURE_SSL_REDIRECT")')
        public = ["NEXT_PUBLIC_API_BASE_URL", "NEXT_PUBLIC_APP_BASE_URL", "NEXT_PUBLIC_WS_URL"]
        self.write("frontend/.env.example", "GOPLAN_INTERNAL_PROXY_SECRET=\n" +
                   "".join(f"{key}=\n" for key in public))
        self.write("frontend/Containerfile", "".join(f"ARG {key}\n" for key in public) +
                   "COPY pnpm-lock.yaml pnpm-workspace.yaml ./\nRUN pnpm install --frozen-lockfile\n"
                   "RUN pnpm build\nCOPY --from=builder /app/.next/standalone ./\nCMD node server.js")
        compose = ("services:\n  postgresql-goplan:\n    env_file: ./backend/db.env\n"
                   "  frontend:\n    env_file: ./frontend/.env.local\n    build:\n"
                   "      args:\n" + "".join(f"        {key}: fixture\n" for key in public) +
                   "    environment:\n" + "".join(f"      {key}: fixture\n" for key in public))
        for service, command in {
            "backend": "python manage.py migrate && daphne configs.asgi:application",
            "backend-worker": "celery -A configs worker",
            "backend-memory-render-worker": "celery -A configs worker -Q memory_render",
            "backend-scheduler": "python manage.py dispatch_timeline_reminders && "
                                 "python manage.py recover_ai_interactions && "
                                 "python manage.py recover_memory_renders",
        }.items():
            compose += (f"  {service}:\n    command: {command}\n    env_file: ./backend/.env\n"
                        "    environment: [CELERY_BROKER_URL, CELERY_RESULT_BACKEND]\n")
        self.write("podman-compose.prod.yml", compose)
        self.commit()
        self.git("switch", "-q", "app")
        self.write("backend/chat/migrations/0007_history.py")
        self.commit()

    def write(self, name, content=""):
        path = self.repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, text=True)

    def commit(self):
        self.git("add", "-f", "frontend", "backend")
        if (self.repo / "deploy").exists():
            self.git("add", "deploy", "podman-compose.prod.yml")
        self.git("commit", "-qm", "fixture")

    def check_cli(self, status, production="overlay"):
        before = self.git("show-ref"), self.git("status", "--porcelain")
        result = subprocess.run(
            [sys.executable, Path(__file__).with_name("preflight.py"), "app", production],
            cwd=self.repo, capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, status, result.stdout + result.stderr)
        self.assertNotIn("private-marker", result.stdout + result.stderr)
        self.assertEqual(before, (self.git("show-ref"), self.git("status", "--porcelain")))
        return result.stdout + result.stderr

    def test_compatible_overlay_and_new_migration(self):
        self.assertIn("0007_history.py", self.check_cli(0))

    def test_clean_merge_can_still_break_build_and_omit_settings(self):
        self.git("switch", "-q", "overlay")
        self.write("frontend/Containerfile", "COPY package.json package-lock.json ./\nRUN npm ci")
        self.write("backend/.env.example", "GOPLAN_INTERNAL_PROXY_SECRET=private-marker")
        self.commit()
        self.write("frontend/package-lock.json", "worktree-only")
        self.write("backend/.env", "DB_NAME=private-marker")
        output = self.check_cli(1)
        self.assertIn("package-lock.json", output)
        self.assertIn("missing DB_NAME", output)

    def test_runtime_environment_cannot_replace_browser_build_args(self):
        self.git("switch", "-q", "overlay")
        compose = self.repo / "podman-compose.prod.yml"
        compose.write_text(compose.read_text().replace("        NEXT_PUBLIC_WS_URL: fixture\n", ""))
        self.commit()
        self.assertIn("frontend.build.args missing NEXT_PUBLIC_WS_URL", self.check_cli(1))

    def test_unexpected_code_and_missing_default_worker(self):
        self.git("switch", "-q", "overlay")
        self.write("backend/demo/views.py")
        compose = self.repo / "podman-compose.prod.yml"
        compose.write_text(compose.read_text().replace("backend-worker:", "other:"))
        self.commit()
        output = self.check_cli(1)
        self.assertIn("unexpected production change: backend/demo/views.py", output)
        self.assertIn("backend-worker missing celery", output)

    def test_conflict_stops_candidate_checks(self):
        self.write("backend/.env.example", "OTHER=\n")
        self.commit()
        self.assertIn("conflict: backend/.env.example", self.check_cli(1))

    def test_unknown_ref_is_an_error(self):
        self.assertIn("Cannot", self.check_cli(2, "missing"))
