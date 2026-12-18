"""Bouwt de Chrome Web Store-upload: dist/trustlayer-<versie>.zip.

    python3 tools/package_extension.py

Neemt alleen op wat de extensie nodig heeft (manifest.json, src/, icons/), dus geen tests/ en demo/.
Controleert daarna dat elk bestand waar het manifest naar verwijst in de zip zit, dat er geen bestand in zit waar
niets naar verwijst, en dat de zip geen symlinks, verborgen bestanden of bronkaarten bevat. Exit 1 bij een fout.
Alleen stdlib.
"""

import json
import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT = ROOT / "edge_ui"
DIST = ROOT / "dist"
INCLUDE = ("manifest.json", "src", "icons")
SKIP_SUFFIXES = (".map", ".md", ".orig", ".swp")


def collect() -> list[Path]:
    files = []
    for entry in INCLUDE:
        path = EXT / entry
        candidates = [path] if path.is_file() else sorted(p for p in path.rglob("*") if p.is_file() or p.is_symlink())
        for p in candidates:
            rel = p.relative_to(EXT)
            if p.is_symlink():
                raise SystemExit(f"FOUT: symlink in de extensie: {rel}")
            if any(part.startswith(".") for part in rel.parts) or p.suffix in SKIP_SUFFIXES:
                continue
            files.append(p)
    return files


def manifest_references(manifest: dict) -> set[str]:
    refs = set(manifest.get("icons", {}).values())
    refs |= set(manifest.get("action", {}).get("default_icon", {}).values())
    refs.add(manifest["background"]["service_worker"])
    for script in manifest.get("content_scripts", []):
        refs |= set(script.get("js", [])) | set(script.get("css", []))
    if "options_ui" in manifest:
        refs.add(manifest["options_ui"]["page"])
    return refs


def page_assets(page: Path) -> set[str]:
    """Scripts en stylesheets die een extensiepagina laadt (src="..." / href="..."), relatief aan edge_ui/."""
    html = page.read_text(encoding="utf-8")
    found = set()
    for ref in re.findall(r'(?:src|href)="([^"#?:]+)"', html):
        found.add((page.parent / ref).resolve().relative_to(EXT.resolve()).as_posix())
    return found


def main() -> int:
    manifest = json.loads((EXT / "manifest.json").read_text(encoding="utf-8"))
    version = manifest["version"]
    files = collect()
    names = {p.relative_to(EXT).as_posix() for p in files}

    refs = manifest_references(manifest)
    if "options_ui" in manifest:
        refs |= page_assets(EXT / manifest["options_ui"]["page"])
    missing = sorted(refs - names)
    unused = sorted(names - refs - {"manifest.json"})
    if missing:
        print("FOUT: het manifest verwijst naar bestanden die ontbreken:", *missing, sep="\n  ")
        return 1
    if unused:
        print("FOUT: bestanden waar niets naar verwijst (opruimen of in het manifest opnemen):", *unused, sep="\n  ")
        return 1

    DIST.mkdir(exist_ok=True)
    out = DIST / f"trustlayer-{version}.zip"
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for p in files:
            # Fixed timestamp: the same sources always give the same zip.
            info = zipfile.ZipInfo(p.relative_to(EXT).as_posix(), date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            zf.writestr(info, p.read_bytes())

    with zipfile.ZipFile(out) as zf:
        listed = zf.namelist()
        assert zf.testzip() is None
    size = out.stat().st_size
    print(f"{out.relative_to(ROOT)}  versie {version}, {len(listed)} bestanden, {size / 1024:.1f} KiB")
    for name in listed:
        print(f"  {name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
