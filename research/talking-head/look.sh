#!/usr/bin/env bash
# look.sh <out.png> <crop WxH+X+Y> <frames, as 40,60,80> <video>...   one row per video, the same frames in each
set -euo pipefail
out=$1; IFS='x+' read -r w h x y <<< "$2"; sel=$(sed 's/\([0-9]*\)/eq(n\\,\1)/g; s/,eq/+eq/g; s/\\+/\\,/g' <<< "$3"); n=$(tr -cd , <<< "$3" | wc -c); shift 3; in=(); f=; k=0
for v; do in+=(-i "$v"); f+="[$k:v]select='$sel',crop=$w:$h:$x:$y,scale=320:-2,tile=$((n + 1))x1[r$k];"; k=$((k + 1)); done
all=$(for ((i = 0; i < k; i++)); do printf '[r%d]' $i; done)
[ $k = 1 ] && f=${f%\[r0\];} || f+="${all}vstack=$k"
ffmpeg -v error -y "${in[@]}" -filter_complex "$f" -frames:v 1 -update 1 "$out"
