# Rabbit Vinyl Cutter Web Driver

A browser-based, zero-install driver for the Rabbit vinyl cutter and other HPGL / G-code cutters and plotters. It talks to the machine over USB with the Web Serial API (Chrome or Edge on desktop).

## What it does

**Multi-colour vinyl**
- Every colour in an SVG becomes a **colour layer**. Layers can be renamed, re-ordered, skipped, recoloured, or merged (pick another layer's colour in the swatch, or use **Merge similar** for traced artwork with near-duplicate colours).
- **Colour by colour** cutting: the driver cuts one layer, then asks you to load the next colour's vinyl before it continues. **All in one go** sends everything as one job.
- **Registration marks** (same position on every layer) help you line the layers up, and a **weed border** goes around the whole design.
- Cut or export a single layer straight from its row.

**Export**
- `.plt` (HPGL), `.gcode` or `.svg`, either all layers in one file or one file per colour. Exports use the same settings as a real cut (mirror, rotation, order, marks).

**Trace & Fill** (from PlotterFill)
- **Trace image:** turn a PNG/JPG into cut outlines. "One colour" uses a brightness threshold. "Multi-colour" detects the colours automatically (or uses a set number) and makes one layer per colour. The background is left out automatically.
- **Contour fill:** fill images or selected shapes with concentric pen lines for pen plotters. It uses pen profiles (tip size and line spacing, built-in or saved), adds centre lines for parts thinner than the pen, and the fill preview shows the real ink width.
  - **Fill or Centre line per colour:** each colour can be filled (or outlined, when tracing for cutting) or drawn as a single centre line, one pen stroke down the middle of every line in that colour. Centre lines use a skeleton trace with small side branches trimmed, so thick strokes and lettering become clean single lines. Set it with the Fill/Centre switch next to each colour, or click **Pick centre-line colour** and then click that colour in the preview.
  - **Thin parts** (on by default) still adds a centre line wherever a shape is narrower than the pen.
  - **Centre density** brings the lines closer together towards the middle of each shape, so the fill gets darker in the middle.
  - **Organic** softens the inner rings into rounded, wandering shapes, like topographic or wood-grain lines, while the outer edge stays true. "New variation" redraws the wobble with a new random seed.
- Detail, smoothing, simplify, min length and despeckle controls, with a live preview.

**Import**
- SVG: fill and stroke colours from attributes, inline styles, `<style>` CSS classes (Illustrator, Inkscape, Figma), gradients, `<use>`/`<symbol>`, nested transforms, real units (mm, cm, in, pt, px), and compact path data. Hidden and unpainted shapes are skipped. Text that isn't converted to outlines is reported.
- G-code (including arcs, inches, Z pen moves) and HPGL/PLT (pen numbers become colours).

**Cutting**
- **Smart order**: cuts the insides of letters and shapes before their outlines (so the vinyl doesn't shift), and keeps blade travel short.
- Optional **overcut** to close shapes cleanly, **mirror** for heat-transfer vinyl, and HPGL speed/force (`VS`/`FS`).
- **Pause / Resume** continues from where it stopped. Data is only ever split between whole commands, and the blade is lifted while paused.
- **Time estimates** appear for the whole job (status bar and under the Cut button) and for each colour, plus a live "time left" countdown while cutting. After the last data is sent, it also tells you how long the cutter has left. Estimates start from a speed model (Machine → Time estimates), then tune themselves to your cutter by measuring its real pace on longer jobs.
- **Keeps the computer awake** while a job runs, including the pause between colours. A green badge shows while this is active. Keep the tab visible, because browsers release the lock when a tab is hidden or minimised.
- **Safe pacing** (on by default) estimates how long the cutter takes to carry out each move, with a safety margin for corners and blade lifts. It never lets more than a small buffer (512 bytes by default) of unfinished commands sit in the cutter, so it can't overflow even if the cutter has no working flow control. If you ever see stray lines, lower Speed or Buffer under Machine → Safe sending. The Console reports what the cutter signalled after each job.
- **XON/XOFF flow control** is always honoured. When the cutter says its buffer is full, sending stops until it says go. Data is also paced to the serial line speed, so a stop takes effect straight away. Without this, a cutter that uses XON/XOFF overflows on big jobs, loses bytes and can cut stray lines.
- Optional "wait for ok" streaming for GRBL-style G-code machines, and a safety throttle for cutters that overflow their buffers.

**Editor**
- Move, corner-drag to scale, set exact size and position, rotate, flip, centre, fit to material, duplicate, group, ungroup into shapes, split by colour, and undo/redo.
- The fill preview shows the finished vinyl, and the travel preview shows the cut order. An orange target marks the machine's 0,0.
- Settings are remembered between visits.

## Keyboard shortcuts

| Keys | Action |
|---|---|
| Drag / Shift+click | move / add to selection |
| Space+drag, middle or right drag | pan |
| Wheel, `F` | zoom, fit view |
| Arrows (Shift = 10 mm, Alt = 0.1 mm) | nudge |
| Ctrl+C / Ctrl+X / Ctrl+V | copy / cut / paste (each paste is offset 5 mm; also pastes SVGs and images from other apps, and copies an SVG out) |
| Ctrl+D / Ctrl+G / Ctrl+Shift+G | duplicate / group / ungroup |
| Ctrl+Z / Ctrl+Shift+Z | undo / redo |
| Delete | delete selection |

## Notes

- **SVG size:** unitless SVG sizes are read as millimetres (1 unit = 1 mm), the same as the old driver. If your files come out the wrong size, switch to 96 DPI (Inkscape, Figma, web) or 72 DPI (Illustrator) under **Machine → SVG import**. SVGs with real units like `mm` or `in` are always sized correctly.
- **Orientation:** with "Rotate output 90°" on (the default), a design at the same position gets exactly the same HPGL coordinates as it did in the previous version of this driver.
- Pressing **Stop** lifts the blade and sends the machine home, but the cutter will still finish whatever is already in its own buffer.

## Running locally

```bash
npm start        # serves the folder with `npx serve .`
```

Or double-click `start.bat` on Windows, then open the printed URL (usually http://localhost:3000). Web Serial needs `localhost` or HTTPS.

## Deploying (Vercel)

It's a static site: import the repo into Vercel with Framework Preset **Other**, and leave Build Command and Output Directory blank. Vercel serves it over HTTPS, which Web Serial requires.

## Files

- `index.html`, `style.css`, `main.js`: UI
- `core.js`: design model, colour layers, cut ordering, HPGL / G-code / SVG output, G-code and HPGL import
- `serial.js`: Web Serial connection and job streaming (pause/resume/stop)
- `svg-worker.js`: SVG parsing in a Web Worker
- `trace-ui.js`, `trace-worker.js`: Trace & Fill dialog, and the tracing/fill engine (distance field, contours, centre lines)
- `svg-to-gcode.js`, `hpgl-converter.js`: older converters, no longer used by the app
