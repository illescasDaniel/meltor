#!/usr/bin/env bash
# py.sh <script.py> [args]: Python of $SPEECH_BENCH/env/a, with the CUDA libraries of the NVIDIA wheels, for CTranslate2
: "${SPEECH_BENCH:?folder with data, models, env and results}"
n="$SPEECH_BENCH/env/a/lib/python3.12/site-packages/nvidia"
export LD_LIBRARY_PATH="$n/cublas/lib:$n/cudnn/lib" HF_HUB_DISABLE_TELEMETRY=1 PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True
exec "$SPEECH_BENCH/env/a/bin/python" "$(dirname "${BASH_SOURCE[0]}")/$1" "${@:2}"
