# Breezer shorts

Two vertical (1080×1920, 30 fps) films for social video.

| File | Length | Voice | Idea | Closing line |
| --- | --- | --- | --- | --- |
| `breezer-unwatched.mp4` | 31 s | Brian | Trackers gather around an article and build a live visitor profile. Breezer cuts every line, blocks new trackers and empties the profile. | Browse unwatched. |
| `breezer-light.mp4` | 28.5 s | Jessica | A simple homepage sinks under pop-ups, toolbars and sign-in walls. A gust clears it and it becomes Breezer: sidebar, assistant, quiet. | The web, without the weight. |

The voiceovers were recorded on ElevenLabs **Eleven v4**. The takes and their word timings are in `src/voice/`. The ElevenLabs account used may not cover commercial use, so check the plan before running these as paid ads.

All music and sound effects are original and are synthesised by `src/score.py` from the voice timings. The mix keeps the music 12 dB under the voice and is mastered to −14 LUFS with a −1 dBTP ceiling.

## Editing and rendering

Each film is one HTML page in `src/`. Every visual is a function of time. Open a page in Chrome to watch it loop, or add `?t=12.5` to the URL to hold one frame.

```sh
SHORTS_TOOLS=/dir/with/node_modules/playwright-core FFMPEG=/path/to/ffmpeg \
  node shorts/src/render.mjs unwatched          # full render
node shorts/src/render.mjs light 3 9.5 20       # stills only
```

Rendering needs Google Chrome, Node 22, Python 3 with NumPy and SciPy, and an ffmpeg build that includes libx264.
