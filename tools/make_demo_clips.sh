#!/usr/bin/env bash
# Draw detections and alerts on the video and cut labelled demo clips.
#   tools/make_demo_clips.sh VIDEO RESULTS.json WORKDIR
# Needs ffmpeg, Python with Pillow, and the frames folder used by replay_video.mjs in WORKDIR/frames.
set -euo pipefail
VIDEO="$1"; RESULTS="$2"; WORK="$3"; here="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$WORK/ov" "$WORK/clips"
python3 "$here/make_overlay.py" "$RESULTS" "$WORK/frames" "$WORK/ov"
ffmpeg -nostdin -v error -y -framerate 5 -i "$WORK/ov/ov%05d.png" -vf fps=30 -c:v qtrle "$WORK/ov.mov"
ffmpeg -nostdin -v error -y -i "$VIDEO" -i "$WORK/ov.mov" -filter_complex "[0:v][1:v]overlay=shortest=1,format=yuv420p[v]" -map "[v]" -c:v libx264 -preset veryfast -crf 23 -an "$WORK/annotated.mp4"
# clips: start|seconds|name  (edit to choose moments; see docs/demo_clips.md)
while IFS='|' read -r start dur name; do
  [ -z "$start" ] && continue
  ffmpeg -nostdin -v error -y -ss "$start" -i "$WORK/annotated.mp4" -t "$dur" -c:v libx264 -preset veryfast -crf 22 -an -movflags +faststart "$WORK/clips/$name.mp4" </dev/null
done < "$here/demo_clips.txt"
echo "clips in $WORK/clips"
