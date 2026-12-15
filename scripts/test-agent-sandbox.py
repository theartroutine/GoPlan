"""Exercise the project launcher on disposable repositories with synthetic data.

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
FIXTURES = (".env", "backend/db.env", "frontend/.env.local", "nested/.env.staging",
            "nested/.env.example.bak", "secrets/value", ".secrets/value", "client.key",
            "private.pem", "credentials.json")


class AgentSandboxTests(unittest.TestCase):
    def test_profiles(self):
        codex = tomllib.loads((ROOT / ".codex/config.toml").read_text())["permissions"]["goplan"]
        claude = json.loads((ROOT / ".claude/settings.json").read_text())["sandbox"]
        self.assertTrue(codex["network"]["enabled"])
        self.assertEqual(codex["filesystem"]["/run/docker.sock"], "deny")
        self.assertTrue(claude["enabled"] and claude["failIfUnavailable"])
        self.assertFalse(claude["allowUnsandboxedCommands"])
        self.assertIn("github.com", claude["network"]["allowedDomains"])
        self.assertIn("/tmp", claude["filesystem"]["allowWrite"])
        for rule in ("denyRead", "denyWrite"):
            for path in ("./backend/db.env", "./frontend/.env.local", "/run/docker.sock"):
                self.assertIn(path, claude["filesystem"][rule])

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
                    test ! -S /var/run/docker.sock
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
