#!/usr/bin/env bash
# run.sh <environment> <script or module arguments>...   Python of one model, with all caches in $TH and no network
set -euo pipefail
export TH="${TH:?folder for models, environments and results}"
export UV_CACHE_DIR=$TH/cache/uv HF_HOME=$TH/cache/hf TORCH_HOME=$TH/cache/torch XDG_CACHE_HOME=$TH/cache/xdg TBDUB_CACHE_DIR=$TH/cache/tbdub TMPDIR=$TH/cache/tmp MPLCONFIGDIR=$TH/cache/mpl
export HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 HF_HUB_DISABLE_IMPLICIT_TOKEN=1 DO_NOT_TRACK=1 PYTHONDONTWRITEBYTECODE=1 GLOG_minloglevel=2
export PYTORCH_ALLOC_CONF=expandable_segments:True
mkdir -p "$TMPDIR"; e=$1; shift
exec "$TH/env/$e/bin/python" "$@"
