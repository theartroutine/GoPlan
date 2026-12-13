"""Install the pinned upstream skill bundles in this checkout only (Python 3.12+)."""

import hashlib
import re
import shutil
import tarfile
import tempfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REVISION = "6a5c946804d4429fbc04662917b5f1d1cd276be9"
SHA256 = "9b95d35bf4db695c0f6a179ca2ade5aa9fa2d6b65739a42c0e402066a03e9afc"
BUNDLES = [Path(name, "skills", "impeccable") for name in (".agents", ".claude", ".agent")]


def manifest(folder):
    files = {}
    for path in folder.rglob("*"):
        if path.is_symlink() or path.name.startswith(".env"):
            raise SystemExit(f"Unexpected private file or symlink in {folder}")
        if path.is_file():
            files[path.relative_to(folder)] = (
                hashlib.sha256(path.read_bytes()).digest(),
                bool(path.stat().st_mode & 0o111),
            )
    return files


def install():
    with tempfile.TemporaryDirectory(dir=ROOT) as temp:
        archive = Path(temp, "upstream.tar.gz")
        url = f"https://codeload.github.com/pbakaus/impeccable/tar.gz/{REVISION}"
        with urllib.request.urlopen(url, timeout=90) as response, archive.open("wb") as out:
            shutil.copyfileobj(response, out)
        if hashlib.sha256(archive.read_bytes()).hexdigest() != SHA256:
            raise SystemExit("Archive digest changed. Review upstream before updating the pin.")

        source = Path(temp, f"impeccable-{REVISION}")
        prefixes = tuple(f"{source.name}/{bundle}/" for bundle in BUNDLES)
        with tarfile.open(archive) as tar:
            for member in tar:
                if member.name.startswith(prefixes) and member.isfile():
                    tar.extract(member, temp, filter="data")

        for bundle in BUNDLES:
            dest = ROOT / bundle
            staged = source / bundle
            if dest.resolve() != dest or not (staged / "SKILL.md").is_file():
                raise SystemExit(f"Unsafe path or incomplete bundle: {bundle}")
            upstream = manifest(staged)
            for name in ("harden.md", "optimize.md", "extract.md"):
                reference = staged / "reference" / name
                normalized = re.sub(rb" +\n", b"\n", reference.read_bytes())
                reference.write_bytes(
                    normalized.rstrip(b"\n") + b"\n\n<!-- GoPlan normalized trailing whitespace. -->\n"
                )

            if not dest.exists():
                continue
            existing = manifest(dest) if dest.is_dir() else None
            if existing == upstream:
                raise SystemExit(
                    f"Keep existing {bundle}. It matches upstream before GoPlan normalization."
                )
            if existing != manifest(staged):
                raise SystemExit(f"Keep existing {bundle}. Review differences before reinstalling.")

        for bundle in BUNDLES:
            dest = ROOT / bundle
            if not dest.exists():
                dest.parent.mkdir(parents=True, exist_ok=True)
                (source / bundle).rename(dest)
            print(f"Verified {bundle} @ {REVISION[:12]}")


if __name__ == "__main__":
    install()
