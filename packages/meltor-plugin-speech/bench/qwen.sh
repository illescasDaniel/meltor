#!/usr/bin/env bash
# qwen.sh <kind>: Qwen3-ASR, and for takes its aligner with the true text
q="${SPEECH_BENCH:?}/env/q/bin/python"; here="$(dirname "${BASH_SOURCE[0]}")"
"$q" "$here/qwen.py" "$1" hear qwen3
if [ "$1" = take ]; then "$q" "$here/qwen.py" take known qwen3-known; fi
