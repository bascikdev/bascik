# The @bascik/ai map

The whole package as one [fraktul](https://github.com/fraktul/fraktul) model, [`model.yaml`](model.yaml): a map you
click through from the package down to a line of source, and narrated tours that walk a newcomer through it. Start
with the tour "Start here: one message, end to end"; each area of the package has its own tours after it.

fraktul is not on npm yet. Clone it once next to this repository, or point `FRAKTUL_HOME` at your checkout:

```bash
git clone https://github.com/fraktul/fraktul.git ~/github/fraktul
```

```bash
yarn workspace @bascik/ai map:check   # every file, function, box, cue and tour step the model names must exist
```

```bash
yarn workspace @bascik/ai map         # the map at http://localhost:8080
```

```bash
yarn workspace @bascik/ai map:voice   # speak the tours again after their narration changes (Apple silicon, uv, ffmpeg)
```

```bash
yarn workspace @bascik/ai map:build   # a static folder, arch/fraktul-dist/
```

## The spoken tours

The narration is spoken on your own machine, never in the browser: `map:voice` runs Kokoro (the
`mlx-community/Kokoro-82M-bf16` model, voice `bf_emma`) through mlx-audio, and writes one MP3 a step to
`.fraktul/voice/<tour>/<step>.mp3`, with `voice.json` holding each step's length, captions and the times of its
highlight cues. Those are committed, so the map plays its tours for anyone who opens it, with nothing to install.
The per-sentence recordings in `.fraktul/voice/cache/` are what makes a second run fast: only changed sentences are
spoken again. They stay out of git.

## When the code changes

The map is only worth having while it is right, so it changes in the same pull request as the code.

- A file or function the model names moved or was renamed: `map:check` fails and names the block. Fix the anchor.
- A new file: `map:check` lists it as not in the model. Add it to the block it belongs to, or make a block for it.
- How two parts talk changed: redraw the arrow in the diagram that shows them.
- A tour step's box is gone, or its narration no longer says what the code does: rewrite the step, then run
  `map:voice` again and commit the audio it changed.
