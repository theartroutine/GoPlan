"""Exercise the dotenv guards and optional launcher with synthetic data.

Run in a clean Linux environment with Codex CLI, Git and Python 3.11+.
Nested Codex on Linux needs its own empty /tmp for daemon isolation.
"""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import tomllib
import unittest

ROOT = Path(__file__).resolve().parents[1]
CODEX = tomllib.loads((ROOT / ".codex/config.toml").read_text())
CLAUDE = json.loads((ROOT / ".claude/settings.json").read_text())
FIXTURES = (".env", "backend/db.env", "frontend/.env.local", "nested/.env.staging",
            "nested/.env.example.bak", "secrets/value", ".secrets/value", "client.key",
            "private.pem", "credentials.json")


class AgentSandboxTests(unittest.TestCase):
    def test_profiles(self):
        self.assertNotIn("default_permissions", CODEX)
        codex = CODEX["permissions"]["goplan"]
        claude = CLAUDE["sandbox"]
        self.assertTrue(codex["network"]["enabled"])
        self.assertNotIn("enabled", claude)
        self.assertNotIn("network", claude)
        for path in ("/run/docker.sock", "/run/podman", "/run/containerd"):
            self.assertNotIn(path, codex["filesystem"])
        for tool in ("Read", "Edit"):
            for pattern in ("*.env", "*.env.*", "!*.env.example"):
                self.assertIn(f"{tool}({pattern})", CLAUDE["permissions"]["deny"])
        for rule in ("denyRead", "denyWrite"):
            for path in ("./backend/db.env", "./frontend/.env.local"):
                self.assertIn(path, claude["filesystem"][rule])
            self.assertFalse(any(path.endswith(".sock") for path in claude["filesystem"][rule]))

    def test_tool_hooks(self):
        # Feed command text to each configured hook. Never execute the sample commands.
        env = {"PATH": os.environ["PATH"], "CLAUDE_PROJECT_DIR": str(ROOT)}
        for config in (CODEX, CLAUDE):
            hook, = config["hooks"]["PreToolUse"]
            command = hook["hooks"][0]["command"]

            def check(tool, sample, denied):
                with self.subTest(tool=tool, sample=sample, hook=command):
                    self.assertRegex(tool, hook["matcher"])
                    event = {"tool_name": tool, "tool_input": {"command": sample}}
                    output = subprocess.check_output(
                        ["sh", "-c", command], input=json.dumps(event), text=True,
                        cwd=ROOT / "frontend", env=env,
                    )
                    if denied:
                        result = json.loads(output)["hookSpecificOutput"]
                        self.assertEqual(result["hookEventName"], "PreToolUse")
                        self.assertEqual(result["permissionDecision"], "deny")
                    else:
                        self.assertEqual(output, "")

            for sample in ("cat .env", "head '../backend/db.env'", "cat < .env.local", "cat .env*",
                           "cat frontend/.env*local", "cat backend/db.env?bak", "cat .env[.]local",
                           "cat process.env", "rg 'process.env' .env", "rg pattern import.meta.env",
                           "rg -g '*.ts' 'process.env' backend/db.env",
                           "rg -g '.env' 'process.env'", "rg --glob='*.env' 'import.meta.env' backend",
                           "cat nested/.env.example.bak", "source ./test.env.staging"):
                check("Bash", sample, True)
            for sample in ("git status", "cat .env.example ../backend/db.env.example",
                           "cat backend/*.env.example", "rg -g '!**/.env*local' pattern src",
                           "rg 'process.env' frontend", "git grep -F 'process.env' -- '*.ts'",
                           "grep -n import.meta.env src/config.ts",
                           "rg -g '!**/.env.*' 'process.env' src", "rg -g '*.ts' 'process.env'",
                           "rg --glob='*.tsx' 'import.meta.env' src",
                           "rg -g '!**/.env.*' 'process.env.NODE_ENV' src",
                           "docker compose up", "podman ps", "pnpm test:e2e"):
                check("Bash", sample, False)
            if config is CODEX:
                check("apply_patch", "*** Update File: backend/db.env\n", True)
                check("apply_patch", "*** Update File: README.md\n+Use .env locally", False)
            else:
                check("PowerShell", r"Get-Content .\backend\.env", True)

    def test_git_and_secrets(self):
        # Keep both repositories outside /tmp, which is writable by default.
        base = Path(self.enterContext(tempfile.TemporaryDirectory(dir=ROOT)))
        home, main, linked = base / "home", base / "main repo", base / "linked"
        (home / ".cache/pip").mkdir(parents=True)
        main.mkdir()
        env = {"HOME": str(home), "PATH": os.environ["PATH"], "GIT_CONFIG_NOSYSTEM": "1"}

        def git(*args):
            subprocess.run(["git", *args], cwd=main, env=env, check=True)

        git("init", "-q", "-b", "main")
        for name in (".codex/config.toml", "scripts/agent-sandbox"):
            (main / name).parent.mkdir()
            shutil.copy2(ROOT / name, main / name)
        git("add", ".codex/config.toml", "scripts/agent-sandbox")
        git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "base")
        git("worktree", "add", "-qb", "feature", str(linked))
        for repo in (main, linked):
            with self.subTest(repo=repo.name):
                for name in FIXTURES:
                    path = repo / name
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_text("synthetic")
                (repo / "backend/db.env.example").write_text("placeholder")
                subprocess.run(["../scripts/agent-sandbox", "sh", "-ec", """
                    for file do
                        if test -r "../$file" || test -w "../$file"; then
                            echo "Expected denied fixture: $file" >&2
                            exit 1
                        fi
                    done
                    test ! -w ../scripts/agent-sandbox
                    test ! -w ../.codex/config.toml
                    test -r db.env.example
                    echo example >> db.env.example
                    touch "$HOME/.cache/pip/probe"
                    temp=$(mktemp)
                    rm "$temp"
                    export GIT_AUTHOR_NAME=Test GIT_COMMITTER_NAME=Test
                    export GIT_AUTHOR_EMAIL=test@example.com GIT_COMMITTER_EMAIL=test@example.com
                    branch=$(git branch --show-current)
                    echo test > "$branch.txt"
                    git add "$branch.txt"
                    git commit -qm example
                    if test "$branch" = feature; then
                        git rebase -q main
                        git merge-base --is-ancestor main HEAD
                    fi
                """, "sh", *FIXTURES], env=env, cwd=repo / "backend", check=True)
                self.assertFalse(list((repo / ".codex").glob("sandbox.*")))
        self.assertEqual((linked / "backend/main.txt").read_text(), "test\n")


if __name__ == "__main__":
    unittest.main()
