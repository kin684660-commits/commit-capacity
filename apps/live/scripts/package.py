"""Build a deterministic, allowlisted runtime archive without database or credentials."""
import gzip
import hashlib
import io
import re
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BUILD = ROOT / "apps/live/.build"
OUT = ROOT / "deploy/tokyo/live"
ALLOWED = {
    "agent.mjs", "contracts.json", "NOTICE.txt", "offers.mjs",
    "public/api/openapi.json", "public/desk.css", "public/desk.js",
    "public/hero.jpg", "public/icon.svg", "public/index.html",
    "server.mjs", "verify.mjs", "worker.mjs", "VERSION"
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def package():
    manifest = (BUILD / "SHA256SUMS").read_text(encoding="ascii")
    data = {}
    for line in manifest.splitlines():
        digest, name = line.split("  ")
        path = BUILD / name
        if name not in ALLOWED or name in data or path.is_symlink() or not path.resolve().is_relative_to(BUILD):
            raise ValueError("Unexpected artifact: " + name)
        raw = path.read_bytes()
        if sha(raw) != digest:
            raise ValueError("Digest changed: " + name)
        if name.endswith((".mjs", ".js", ".json", ".html")) and any(marker in raw for marker in [
            b"-----BEGIN PRIVATE KEY-----", b"-----BEGIN OPENSSH", b"/Users/", b"file:///home/"]):
            raise ValueError("Unexpected environment data: " + name)
        data[name] = raw
    if set(data) != ALLOWED:
        raise ValueError("Build is missing: " + ", ".join(sorted(ALLOWED - set(data))))
    version = data["VERSION"].decode().strip()
    if not re.fullmatch(r"0\.2\.0-[a-f0-9]{12}", version):
        raise ValueError("Invalid version")
    data["SHA256SUMS"] = manifest.encode("ascii")
    target = io.BytesIO()
    with gzip.GzipFile(fileobj=target, mode="wb", filename="", mtime=0, compresslevel=9) as gz:
        with tarfile.open(mode="w", fileobj=gz, format=tarfile.USTAR_FORMAT) as archive:
            for name, raw in sorted(data.items()):
                header = tarfile.TarInfo(name)
                header.size = len(raw)
                header.mtime = header.uid = header.gid = 0
                header.mode = 0o644
                archive.addfile(header, io.BytesIO(raw))
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "commit-runtime.tgz"
    blob = target.getvalue()
    with tarfile.open(mode="r:gz", fileobj=io.BytesIO(blob)) as archive:
        if not all(archive.extractfile(k).read() == v for k, v in data.items()):
            raise ValueError("Pack/unpack mismatch")
    path.write_bytes(blob)
    (OUT / "commit-runtime.sha256").write_text(sha(blob) + "  " + path.name + "\n", encoding="ascii")
    (OUT / "VERSION").write_text(version + "\n", encoding="ascii")
    print(version, len(data), "files", len(blob), "bytes", sha(blob))


if __name__ == "__main__":
    package()
