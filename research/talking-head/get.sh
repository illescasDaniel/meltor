#!/usr/bin/env bash
# get.sh <repo> <folder> <file>...   official Hugging Face files, no token, resumable
set -euo pipefail
r=$1; d=$TH/models/$2; shift 2
for f in "$@"; do mkdir -p "$d/$(dirname "$f")"; [ -e "$d/$f" ] || { curl -sfL --retry 5 -C - -o "$d/$f.part" "https://huggingface.co/$r/resolve/main/$f" && mv "$d/$f.part" "$d/$f" || echo "FAIL $r $f"; }; done
