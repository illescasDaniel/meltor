#!/usr/bin/env bash
# Makes the files the website plays from the finished film. First: npm run meltor -- site/film/video.ts --overwrite
set -euo pipefail
cd "$(dirname "$0")"
film=film/video.mp4 out=public/media
export SVT_LOG=1
ff() { ffmpeg -hide_banner -v error -nostdin -y "$@"; }
# In the background, five at a time: each of them reads 4K, and all at once need more than 20 GB of RAM.
job() { while [ "$(jobs -rp | wc -l)" -ge 5 ]; do wait -n; done; "$@" & }
still() { ff -ss "$2" -i "$film" -frames:v 1 -vf "scale=$3:-2:in_color_matrix=bt709" -c:v libwebp -quality 84 "$out/$1.webp"; }
clip() { local all=(film/.meltor/clips/"$1"-*.mp4); ls -t "${all[@]}" | head -1; }
mkdir -p "$out"

job ff -i "$film" -vf scale=1920:-2:flags=lanczos -c:v libsvtav1 -preset 4 -crf 47 -g 60 -pix_fmt yuv420p10le -c:a aac -b:a 160k -movflags +faststart "$out/film-av1.mp4"
job ff -i "$film" -vf scale=1600:-2:flags=lanczos,fps=30 -c:v libx264 -preset slow -crf 28 -g 30 -pix_fmt yuv420p -c:a aac -b:a 160k -movflags +faststart "$out/film.mp4"

# One loop for every plugin, from its clip: name, seconds, second of its poster. With a fourth number it comes from the film,
# at that second: captions are transparent, and need what is under them.
while read -r name length poster from; do
  if [ -n "$from" ]; then file=$film; else file=$(clip "$name") from=0; fi
  job ff -ss "$from" -t "$length" -i "$file" -an -vf scale=1280:-2:flags=lanczos,fps=30 -c:v libx264 -preset slow -crf 29 -pix_fmt yuv420p -movflags +faststart "$out/$name.mp4"
  job ff -ss "$from" -t "$length" -i "$file" -an -vf scale=1280:-2:flags=lanczos,fps=30 -c:v libsvtav1 -preset 4 -crf 44 -pix_fmt yuv420p10le -movflags +faststart "$out/$name-av1.mp4"
  job ff -ss "$(awk "BEGIN { print $from + $poster }")" -i "$file" -frames:v 1 -vf "scale=1280:-2:in_color_matrix=bt709" -c:v libwebp -quality 82 "$out/$name.webp"
done <<'LOOPS'
cubes 4 1.8
words 4 0.6
glass 4 2.2
circles 4 2.6
page 4 3.6
check 5 4.5
lips 4 2 28
heard 4 3.6
captions 4 2 32
LOOPS

job still poster 3 1920
for s in 3 9.8 14.6; do job still "still-$s" "$s" 960; done
job ff -ss 3 -i "$film" -frames:v 1 -vf "scale=1200:-2:in_color_matrix=bt709,crop=1200:630" -q:v 3 "$out/share.jpg"

# The loudest sample of every tenth of a second, for the waveform.
ff -i film/media/music.wav -ac 1 -ar 8000 -f s16le - | node -e '
  const chunks = [];
  process.stdin.on("data", (c) => chunks.push(c)).on("end", () => {
    const b = Buffer.concat(chunks), peaks = [];
    for (let i = 0; i + 1600 <= b.length; i += 1600) { let p = 0; for (let k = 0; k < 1600; k += 2) p = Math.max(p, Math.abs(b.readInt16LE(i + k))); peaks.push(+(p / 32768).toFixed(2)); }
    console.log(JSON.stringify(peaks));
  });' > "$out/peaks.json"
while [ -n "$(jobs -rp)" ]; do wait -n; done
du -ch "$out"/*
