#!/usr/bin/env bash
# job.sh model|measure <free MiB> <RAM GiB> <name> <environment> <script> <arguments>...   one job in the shared slot; log and peak memory in $TH/logs/<name>.*
set -uo pipefail
export TH="${TH:?}"; here=$(cd "$(dirname "$0")" && pwd); kind=$1 v=$2 r=$3 name=$4 e=$5; shift 5
"$TH/../next/slot.sh" "$kind" -v "$v" -r "$r" -t 10 "talking-head: $name" -- python3 "$here/peak.py" "$TH/logs/$name.peak.json" "$here/run.sh" "$e" "$@" > "$TH/logs/$name.log" 2>&1; code=$?
grep -E "Error|error|^\[|PEAK|Killed|gave up|video_s" "$TH/logs/$name.log" | tail -${LINES_OUT:-14}; exit $code
