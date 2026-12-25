#!/usr/bin/env bash
# sdr.sh <HLG clip> <start s> <duration s> <width> <height> <fps> <out.mkv>   part of a clip as Rec.709, nearly lossless, with its own sound
set -euo pipefail
ffmpeg -nostdin -v error -y -init_hw_device vulkan=vk:0 -filter_hw_device vk -ss "$2" -t "$3" -i "$1" -map 0:v:0 -map 0:a:0 \
  -vf "fps=$6:round=near,libplacebo=w=$4:h=$5:colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv:tonemapping=bt.2390:gamut_mode=perceptual:format=yuv420p" \
  -c:v libx264 -preset fast -crf 6 -c:a pcm_s16le -ar 48000 -ac 1 "$7"
