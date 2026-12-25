#!/usr/bin/env bash
# install.sh <environment> <python version> <torch version> <torchvision version> <uv pip arguments>...   one environment per model; files are shared through $TH/cache/uv
set -uo pipefail
export UV_CACHE_DIR=$TH/cache/uv UV_HTTP_TIMEOUT=300 VIRTUAL_ENV=$TH/env/$1
[ -d "$VIRTUAL_ENV" ] || uv venv -q --python "$2" "$VIRTUAL_ENV"
again() { for _ in 1 2 3 4; do "$@" && return 0; sleep 3; done; return 1; }
again uv pip install -q "torch==$3" "torchvision==$4" "torchaudio==$3" --index-url https://download.pytorch.org/whl/cu128 || exit 1
shift 4; [ $# -eq 0 ] || again uv pip install -q "$@"
