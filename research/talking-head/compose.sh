#!/usr/bin/env bash
# compose.sh bubble|corner|side|rates <out.mp4> <picture 1280x720, 60 fps, with sound> [<real picture | 25 fps picture>]   examples to judge, with a label that says AI-made
# FACE is where the middle of the face is, from 0 to 1 of the width (0.54)
set -euo pipefail
kind=$1 out=$2 in=$3 other=${4:-}; face=${FACE:-0.54}; font=$(fc-match -f '%{file}' 'sans:bold'); mask=$TH/cache/circle-$$.png
text() { echo "drawtext=fontfile=$font:text='$1':fontsize=$2:fontcolor=white@0.8:x=$3:y=$4"; }
enc=(-c:v libx264 -preset fast -crf 17 -pix_fmt yuv420p -color_primaries bt709 -color_trc bt709 -colorspace bt709 -c:a aac -b:a 192k -movflags +faststart -metadata "comment=AI-made picture (lip movement)" -shortest)
page() { echo "color=0x14181f:s=$1:r=60,drawbox=x=iw*0.08:y=ih*0.42:w=iw*0.62:h=ih*0.022:c=0x3b82f6:t=fill,drawbox=x=iw*0.08:y=ih*0.47:w=iw*0.8:h=ih*0.012:c=0x475569:t=fill,drawbox=x=iw*0.08:y=ih*0.495:w=iw*0.74:h=ih*0.012:c=0x475569:t=fill,drawbox=x=iw*0.08:y=ih*0.52:w=iw*0.55:h=ih*0.012:c=0x475569:t=fill"; }
circle() { ffmpeg -v error -y -f lavfi -i "color=black:s=$((8 * $1))x$((8 * $1)),format=gray,geq=lum='255*lte(hypot(X-W/2+0.5,Y-H/2+0.5),W/2-8)',scale=$((2 * $1)):-1:flags=area" -frames:v 1 -update 1 "$mask"; }
small() { # <radius> <width of the camera picture>: a circle around the face
    echo "scale=$2:-2:flags=lanczos,crop=$((2 * $1)):$((2 * $1)):'min(max(iw*$face-$1,0),iw-$((2 * $1)))':'min(max(ih*0.44-$1,0),ih-$((2 * $1)))'"; }
case $kind in
    bubble) circle 128; ffmpeg -v error -y -f lavfi -i "$(page 1080x1920)" -i "$in" -loop 1 -framerate 60 -i "$mask" -filter_complex "[1:v]$(small 128 860),format=yuva444p[p];[2:v]format=gray[m];[p][m]alphamerge[b];[0:v][b]overlay=772:152:shortest=1,$(text 'AI-made test picture' 30 60 60)[v]" -map '[v]' -map 1:a "${enc[@]}" "$out";;
    corner) circle 170; ffmpeg -v error -y -f lavfi -i "$(page 1920x1080)" -i "$in" -loop 1 -framerate 60 -i "$mask" -filter_complex "[1:v]$(small 170 1142),format=yuva444p[p];[2:v]format=gray[m];[p][m]alphamerge[b];[0:v][b]overlay=1920-340-60:1080-340-60:shortest=1,$(text 'AI-made test picture' 26 60 50)[v]" -map '[v]' -map 1:a "${enc[@]}" "$out";;
    side) ffmpeg -v error -y -i "$in" -i "$other" -filter_complex "[1:v]fps=60,scale=1280:720,crop=720:720:iw*$face-360:0,$(text 'Real' 28 20 20)[r];[0:v]crop=720:720:iw*$face-360:0,$(text 'AI-made' 28 20 20)[a];[r][a]hstack[v]" -map '[v]' -map 0:a "${enc[@]}" "$out";;
    rates) circle 128; ffmpeg -v error -y -f lavfi -i "$(page 1080x1920)" -i "$in" -i "$other" -loop 1 -framerate 60 -i "$mask" -filter_complex "[3:v]format=gray,split[m][n];[1:v]$(small 128 860),format=yuva444p[p];[p][m]alphamerge[b];[2:v]fps=30,fps=60,$(small 128 860),format=yuva444p[q];[q][n]alphamerge[c];[0:v][c]overlay=200:152[x];[x][b]overlay=624:152:shortest=1,$(text '30 fps' 36 270 430),$(text '60 fps' 36 700 430),$(text 'AI-made test picture' 30 60 60)[v]" -map '[v]' -map 1:a "${enc[@]}" "$out";;
esac
[ ! -e "$mask" ] || trash "$mask"
