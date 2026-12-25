#!/usr/bin/env bash
# to60.sh <25 fps result> <out.mp4>   1280x720 at 60 fps with RIFE (RIFE = the script that interpolates: <in> <out> --exact 60 --scale 0.5), sound copied
set -euo pipefail
t=$TH/cache/tmp/rife-$$; mkdir -p "$t"; export PYTHONDONTWRITEBYTECODE=1
ffmpeg -v error -y -i "$1" -an -vf scale=1280:720:flags=lanczos,format=yuv420p -c:v libx264 -crf 8 -preset fast -color_primaries bt709 -color_trc bt709 -colorspace bt709 "$t/in.mp4"
"${RIFE:?}" "$t/in.mp4" "$t/60.mp4" --exact 60 --scale 0.5
ffmpeg -v error -y -i "$t/60.mp4" -i "$1" -map 0:v -map 1:a -c:v libx264 -crf 14 -preset fast -pix_fmt yuv420p -color_primaries bt709 -color_trc bt709 -colorspace bt709 -c:a copy -movflags +faststart -metadata "comment=AI-made picture (lip movement)" "$2"
trash "$t"
