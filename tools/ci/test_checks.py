import unittest

from checks import APPLICATION, JOBS, plan, select, validate


class CheckSelectionTests(unittest.TestCase):
    def test_documents_and_scope(self):
        self.assertEqual(select(["README.md", "frontend/AGENTS.md"]), set())
        self.assertEqual(select(["frontend/app/page.tsx"]), {"web", "browser"})
        self.assertEqual(select(["backend/trips/services.py"]), {"django", "browser"})
        self.assertEqual(select(["backend/e2e/run.py"]), {"django", "browser", "benchmarks"})
        self.assertEqual(select(["tools/benchmarks/report.py"]), {"benchmarks"})
        self.assertEqual(select(["tools/navigation/index.html", "tools/verify-design-system.cjs"]), {"prototype"})

    def test_mixed_or_unknown_changes_keep_coverage(self):
        self.assertEqual(select(["backend/foo.py", "frontend/bar.ts"]), APPLICATION)
        self.assertEqual(select(["tools/navigation/site.css", ".nvmrc"]), APPLICATION | {"prototype"})
        self.assertEqual(select([".github/workflows/web-backend.yml"]), JOBS)
        self.assertEqual(select(["README.md\nbackend/foo.py"]), APPLICATION)
        self.assertEqual(select([]), APPLICATION)

    def test_prototypes_use_the_frontend_playwright_install(self):
        for name in ("package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"):
            with self.subTest(name=name):
                self.assertEqual(select([f"frontend/{name}"]), {"web", "browser", "prototype"})
        self.assertEqual(select([".nvmrc"]), APPLICATION | {"prototype"})

    def test_pushes_to_main_run_every_job(self):
        for paths in ([], ["README.md"], ["frontend/app/page.tsx"]):
            with self.subTest(paths=paths):
                self.assertEqual(plan("push", paths), JOBS)
                self.assertEqual(plan("pull_request", paths), select(paths))
        self.assertEqual(plan("workflow_dispatch", ["README.md"]), JOBS)

    def test_gate_accepts_only_planned_results(self):
        for selected in (set(), {"web", "browser"}, JOBS):
            needs = {name: {"result": "success" if name in selected else "skipped"} for name in JOBS}
            needs["scope"] = {
                "result": "success",
                "outputs": {name: str(name in selected).lower() for name in JOBS},
            }
            validate(needs)
            for name, job in needs.items():
                for result in {"success", "skipped", "failure", "cancelled"} - {job["result"]}:
                    with self.subTest(name=name, result=result), self.assertRaises(SystemExit):
                        validate({**needs, name: {**job, "result": result}})
