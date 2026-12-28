#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
extension="$root/extension"
output_dir="$root/dist"
output="$output_dir/talal-reactor-extension.zip"

if ! command -v zip >/dev/null 2>&1; then
  echo "Error: zip is required to package the extension." >&2
  exit 1
fi

if [[ ! -f "$extension/manifest.json" ]]; then
  echo "Error: extension/manifest.json was not found." >&2
  exit 1
fi

mkdir -p "$output_dir"
temporary="$(mktemp "$output_dir/.talal-reactor-extension.XXXXXX")"
trap 'rm -f "$temporary"' EXIT

(
  cd "$extension"
  zip -r -X "$temporary" . -x 'test/*' '.DS_Store' '*/.DS_Store' '*backup*.json' '*/*backup*.json'
)

mv "$temporary" "$output"
trap - EXIT
printf 'Packaged extension: %s\n' "$output"
