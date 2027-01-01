# Pitch video (three.js, with narration and sound effects)

`RideSaathi_pitch_animated.mp4` is a 3-minute video rendered from `index.html` + `main.js`: a three.js scene with a moving road, a low-poly motorbike that rides and falls, a countdown ring, the real feature importances of the crash model, a 3D city with the near-miss hotspots appearing day by day, the SOS path, and the real night-footage clip with the detector's boxes and alerts drawn on it. Every number comes from the repo's result files.

Sound: narration is ElevenLabs speech (script in `script.json`, audio in `narration/`); the sound effects and ambient bed are synthesized by `tools/make_pitch_audio.py` (nothing downloaded, nothing copyrighted).

## Rebuild

```bash
python3 -m http.server 8800 --directory .          # from the repo root
node tools/render_pitch_video.mjs frames 24        # needs Playwright + Chromium; about 5 minutes
python3 tools/make_pitch_audio.py docs/video mix.wav
ffmpeg -framerate 24 -i frames/f%06d.jpg -i mix.wav -af loudnorm=I=-14:TP=-1.5 \
  -c:v libx264 -crf 22 -pix_fmt yuv420p -c:a aac -shortest docs/video/RideSaathi_pitch_animated.mp4
```

You can also open `http://127.0.0.1:8800/docs/video/` and call `renderAt(seconds)` in the console to scrub the animation.

## Use the team's own voice

The narration currently uses a stock ElevenLabs voice (Ilia). To use a cloned voice: clone it in ElevenLabs, generate each line of `script.json` with that voice, save the files over `narration/NN_name.mp3`, update `durations.json` (lengths in seconds), and rebuild as above.

## Privacy

Scene 5 and `clip/` use frames from one real street recording; faces and number plates are visible. Blur them before publishing the video outside the team.
