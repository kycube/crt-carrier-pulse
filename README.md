# CRT Carrier Pulse

A live WebGL2 page background: a glowing carrier line on black, filmed off an old CRT. Warm and cool lobes swell and spike off the line like an equalizer reacting to someone speaking, while the set adds grain, interlace, colour bleed, weak-reception static, vertical-hold roll, a degauss wobble and a realistic power-on and power-off.

![Still frame](docs/preview.jpg)

The tube always sits inside the device's safe area plus a margin, so notches, rounded corners and home indicators never clip it. In portrait it runs vertically.

No microphone is used. The "voice" is synthetic, and the page nudges it: clicks add short bursts of speech, scrolling stirs the horizontal sync, entering a section knocks the reception for a moment, and the voice quietens further down the page.

## Run it

It's plain files with no build step. Serve the folder and open it:

```bash
python3 -m http.server 8123
```

Then go to <http://localhost:8123>. The buttons in the corner trigger power, talk, roll, slip and degauss, and **Stats** shows the frame rate and render scale.

## Use it on a page

```html
<canvas id="crt" aria-hidden="true"></canvas>
<script src="crt-background.js"></script>
<script>
  const crt = new CRTBackground(document.getElementById('crt'));
  crt.start();
</script>
```

Make the canvas fixed and full-screen behind your content, and include `viewport-fit=cover` in the viewport meta tag so the safe-area insets are known. See `index.html` for the styling and for wiring up scroll and click reactions.

Mark text blocks with `data-crt-dim` and the background dims softly behind them, for up to four blocks on screen at once.

### Options

| Option | Default | |
|---|---|---|
| `fps` | `30` | Frame rate cap |
| `pitch` | `12` | Phosphor pitch in CSS px |
| `marginFrac` | `0.04` | Gap between the safe area and the tube, as a fraction of the short side |
| `startScale` | `1.25` | Initial render scale (device px per CSS px) |
| `maxScale` | `2` | Upper limit for the render scale (also capped by `devicePixelRatio`) |
| `dimSelector` | `'[data-crt-dim]'` | Elements to dim behind; `null` turns dimming off |
| `dimAmount` | `0.55` | How much to dim |
| `autoPower` | `true` | Play the power-on sequence at start |

### Methods

| Method | |
|---|---|
| `start()` / `stop()` | Run or pause the animation (pause it while the tab is hidden) |
| `excite(amp)` | Inject a short burst of speech |
| `hit(seconds)` | Knock the reception briefly |
| `trigger(kind)` | `'roll'`, `'slip'` or `'degauss'` |
| `powerOn()` / `powerOff()` | Switch the set on or off; `powerOff()` returns a promise that resolves once the screen is dark |
| `setScroll(velocity, duck)` | Scroll velocity in px/s, and how much (0–1) to quieten the voice |
| `renderStill(t)` | Draw one frozen frame at time `t` |

## Performance

The CPU computes the voice and signal state once per frame. The GPU draws everything in a single fragment shader, and the static glass layer (haze, dust, colour purity) is baked once per resize. The engine watches frame timing and steps the render scale and effect quality down or up to hold 30 fps. With `prefers-reduced-motion` it draws a single still frame. Without WebGL2 the constructor throws, and the demo page shows a message instead.

## Review mode

Add query parameters to freeze one frame, which is useful for screenshots:

- `?t=13.1` sets the time.
- `ui=0` hides the controls, and `bare=1` hides the page text.
- `pt=0.6` and `off=0.5` show that many seconds into power-on or power-off.
- `roll`, `slip` and `degauss` take a progress value from 0 to 1.

## License

MIT. See [LICENSE](LICENSE).
