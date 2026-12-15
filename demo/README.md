# Homi demo reel

A hidden page that plays screen recordings of the prototype ("scenes") inside a phone frame. It adds speed control, pauses and annotations, plays several scenes as one reel, and exports the reel as a video for slides.

It isn't linked from the prototype. Open it directly:
- locally: http://localhost:8080/demo/ (run `python3 -m http.server 8080` in the repo folder first)
- online: https://renter-prototype.vercel.app/demo/

| Link | Plays |
|---|---|
| `/demo/` | The default reel (`defaultReel` in `scenes.json`) |
| `/demo/?reel=tomorrow` | A named reel |
| `/demo/?scenes=intro,letter` | Any scenes, in this order |
| `/demo/?live=three-parts` | **Live mode.** The phone shows the real, clickable prototype (voice notes play their sound), with tags on a see-through layer that lets every click through. **R** restarts the chat, **F** full screen |
| `/demo/?loop` | Starts on its own and plays the reel over and over (add it to any link, e.g. `?reel=tomorrow&loop`). The 🔁 button or **L** turns looping on and off |
| `/demo/?edit` | Shows the time and speed; click the phone screen to copy a point for an annotation |

**Keys**

| Key | Action |
|---|---|
| Space | Play / pause |
| R | Replay the scene |
| ← / → | Previous / next scene |
| − / + | Slower / faster (0.25×–2×) |
| F | Full screen |
| H | Hide / show the controls |
| M | Sound on or off |
| Esc | Stop an export |

**Export video** plays the reel once and downloads `homi-demo-<reel>.mp4`, at 1920 × 1080 and 60 fps. In Firefox you get `.webm` instead.
- It runs in real time, so keep the tab visible.
- It uses the current speed setting.
- The controls are never in the video.

## Adding a scene

1. **Recording:** put it in `demo/raw/<number>-<name>/` (git-ignored; see `demo/raw/README.md`). Convert it for the web:

   ```bash
   avconvert -s demo/raw/01-intro/recording.mov -o demo/videos/intro.mp4 -p Preset1920x1080 --replace
   ```

2. **Scene entry:** add it to `scenes.json`. All times are the **recording's own clock**, as QuickTime shows it.

   ```json
   "intro": {
     "title": "Starting the chat",
     "video": "videos/intro.mp4",
     "crop": { "x": 0, "y": 0, "w": 390, "h": 844 },
     "start": 0.5, "end": 12,
     "speed": 1,
     "segments": [{ "from": 3, "to": 6, "speed": 0.5 }],
     "holds": [{ "at": 7.2, "seconds": 2 }],
     "annotations": [
       { "from": 4, "to": 8, "point": [0.22, 0.85], "side": "left", "text": "Every answer ends with a voice note", "icon": "mic" },
       { "from": 8.5, "to": 11, "point": [0.86, 0.72], "text": "Icons and words for every choice" }
     ]
   }
   ```

   | Field | Meaning |
   |---|---|
   | `crop` | Optional. The part of the recording that is the phone screen, in the video's pixels. Leave it out if the recording is only the screen |
   | `start` / `end` | Optional trim |
   | `speed` | The scene's speed |
   | `segments` | Optional time ranges at another speed |
   | `holds` | Optional freezes |
   | `point` | Leave it out for a tag on its own beside the phone (no dot or line), placed with `side` and `labelY`. Otherwise: where the dot sits at `from`: 0–1 across and down the phone screen |
   | `follow` | Optional. `false` keeps the dot fixed instead of following the item as the chat scrolls |
   | `track` | Written by `tools/track.py`; don't edit by hand |
   | `side` | Optional: `left` or `right`; otherwise the side nearer the dot |
   | `labelY` | Optional: the tag's height, 0–1 down the screen |
   | `icon` | Optional. One of: check, cross, question, document, wrench, users, globe, camera, upload, door, gavel, signpost, bridge, tree, pin, mic, homi. Or a path to an SVG |
   | `maxWidth` | Optional. Tags wrap to more lines above it (default 520) |

3. **Reel:** add the scene's name to a reel in `reels`.
4. **Make annotations stick to their item:** run, from `demo/`:
   ```
   uv run --with opencv-python-headless python tools/track.py
   ```
   It follows the patch under each `point` through the recording and saves its path as `track`, so the dot, line and tag move with the message or button as the chat scrolls. Each annotation hides while its item is off the screen. Run it again whenever you change a `point`, `from`, `to` or the recording.

## Look

The tags copy the Homi sticker caption:
- `#FFE0DA` background, with a white border
- Outfit SemiBold in `#FF3319`

The dot is Homi olive `#C4BF34` with a white ring. The line is ink `#22251b`. The phone frame and cream background match the prototype.

The font is Outfit (SIL Open Font License), loaded from Google Fonts like the main prototype page. The icons are from the Homi prototype: Lucide (ISC) and Tabler (MIT) two-tone icons, plus the Homi face.

## Live mode

Live scenes go under `"live"` in `scenes.json`. Each annotation finds its part of the chat by a CSS selector, so it stays on it as the chat scrolls and hides when it's off the screen:

```json
"live": {
  "three-parts": {
    "title": "Every Homi message has 3 parts",
    "jump": "1.2",
    "annotations": [
      { "target": "[data-message-id=\"intro\"] .wa-text", "side": "left", "anchor": [0, 0.85], "text": "Text", "icon": "document", "delay": 0.3 }
    ]
  }
}
```

| Field | Meaning |
|---|---|
| `jump` | Optional: the side-menu number to start the chat at (as in the prototype's outline). Leave it out to start at the beginning |
| `target` | The chat element, e.g. `[data-message-id="intro-voice"] .voice`. If several match, the last one is used |
| `anchor` | Optional: where the dot sits on the element, 0–1 across and down (default: the middle of its left or right edge). Pick a spot that isn't a button |
| `delay` | Seconds after the element appears before its tag shows |
| `dot` | `false` for a tag on its own (no dot or line), placed with `side` and `labelY`; it shows once `target` appears |

Live mode isn't recorded by **Export video**. To film it, screen-record the browser with system audio.

