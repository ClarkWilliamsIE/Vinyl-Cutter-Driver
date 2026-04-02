# Rabbit Vinyl Cutter Web Driver

A completely browser-based, zero-installation driver for the Rabbit Vinyl Cutter and other HPGL/G-Code plotters.

## Features
- **Web Serial API:** Connect directly to your USB vinyl cutter from your web browser. No background services, no drivers needed.
- **HPGL & G-Code Support:** Converts SVG directly to HPGL or G-Code and streams it to the machine.
- **Safety First:** Includes features like Safety Throttle (to prevent buffer overflows) and automatic Pen-Up on Pause/Stop to save material.
- **Box Selection & Transforming:** Move, scale, rotate, group, and align graphics natively in the browser before sending the job.

## Local Development
To run this locally without any Python dependencies:

1. Ensure you have [Node.js](https://nodejs.org) installed.
2. Run `npm install` (if there are dependencies needed for local conversion tools, though the main app has zero dependencies).
3. Start the local server by running:
   ```bash
   npm start
   ```
   *Alternatively, just double click `start.bat` on Windows.*
4. Open your browser to the local URL (usually `http://localhost:3000`).

## Vercel Deployment

Because this entire app lives in the browser (static HTML/CSS/JS) and leverages the **Web Serial API**, you can host it anywhere on the internet, and users can connect to their *local* USB devices.

**To deploy to Vercel:**

1. Push this repository to GitHub/GitLab.
2. Go to your [Vercel Dashboard](https://vercel.com/dashboard) and click **Add New Project**.
3. Import your repository.
4. **Framework Preset:** Leave as `Other`
5. **Build Command:** Leave blank
6. **Output Directory:** Leave blank (it will serve the folder containing `index.html`)
7. Click **Deploy**.

Because we've included a `vercel.json` file, Vercel will automatically serve the application over HTTPS, which is **required** by Chrome for the Web Serial API to function.

## Addressing Buffer Overflow
During long, dense jobs, standard vinyl cutters can suffer from buffer overflows if data is sent faster than they can physically move.
To prevent damaged material:
- **Enable the Safety Throttle** in the advanced settings. This introduces a slight delay between chunk transmission, letting the machine's buffer breathe.
- **Immediate Pen-Up Safety:** Pressing `Pause` or `Stop` immediately forces the cutter to pull the blade/pen up before moving, instead of dragging the tip across your material during emergency stops.
