"""Launcher for change_police_rate.zip.

Python cannot import compiled extension modules from inside a zip file, so the
bundled dependencies under _vendor/ are extracted once to a per-build cache
directory and then added to sys.path before the script runs.

The cache directory defaults to $XDG_CACHE_HOME/change_police_rate (or
~/.cache/change_police_rate) and can be overridden with CPR_CACHE_DIR.
"""

import os
import runpy
import shutil
import sys
import tempfile
import zipfile

VENDOR_PREFIX = "_vendor/"
MIN_PYTHON = (3, 9, 2)


def cache_root() -> str:
    override = os.environ.get("CPR_CACHE_DIR")
    if override:
        return override
    base = os.environ.get("XDG_CACHE_HOME") or os.path.join(os.path.expanduser("~"), ".cache")
    return os.path.join(base, "change_police_rate")


def extract_vendor(archive_path: str) -> str:
    with zipfile.ZipFile(archive_path) as archive:
        build_id = archive.read("BUILD_ID").decode().strip()
        target = os.path.join(cache_root(), build_id)
        if os.path.isfile(os.path.join(target, ".complete")):
            return target

        os.makedirs(cache_root(), mode=0o700, exist_ok=True)
        staging = tempfile.mkdtemp(prefix=f".{build_id}-", dir=cache_root())
        try:
            staging_real = os.path.realpath(staging)
            for member in archive.infolist():
                if not member.filename.startswith(VENDOR_PREFIX) or member.is_dir():
                    continue
                relative = member.filename[len(VENDOR_PREFIX):]
                destination = os.path.realpath(os.path.join(staging, relative))
                if os.path.commonpath([staging_real, destination]) != staging_real:
                    raise RuntimeError(f"Refusing to extract unsafe path: {member.filename}")
                os.makedirs(os.path.dirname(destination), exist_ok=True)
                with archive.open(member) as source, open(destination, "wb") as output:
                    shutil.copyfileobj(source, output)
            with open(os.path.join(staging, ".complete"), "w") as marker:
                marker.write(build_id + "\n")
            try:
                os.rename(staging, target)
            except OSError:
                # Another process finished extracting the same build first.
                if not os.path.isfile(os.path.join(target, ".complete")):
                    raise
        finally:
            if os.path.isdir(staging):
                shutil.rmtree(staging, ignore_errors=True)
        return target


def main() -> None:
    if sys.version_info < MIN_PYTHON:
        sys.exit("change_police_rate.zip requires Python %d.%d.%d or later" % MIN_PYTHON)

    archive_path = os.path.dirname(os.path.abspath(__file__))
    vendor_dir = extract_vendor(archive_path)
    sys.path.insert(0, vendor_dir)
    sys.argv[0] = archive_path
    runpy.run_module("change_police_rate", run_name="__main__")


main()
