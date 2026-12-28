#!/usr/bin/env bash
# Build change_police_rate.zip: a self-contained zipapp bundling Netmiko and all
# of its dependencies for one target platform.
#
# Usage: ./build_zip.sh
#
# Environment overrides:
#   PYTHON       Python used to run pip and zipapp (default: python3)
#   PLATFORMS    pip --platform tags of the target host
#                (default: manylinux2014_x86_64 manylinux_2_28_x86_64)
#   PY_VERSIONS  Target Python versions; the first one is used to resolve the
#                dependency versions (default: 3.9.2 3.10 3.11 3.12 3.13 3.14)
#   OUTPUT       Output file (default: change_police_rate.zip next to this script)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PYTHON="${PYTHON:-python3}"
PLATFORMS="${PLATFORMS:-manylinux2014_x86_64 manylinux_2_28_x86_64}"
PY_VERSIONS="${PY_VERSIONS:-3.9.2 3.10 3.11 3.12 3.13 3.14}"
OUTPUT="${OUTPUT:-$HERE/change_police_rate.zip}"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
STAGE="$WORK/stage"
VENDOR="$STAGE/_vendor"
mkdir -p "$VENDOR"

platform_args=()
for platform in $PLATFORMS; do
    platform_args+=(--platform "$platform")
done

pip_install() {
    local python_version="$1" target="$2"
    shift 2
    "$PYTHON" -m pip install --quiet --disable-pip-version-check --ignore-installed \
        --no-compile --only-binary=:all: --implementation cp \
        --python-version "$python_version" "${platform_args[@]}" \
        --target "$target" "$@"
}

read -r -a versions <<< "$PY_VERSIONS"

echo "Resolving netmiko for Python ${versions[0]} on: $PLATFORMS"
pip_install "${versions[0]}" "$VENDOR" netmiko

# Pin every resolved distribution so the other Python versions get the same releases.
"$PYTHON" - "$VENDOR" > "$STAGE/requirements.lock" <<'EOF'
import pathlib, sys
from importlib.metadata import Distribution
for path in sorted(pathlib.Path(sys.argv[1]).glob("*.dist-info")):
    meta = Distribution.at(path).metadata
    print(f"{meta['Name']}=={meta['Version']}")
EOF

# Compiled modules that are not abi3 are tagged per Python version
# (for example _cffi_backend.cpython-312-x86_64-linux-gnu.so), so they can sit
# side by side in the same directory.
for version in "${versions[@]:1}"; do
    echo "Adding compiled modules for Python $version"
    extra="$WORK/py-$version"
    pip_install "$version" "$extra" --no-deps -r "$STAGE/requirements.lock"
    (cd "$extra" && find . -name '*.so' -print) | while read -r so; do
        if [[ ! -e "$VENDOR/$so" ]]; then
            mkdir -p "$VENDOR/$(dirname "$so")"
            cp "$extra/$so" "$VENDOR/$so"
        fi
    done
done

rm -rf "$VENDOR/bin"
find "$VENDOR" -name '__pycache__' -type d -prune -exec rm -rf {} +

cp "$HERE/change_police_rate.py" "$STAGE/change_police_rate.py"
cp "$HERE/zipapp_main.py" "$STAGE/__main__.py"

"$PYTHON" - "$STAGE" > "$STAGE/BUILD_ID" <<'EOF'
import hashlib, pathlib, sys
root = pathlib.Path(sys.argv[1])
digest = hashlib.sha256()
for path in sorted(p for p in root.rglob("*") if p.is_file()):
    digest.update(str(path.relative_to(root)).encode() + b"\0")
    digest.update(path.read_bytes())
print(digest.hexdigest()[:16])
EOF

rm -f "$OUTPUT"
"$PYTHON" -m zipapp "$STAGE" --output "$OUTPUT" --python "/usr/bin/env python3" --compress
echo "Built $OUTPUT ($(du -h "$OUTPUT" | cut -f1), build $(cat "$STAGE/BUILD_ID"))"
echo "Bundled:"
sed 's/^/  /' "$STAGE/requirements.lock"
