/**
 * trace-worker.js — bitmap → paths (Web Worker)
 *
 * Ported and reworked from PlotterFill:
 *  - outline tracing (cut lines around each colour region)
 *  - concentric contour fill for pen plotters (distance-field iso-lines spaced by the pen width)
 *  - centre lines for areas thinner than the pen
 *  - smoothing, simplification and minimum-length cleanup
 *
 * Input  { id, masks:[{color, data:Uint8Array}], w, h, pxPerMM, originX, originY, mode:'outline'|'fill', opts }
 *        masks are w×h, 1 = ink. originX/Y = world mm of the bitmap's bottom-left corner.
 * Output { id, paths:[{color, closed, pts:Float32Array}] }  (millimetres, Y-up)
 */

const INF = 1e20;

// Exact Euclidean distance transform (Felzenszwalb & Huttenlocher), squared distances in/out.
function edt1d(f, n, d, v, z) {
    let k = 0;
    v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < n; q++) {
        let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
        while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
        k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
        while (z[k + 1] < q) k++;
        d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    }
}
function edt(grid, w, h) {
    // grid: Float64Array with 0 at sources, INF elsewhere → squared distance (in place)
    const n = Math.max(w, h);
    const f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
    for (let x = 0; x < w; x++) {
        for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
        edt1d(f, h, d, v, z);
        for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
    }
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) f[x] = grid[y * w + x];
        edt1d(f, w, d, v, z);
        for (let x = 0; x < w; x++) grid[y * w + x] = d[x];
    }
    return grid;
}

/** signed distance in px: positive inside ink, 0 on the edge (between pixel centres). */
function signedDistance(mask, w, h) {
    const N = w * h;
    const inside = new Float64Array(N), outside = new Float64Array(N);
    for (let i = 0; i < N; i++) {
        if (mask[i]) { inside[i] = INF; outside[i] = 0; }
        else { inside[i] = 0; outside[i] = INF; }
    }
    edt(inside, w, h); edt(outside, w, h);
    const sd = new Float32Array(N);
    let max = 0;
    for (let i = 0; i < N; i++) {
        sd[i] = mask[i] ? Math.sqrt(inside[i]) - 0.5 : 0.5 - Math.sqrt(outside[i]);
        if (sd[i] > max) max = sd[i];
    }
    return { sd, max };
}

/**
 * Marching squares on a padded field (border cells must be below `level`), so every
 * contour is a closed loop. Returns arrays of [x0,y0,x1,y1,…] in pixel coordinates.
 */
function isoContours(field, w, h, level) {
    const segA = [], segB = [];
    const H = (x, y) => y * w + x;               // horizontal edge (x,y)-(x+1,y)
    const V = (x, y) => w * h + y * w + x;        // vertical edge   (x,y)-(x,y+1)
    for (let y = 0; y < h - 1; y++) {
        const r0 = y * w, r1 = r0 + w;
        for (let x = 0; x < w - 1; x++) {
            const tl = field[r0 + x], tr = field[r0 + x + 1], br = field[r1 + x + 1], bl = field[r1 + x];
            const c = (tl >= level ? 1 : 0) | (tr >= level ? 2 : 0) | (br >= level ? 4 : 0) | (bl >= level ? 8 : 0);
            if (c === 0 || c === 15) continue;
            const T = H(x, y), R = V(x + 1, y), B = H(x, y + 1), L = V(x, y);
            switch (c) {
                case 1: case 14: segA.push(L); segB.push(T); break;
                case 2: case 13: segA.push(T); segB.push(R); break;
                case 3: case 12: segA.push(L); segB.push(R); break;
                case 4: case 11: segA.push(R); segB.push(B); break;
                case 6: case 9: segA.push(T); segB.push(B); break;
                case 7: case 8: segA.push(L); segB.push(B); break;
                case 5: case 10: {
                    const centre = (tl + tr + br + bl) / 4 >= level;
                    if ((c === 5) === centre) { segA.push(L, T); segB.push(B, R); }
                    else { segA.push(L, R); segB.push(T, B); }
                    break;
                }
            }
        }
    }
    const n = segA.length;
    if (!n) return [];
    const adj = new Map();
    const link = (e, s) => { const a = adj.get(e); if (a === undefined) adj.set(e, [s]); else a.push(s); };
    for (let s = 0; s < n; s++) { link(segA[s], s); link(segB[s], s); }

    const point = (e) => {
        let x0, y0, x1, y1;
        if (e < w * h) { y0 = y1 = Math.floor(e / w); x0 = e - y0 * w; x1 = x0 + 1; }
        else { const k = e - w * h; y0 = Math.floor(k / w); x0 = x1 = k - y0 * w; y1 = y0 + 1; }
        const v0 = field[y0 * w + x0], v1 = field[y1 * w + x1];
        const t = Math.abs(v1 - v0) < 1e-9 ? 0.5 : (level - v0) / (v1 - v0);
        return [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t];
    };

    const used = new Uint8Array(n);
    const out = [];
    for (let s0 = 0; s0 < n; s0++) {
        if (used[s0]) continue;
        used[s0] = 1;
        const start = segA[s0];
        const pts = [...point(start)];
        let edge = segB[s0];
        let guard = 0;
        while (guard++ < n + 2) {
            pts.push(...point(edge));
            if (edge === start) break;
            const cand = adj.get(edge);
            let next = -1;
            for (const s of cand) if (!used[s]) { next = s; break; }
            if (next < 0) break;
            used[next] = 1;
            edge = segA[next] === edge ? segB[next] : segA[next];
        }
        if (pts.length >= 6) out.push(pts);
    }
    return out;
}

/** centre lines of regions thinner than maxLevel (ridge of the distance field) */
function medialAxis(sd, w, h, minLevel, maxLevel) {
    const ridge = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
            const i = y * w + x, v = sd[i];
            if (v <= minLevel || v >= maxLevel) continue;
            let isMax = true;
            for (let dy = -1; dy <= 1 && isMax; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    if ((dx || dy) && sd[i + dy * w + dx] > v + 1e-3) { isMax = false; break; }
                }
            if (isMax) ridge[i] = 1;
        }
    }
    const used = new Uint8Array(w * h);
    const count = (i) => { let c = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && ridge[i + dy * w + dx]) c++; return c; };
    const chains = [];
    const walk = (i0) => {
        if (used[i0]) return;
        const pts = [];
        let i = i0;
        while (true) {
            used[i] = 1;
            pts.push(i % w, Math.floor(i / w));
            let best = -1, bv = -Infinity;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
                if (!(dx || dy)) continue;
                const j = i + dy * w + dx;
                if (ridge[j] && !used[j] && sd[j] > bv) { bv = sd[j]; best = j; }
            }
            if (best < 0) break;
            i = best;
        }
        if (pts.length >= 6) chains.push(pts);
    };
    for (let i = w; i < w * (h - 1); i++) if (ridge[i] && count(i) <= 1) walk(i);
    for (let i = w; i < w * (h - 1); i++) if (ridge[i] && !used[i]) walk(i);
    return chains;
}

/** morphological opening (erode then dilate, 4-neighbour): removes 1-px slivers and specks */
function opening(m, w, h) {
    const e = new Uint8Array(w * h), o = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        e[i] = m[i] & m[i - 1] & m[i + 1] & m[i - w] & m[i + w];
    }
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        o[i] = (e[i] | e[i - 1] | e[i + 1] | e[i - w] | e[i + w]) & m[i];
    }
    return o;
}


/**
 * Scribble fill: one continuous, loopy pen line whose density follows image darkness.
 * Not clipped to shapes — the line wanders (spills) across light areas between dark ones.
 * Works on a grid of pen-sized cells holding how much "ink" each cell still wants.
 */
function mulberry32(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

function boxBlur(a, w, h, r) {
    if (r < 1) return a;
    const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
        let s = 0, n = 0;
        for (let x = -r; x <= r; x++) if (x >= 0 && x < w) { s += a[y * w + x]; n++; }
        for (let x = 0; x < w; x++) {
            tmp[y * w + x] = s / n;
            const xo = x - r, xi = x + r + 1;
            if (xo >= 0) { s -= a[y * w + xo]; n--; }
            if (xi < w) { s += a[y * w + xi]; n++; }
        }
    }
    for (let x = 0; x < w; x++) {
        let s = 0, n = 0;
        for (let y = -r; y <= r; y++) if (y >= 0 && y < h) { s += tmp[y * w + x]; n++; }
        for (let y = 0; y < h; y++) {
            out[y * w + x] = s / n;
            const yo = y - r, yi = y + r + 1;
            if (yo >= 0) { s -= tmp[yo * w + x]; n--; }
            if (yi < h) { s += tmp[yi * w + x]; n++; }
        }
    }
    return out;
}

function scribble(tone, w, h, pxPerMM, opts, seedOffset) {
    const rnd = mulberry32(((opts.seed | 0) || 1) * 7919 + seedOffset * 104729);
    // cell = line spacing in the darkest areas; the darkest cells want ~one pass each
    const density = Math.max(0.05, +opts.density || 1);
    const sketchStyle = opts.scribbleStyle === 'sketch';
    const lineMM = Math.max(0.12, (+opts.penMM || 0.5) / density); // line spacing in the darkest areas
    // sketch measures tone over cells K lines wide, so light areas get only the odd stroke
    const K = sketchStyle ? 3 : 1;
    const cellMM = lineMM * K;
    const cs = cellMM * pxPerMM;                        // px per cell
    const gw = Math.max(2, Math.ceil(w / cs)), gh = Math.max(2, Math.ceil(h / cs));
    // average darkness per cell
    let need = new Float32Array(gw * gh);
    const cnt = new Float32Array(gw * gh);
    for (let y = 0; y < h; y++) {
        const cy = Math.min(gh - 1, Math.floor(y / cs));
        for (let x = 0; x < w; x++) {
            const i = cy * gw + Math.min(gw - 1, Math.floor(x / cs));
            need[i] += tone[y * w + x] / 255; cnt[i]++;
        }
    }
    for (let i = 0; i < need.length; i++) need[i] = cnt[i] ? need[i] / cnt[i] : 0;
    const base = need.slice();
    const style = opts.scribbleStyle === 'sketch' ? 'sketch' : 'loops';

    // flow field: stroke direction follows the image's contours (structure tensor of the tone)
    const flow = Math.max(0, Math.min(1, +opts.flow || 0));
    let tanX = null, tanY = null, coh = null;
    if (flow > 0) {
        const t = boxBlur(base, gw, gh, 1);
        let jxx = new Float32Array(gw * gh), jxy = new Float32Array(gw * gh), jyy = new Float32Array(gw * gh);
        for (let y = 1; y < gh - 1; y++) for (let x = 1; x < gw - 1; x++) {
            const i = y * gw + x, gx = (t[i + 1] - t[i - 1]) / 2, gy = (t[i + gw] - t[i - gw]) / 2;
            jxx[i] = gx * gx; jxy[i] = gx * gy; jyy[i] = gy * gy;
        }
        const r = Math.max(1, Math.round(1.5 / cellMM));
        jxx = boxBlur(jxx, gw, gh, r); jxy = boxBlur(jxy, gw, gh, r); jyy = boxBlur(jyy, gw, gh, r);
        tanX = new Float32Array(gw * gh); tanY = new Float32Array(gw * gh); coh = new Float32Array(gw * gh);
        for (let i = 0; i < gw * gh; i++) {
            const a = jxx[i], b = jxy[i], c = jyy[i];
            const theta = 0.5 * Math.atan2(2 * b, a - c) + Math.PI / 2; // along the contour
            tanX[i] = Math.cos(theta); tanY[i] = Math.sin(theta);
            const tr = a + c, det = Math.sqrt((a - c) * (a - c) + 4 * b * b);
            coh[i] = tr > 1e-6 ? det / tr : 0;
        }
    }

    // spill: soften the darkness map so ink bleeds past edges
    const spillCells = Math.round((+opts.spillMM || 0) / cellMM);
    if (spillCells > 0) { need = boxBlur(need, gw, gh, spillCells); need = boxBlur(need, gw, gh, Math.max(1, spillCells >> 1)); }
    // halo: a faint, wide cloud of ink around the subject (loose loops outside the shape)
    const halo = Math.max(0, Math.min(1, +opts.halo || 0));
    if (halo > 0) {
        const R = Math.max(3, Math.round(Math.min(gw, gh) * 0.11));
        const big = boxBlur(boxBlur(base, gw, gh, R), gw, gh, R);
        let mx = 0; for (let i = 0; i < big.length; i++) if (big[i] > mx) mx = big[i];
        if (mx > 0) for (let i = 0; i < need.length; i++) need[i] = Math.min(1, need[i] + halo * 0.6 * Math.sqrt(big[i] / mx) * (1 - need[i]));
    }

    // Dither the tone into "visit me" cells (Floyd–Steinberg). Light areas end up with a few
    // scattered targets, dark areas with solid runs. Line length between scattered targets grows
    // with the square root of their density, so tone² gives a roughly linear ink response.
    let total = 0;
    if (style === 'sketch') {
        // long strokes: keep the tone continuous; strokes turn back where the ink runs out
        for (let i = 0; i < need.length; i++) { need[i] = need[i] < 0.04 ? 0 : Math.pow(need[i], 1.3) * K; total += need[i]; }
    } else for (let i = 0; i < need.length; i++) need[i] = need[i] < 0.03 ? 0 : need[i] * need[i];
    if (style !== 'sketch') for (let y = 0; y < gh; y++) {
        for (let x = 0; x < gw; x++) {
            const i = y * gw + x, old = need[i], nv = old >= 0.5 ? 1 : 0, err = old - nv;
            need[i] = nv; total += nv;
            if (x + 1 < gw) need[i + 1] += err * 7 / 16;
            if (y + 1 < gh) {
                if (x > 0) need[i + gw - 1] += err * 3 / 16;
                need[i + gw] += err * 5 / 16;
                if (x + 1 < gw) need[i + gw + 1] += err * 1 / 16;
            }
        }
    }
    if (total < 1) return [];
    const t0 = Date.now(); let picks = 0;

    // coarse blocks for long-range targeting
    const B = 8, bw = Math.ceil(gw / B), bh = Math.ceil(gh / B);
    const block = new Float32Array(bw * bh);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) block[Math.floor(y / B) * bw + Math.floor(x / B)] += need[y * gw + x];

    const at = (x, y) => (x < 0 || y < 0 || x >= gw || y >= gh) ? -0.3 : need[(y | 0) * gw + (x | 0)];
    let best = 0, bi = 0;
    for (let i = 0; i < need.length; i++) if (need[i] > best) { best = need[i]; bi = i; }
    let x = bi % gw + 0.5, y = Math.floor(bi / gw) + 0.5;
    let hd = rnd() * Math.PI * 2, spin = rnd() < 0.5 ? 1 : -1, target = null;
    const curl = Math.max(0, Math.min(1, +opts.curl || 0));
    const sketch = style === 'sketch';
    const step = 0.45 / K, look = sketch ? 1.1 : 2.2;
    const turnIn = sketch ? 0.13 : 0.32, turnOut = sketch ? 0.55 : 0.32;
    const blendAng = (a, b, t) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;
    const pts = [x, y];
    let remaining = total;
    const maxSteps = Math.min(2_000_000, Math.ceil(total / step * 10) + 50000);

    // blocks that still want ink (compacted as they run out) — keeps target picking cheap
    let active = [];
    for (let i = 0; i < block.length; i++) if (block[i] >= 0.3) active.push(i);
    const pickTarget = () => {
        picks++;
        const bx = x / B, by = y / B;
        let bb = -1, bs = 0, write = 0;
        const jitter = 0.85 + rnd() * 0.3;
        for (let r = 0; r < active.length; r++) {
            const i = active[r];
            if (block[i] < 0.3) continue;
            active[write++] = i;
            const dx = (i % bw) + 0.5 - bx, dy = ((i / bw) | 0) + 0.5 - by;
            const s = block[i] / (1 + dx * dx + dy * dy) * ((i & 7) === (picks & 7) ? jitter : 1);
            if (s > bs) { bs = s; bb = i; }
        }
        active.length = write;
        if (bb < 0) return null;
        const ox = (bb % bw) * B, oy = Math.floor(bb / bw) * B;
        let tb = -1, tx = 0, ty = 0;
        for (let yy = oy; yy < Math.min(gh, oy + B); yy++) for (let xx = ox; xx < Math.min(gw, ox + B); xx++) {
            const v = need[yy * gw + xx];
            if (v > tb) { tb = v; tx = xx + 0.5; ty = yy + 0.5; }
        }
        return [tx, ty];
    };

    const advance = () => {
        let nx = x + Math.cos(hd) * step, ny = y + Math.sin(hd) * step;
        if (nx < 0.2 || nx > gw - 0.2) { hd = Math.PI - hd; nx = x; }
        if (ny < 0.2 || ny > gh - 0.2) { hd = -hd; ny = y; }
        x = nx; y = ny;
        const ci = (y | 0) * gw + (x | 0);
        if (ci >= 0 && ci < need.length) {
            const credit = Math.max(0, Math.min(step, need[ci]));
            if (need[ci] > -2) need[ci] -= step;
            block[Math.floor((y | 0) / B) * bw + Math.floor((x | 0) / B)] -= credit;
            remaining -= credit;
        }
        pts.push(x, y);
    };
    const flowDir = (base) => {
        if (!tanX) return base;
        const ci0 = (y | 0) * gw + (x | 0);
        if (ci0 < 0 || ci0 >= tanX.length) return base;
        let tx = tanX[ci0], ty = tanY[ci0];
        if (tx * Math.cos(hd) + ty * Math.sin(hd) < 0) { tx = -tx; ty = -ty; }
        if (at(x + tx * look, y + ty * look) <= 0.03) return base;
        return blendAng(base, Math.atan2(ty, tx), flow * Math.min(1, coh[ci0] * 1.5));
    };
    let turning = 0, turnRate = 0.95, strokeLen = 0, strokeMax = 4, inDark = false;

    for (let s = 0; s < maxSteps && remaining > total * 0.02; s++) {
        if (sketch && turning > 0) {
            // pointed turn at the end of a stroke
            const dt = Math.min(turning, turnRate);
            hd += spin * dt; turning -= dt;
            advance();
            continue;
        }
        // look around for the darkest nearby direction
        let bv = -Infinity, ba = hd;
        for (let k = -3; k <= 3; k++) {
            const a = hd + k * 0.42;
            const v = at(x + Math.cos(a) * look, y + Math.sin(a) * look) * 0.7 + at(x + Math.cos(a) * look * 2, y + Math.sin(a) * look * 2) * 0.3
                + (rnd() - 0.5) * 0.06 - Math.abs(k) * 0.01;
            if (v > bv) { bv = v; ba = a; }
        }
        if (sketch) {
            // long strokes along the form; flick back when the ink runs out ahead (or the stroke
            // gets long), zig-zag or loop depending on `curl`; travel across empty areas otherwise
            // judge "still in the dark area?" over a neighbourhood, so strokes run on across
            // already-inked cells (crossing earlier lines) and only turn back past the edge
            const c = Math.cos(hd), sn = Math.sin(hd);
            let ahead = 0;
            for (const [f, p] of [[1, 0], [1, 1.3], [1, -1.3], [2.2, 0], [2.2, 1.8], [2.2, -1.8]]) {
                ahead += Math.max(0, at(x + c * look * f - sn * p, y + sn * look * f + c * p));
            }
            ahead /= 6;
            strokeLen += step;
            if (ahead > 0.15) inDark = true;
            if (bv > 0.03 && ((ahead < 0.05 && inDark && strokeLen > 0.6) || strokeLen > strokeMax)) {
                inDark = false;
                turning = Math.PI * (0.78 + rnd() * 0.32);
                const dk = Math.min(1, ahead / 0.45);
                turnRate = 0.07 + 0.88 * Math.pow(dk, 0.7); // big lazy loops in light areas, pointed flicks in dark
                if (rnd() > curl) spin = -spin;
                strokeLen = 0; strokeMax = (3 + rnd() * rnd() * 25) * (1 + 2.5 * (1 - dk));
                const dt = Math.min(turning, turnRate); hd += spin * dt; turning -= dt;
                advance();
                continue;
            }
            if (!inDark && ahead < 0.05 && bv > 0.03) {
                // isolated speck: count it as done once the pen is here, instead of circling it
                const px0 = x | 0, py0 = y | 0;
                for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
                    const xx = px0 + dx, yy = py0 + dy;
                    if (xx < 0 || yy < 0 || xx >= gw || yy >= gh) continue;
                    const i = yy * gw + xx;
                    if (need[i] > 0) { remaining -= need[i]; block[Math.floor(yy / B) * bw + Math.floor(xx / B)] -= need[i]; need[i] = 0; }
                }
            }
            let desired;
            if (bv > 0.03) { desired = flowDir(ahead > 0.12 ? hd : ba); target = null; }
            else {
                if (!target || at(target[0], target[1]) < 0.03 || rnd() < 0.002) target = pickTarget();
                if (!target) break;
                desired = Math.atan2(target[1] - y, target[0] - x);
            }
            const diff = Math.atan2(Math.sin(desired - hd), Math.cos(desired - hd));
            const lim = bv > 0.03 ? 0.07 : 0.16;
            hd += Math.max(-lim, Math.min(lim, diff)) + (rnd() - 0.5) * 0.04;
            advance();
            continue;
        }
        let desired;
        if (bv > 0.03) {
            desired = ba; target = null;
            if (tanX) {
                const ci0 = (y | 0) * gw + (x | 0);
                if (ci0 >= 0 && ci0 < tanX.length) {
                    let tx = tanX[ci0], ty = tanY[ci0];
                    if (tx * Math.cos(hd) + ty * Math.sin(hd) < 0) { tx = -tx; ty = -ty; }
                    if (at(x + tx * look, y + ty * look) > 0.03) desired = blendAng(ba, Math.atan2(ty, tx), flow * Math.min(1, coh[ci0] * 1.5));
                }
            }
        }
        else {
            if (!target || at(target[0], target[1]) < 0.03 || rnd() < 0.002) target = pickTarget();
            if (!target) break;
            const td = Math.atan2(target[1] - y, target[0] - x);
            // head for the target, but prefer routes through areas that aren't already inked
            let sv = -Infinity; desired = td;
            for (let k = -2; k <= 2; k++) {
                const a = td + k * 0.4;
                const v = Math.cos(a - td) * 0.6 + Math.min(0, at(x + Math.cos(a) * look, y + Math.sin(a) * look)) * 1.2 + (rnd() - 0.5) * 0.1;
                if (v > sv) { sv = v; desired = a; }
            }
        }
        let diff = desired - hd;
        diff = Math.atan2(Math.sin(diff), Math.cos(diff));
        if (rnd() < 0.015) spin = -spin;
        // sketch: gentle turns while there's ink to lay down, hairpins once it runs out → long
        // strokes that overshoot edges and double back; loops: tight constant curling
        const ahead = at(x + Math.cos(hd) * look, y + Math.sin(hd) * look);
        const maxTurn = ahead > 0.03 ? turnIn : turnOut;
        const loop = (sketch ? curl * 0.25 : curl * 0.55) * spin * (bv > 0.03 ? 1 : 0.25);
        hd += Math.max(-maxTurn, Math.min(maxTurn, diff * (1 - curl * (sketch ? 0.2 : 0.55)))) + loop + (rnd() - 0.5) * (sketch ? 0.05 : 0.12);
        advance();
    }
    if (typeof process !== 'undefined' && process.env.SCRDBG) console.log('scribble', { gw, gh, total: Math.round(total), remaining: Math.round(remaining), steps: pts.length / 2, picks, ms: Date.now() - t0 });
    // cell coords → padded pixel coords (toMM expects +1 padding)
    for (let k = 0; k < pts.length; k++) pts[k] = pts[k] * cs + 1;
    return pts;
}

// ── polyline cleanup (flat arrays) ──
function isClosed(a) { return Math.hypot(a[0] - a[a.length - 2], a[1] - a[a.length - 1]) < 1e-6; }

function smooth(a, iters) {
    if (iters <= 0 || a.length < 6) return a;
    const closed = isClosed(a);
    let p = closed ? a.slice(0, -2) : a.slice();
    const n = p.length / 2;
    for (let it = 0; it < iters; it++) {
        const q = new Float64Array(p.length);
        for (let i = 0; i < n; i++) {
            if (!closed && (i === 0 || i === n - 1)) { q[i * 2] = p[i * 2]; q[i * 2 + 1] = p[i * 2 + 1]; continue; }
            const a0 = ((i - 1 + n) % n) * 2, a2 = ((i + 1) % n) * 2;
            q[i * 2] = p[i * 2] * 0.5 + (p[a0] + p[a2]) * 0.25;
            q[i * 2 + 1] = p[i * 2 + 1] * 0.5 + (p[a0 + 1] + p[a2 + 1]) * 0.25;
        }
        p = q;
    }
    const r = Array.from(p);
    if (closed) r.push(r[0], r[1]);
    return r;
}

function simplify(a, eps) {
    const n = a.length / 2;
    if (eps <= 0 || n <= 2) return a;
    const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
    const stack = [[0, n - 1]];
    while (stack.length) {
        const [s, e] = stack.pop();
        const ax = a[s * 2], ay = a[s * 2 + 1], bx = a[e * 2], by = a[e * 2 + 1];
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
        let md = -1, mi = -1;
        for (let i = s + 1; i < e; i++) {
            const px = a[i * 2], py = a[i * 2 + 1];
            let d;
            if (l2 === 0) d = Math.hypot(px - ax, py - ay);
            else {
                const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
                d = Math.hypot(px - ax - t * dx, py - ay - t * dy);
            }
            if (d > md) { md = d; mi = i; }
        }
        if (md > eps) { keep[mi] = 1; stack.push([s, mi], [mi, e]); }
    }
    const r = [];
    for (let i = 0; i < n; i++) if (keep[i]) r.push(a[i * 2], a[i * 2 + 1]);
    return r;
}

function length(a) { let L = 0; for (let k = 2; k < a.length; k += 2) L += Math.hypot(a[k] - a[k - 2], a[k + 1] - a[k - 1]); return L; }

self.onmessage = (e) => {
    const { id, masks, w, h, pxPerMM, originX = 0, originY = 0, mode, opts } = e.data;
    try {
        const paths = [];
        const W = w + 2, Ht = h + 2; // 1px empty border so every contour closes
        const toMM = (a) => {
            const r = new Float32Array(a.length);
            for (let k = 0; k < a.length; k += 2) {
                r[k] = originX + (a[k] - 1) / pxPerMM;
                r[k + 1] = originY + (h - (a[k + 1] - 1)) / pxPerMM;
            }
            return r;
        };
        const smoothIt = Math.max(0, opts.smoothing | 0);
        const eps = Math.max(0, +opts.simplifyMM || 0) * pxPerMM;
        const minLen = Math.max(0, +opts.minLengthMM || 0) * pxPerMM;
        const finish = (color, raw, forceOpen) => {
            let a = smooth(raw, smoothIt);
            a = simplify(a, eps);
            if (a.length < 4 || length(a) < minLen) return;
            paths.push({ color, closed: !forceOpen && isClosed(a), pts: toMM(a) });
        };

        if (mode === 'fill' && opts.fillStyle === 'scribble') {
            masks.forEach((m, mi) => {
                const raw = scribble(m.data, w, h, pxPerMM, opts, mi);
                if (raw.length >= 4) {
                    const sm = smooth(raw, Math.max(1, smoothIt));
                    const e2 = Math.max(eps, 0.02 * pxPerMM);
                    let a = [];
                    for (let k = 0; k < sm.length; k += 4000) {
                        const part = simplify(sm.slice(k, Math.min(sm.length, k + 4002)), e2);
                        for (let j = k === 0 ? 0 : 2; j < part.length; j++) a.push(part[j]);
                    }
                    paths.push({ color: m.color, closed: false, pts: toMM(a) });
                }
                self.postMessage({ id, type: 'progress', value: (mi + 1) / masks.length });
            });
            self.postMessage({ id, type: 'done', paths }, paths.map(p => p.pts.buffer));
            return;
        }
        masks.forEach((m, mi) => {
            let pm = new Uint8Array(W * Ht);
            for (let y = 0; y < h; y++) pm.set(m.data.subarray(y * w, y * w + w), (y + 1) * W + 1);
            if (opts.despeckle) pm = opening(pm, W, Ht);
            const { sd, max } = signedDistance(pm, W, Ht);
            const levels = [];
            if (mode === 'outline') levels.push(0);
            else {
                const penR = Math.max(0, +opts.penMM || 0) / 2 * pxPerMM;
                const step = Math.max(0.25, (+opts.spacingMM || 0.5) * pxPerMM);
                const first = Math.max(0, penR);
                for (let L = first; L <= max && levels.length < 4000; L += step) levels.push(L);
                if (opts.thinAreas && first > 0.75) {
                    for (const c of medialAxis(sd, W, Ht, 0, first)) finish(m.color, c, true);
                }
            }
            levels.forEach((L, li) => {
                for (const c of isoContours(sd, W, Ht, L)) finish(m.color, c, false);
                if (li % 10 === 9) self.postMessage({ id, type: 'progress', value: (mi + li / levels.length) / masks.length });
            });
            self.postMessage({ id, type: 'progress', value: (mi + 1) / masks.length });
        });
        self.postMessage({ id, type: 'done', paths }, paths.map(p => p.pts.buffer));
    } catch (err) {
        self.postMessage({ id, type: 'error', error: String(err && err.message || err) });
    }
};
