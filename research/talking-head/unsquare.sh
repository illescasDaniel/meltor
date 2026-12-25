#!/usr/bin/env bash
# unsquare.sh <square result> <whole picture> <x of the square> <out.mp4>   puts the square of a photo model back into the still 1920x1080 picture, with soft sides
set -euo pipefail
ffmpeg -v error -y -loop 1 -framerate 25 -i "$2" -i "$1" -filter_complex "[1:v]scale=1080:1080:flags=lanczos,format=yuva444p,geq=lum='p(X,Y)':cb='p(X,Y)':cr='p(X,Y)':a='255*min(1,min(X,W-1-X)/60)'[s];[0:v][s]overlay=$3:0:shortest=1,format=yuv420p[v]" -map '[v]' -map 1:a -c:v libx264 -crf 14 -preset fast -c:a copy "$4"
