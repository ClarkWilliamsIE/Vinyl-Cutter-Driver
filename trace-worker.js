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

function boxBlurF(a, w, h, r) {
    if (r < 1) return a;
    const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
        let s = 0, n = 0;
        for (let x = 0; x <= r && x < w; x++) { s += a[y * w + x]; n++; }
        for (let x = 0; x < w; x++) {
            tmp[y * w + x] = s / n;
            const xo = x - r, xi = x + r + 1;
            if (xo >= 0) { s -= a[y * w + xo]; n--; }
            if (xi < w) { s += a[y * w + xi]; n++; }
        }
    }
    for (let x = 0; x < w; x++) {
        let s = 0, n = 0;
        for (let y = 0; y <= r && y < h; y++) { s += tmp[y * w + x]; n++; }
        for (let y = 0; y < h; y++) {
            out[y * w + x] = s / n;
            const yo = y - r, yi = y + r + 1;
            if (yo >= 0) { s -= tmp[yo * w + x]; n--; }
            if (yi < h) { s += tmp[yi * w + x]; n++; }
        }
    }
    return out;
}

/** smooth 2-D value noise in [-1,1] (deterministic for a seed) */
function makeNoise(seed) {
    const hash = (x, y) => {
        let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
        h = Math.imul(h ^ (h >>> 13), 1274126177);
        return ((h ^ (h >>> 16)) >>> 0) / 4294967295 * 2 - 1;
    };
    const one = (x, y) => {
        const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
        const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
        const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
        return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    };
    return (x, y) => (one(x, y) * 0.85 + one(x * 2.13 + 17.3, y * 2.13 - 9.1) * 0.15);
}

/**
 * Field whose integer iso-lines are the contour-fill lines.
 *  - centre > 1: spacing shrinks smoothly from the edge to `spacing / centre` at each shape's
 *    deepest point (per connected shape), so the middle gets denser.
 *  - organic > 0: inner lines wander like wood grain; the outermost line stays true to the shape.
 * Line k sits where field = k (k = 0 is the first line, at the pen radius).
 */
function contourField(sd, mask, w, h, step, first, centre, organic, pxPerMM, seed) {
    const N = w * h;
    // per-shape depth (max distance) via flood fill
    const comp = new Int32Array(N).fill(-1), compMax = [];
    const stack = [];
    for (let s = 0; s < N; s++) {
        if (!mask[s] || comp[s] >= 0) continue;
        const id = compMax.length; let mx = 0;
        comp[s] = id; stack.push(s);
        while (stack.length) {
            const i = stack.pop();
            if (sd[i] > mx) mx = sd[i];
            const x = i % w;
            if (x > 0 && mask[i - 1] && comp[i - 1] < 0) { comp[i - 1] = id; stack.push(i - 1); }
            if (x < w - 1 && mask[i + 1] && comp[i + 1] < 0) { comp[i + 1] = id; stack.push(i + 1); }
            if (i >= w && mask[i - w] && comp[i - w] < 0) { comp[i - w] = id; stack.push(i - w); }
            if (i < N - w && mask[i + w] && comp[i + w] < 0) { comp[i + w] = id; stack.push(i + w); }
        }
        compMax.push(mx);
    }
    const c = 1 - 1 / Math.max(1, centre);
    // G(s): number of lines between the edge and depth s
    const G = (s, M) => {
        if (c <= 1e-6 || M <= 0) return s / step;
        const u = Math.min(s / M, 0.9995);
        return -(M / (step * c)) * Math.log(1 - c * u);
    };
    const F = new Float32Array(N);
    for (let i = 0; i < N; i++) {
        const s = sd[i];
        if (s <= first || comp[i] < 0) F[i] = (s - first) / step;
        else { const M = compMax[comp[i]]; F[i] = G(s, M) - G(first, M); }
    }
    let max = -Infinity;
    if (organic > 0) {
        // deeper inside, lines follow a softened (blurred) version of the field — sharp corners
        // melt into rounded blobs — plus slow wobbles. The outermost lines stay true to the shape.
        const R = Math.max(1, Math.round(organic * 6 * pxPerMM));
        const soft = boxBlurF(boxBlurF(F, w, h, R), w, h, R);
        // keep each shape's ring count: rescale the softened field to the original peak
        const fMax = new Float32Array(compMax.length), sMax = new Float32Array(compMax.length);
        for (let i = 0; i < N; i++) {
            const k = comp[i];
            if (k < 0) continue;
            if (F[i] > fMax[k]) fMax[k] = F[i];
            if (soft[i] > sMax[k]) sMax[k] = soft[i];
        }
        for (let i = 0; i < N; i++) { const k = comp[i]; if (k >= 0 && sMax[k] > 1e-6) soft[i] *= fMax[k] / sMax[k]; }
        const noise = makeNoise(seed | 0);
        const nScale = 1 / (16 * pxPerMM);     // wobble features ~16 mm
        const amp = organic * 2.5;             // in lines
        for (let i = 0; i < N; i++) {
            if (comp[i] < 0 || sd[i] <= first) { if (F[i] > max) max = F[i]; continue; }
            const M = compMax[comp[i]];
            const u = Math.min(1, (sd[i] - first) / Math.max(1e-6, M - first));
            const t = Math.min(1, u * 1.6) * organic;          // blend toward the soft field
            let f = F[i] * (1 - t) + Math.max(soft[i], 0) * t;
            const x = i % w, y = (i / w) | 0;
            f += amp * Math.pow(u, 1.3) * noise(x * nScale, y * nScale);
            F[i] = f;
            if (f > max) max = f;
        }
    } else for (let i = 0; i < N; i++) if (F[i] > max) max = F[i];
    return { F, max };
}

// ── centre lines (skeleton) ──────────────────────────────────────────────────
/** Zhang–Suen thinning: shrinks each region to a 1-pixel-wide skeleton along its middle. */
function thin(mask, w, h) {
    const m = mask.slice();
    let pts = [];
    for (let i = w; i < w * (h - 1); i++) if (m[i]) pts.push(i);
    const del = [];
    let changed = true;
    while (changed) {
        changed = false;
        for (let pass = 0; pass < 2; pass++) {
            del.length = 0;
            for (const i of pts) {
                if (!m[i]) continue;
                const p2 = m[i - w], p3 = m[i - w + 1], p4 = m[i + 1], p5 = m[i + w + 1],
                    p6 = m[i + w], p7 = m[i + w - 1], p8 = m[i - 1], p9 = m[i - w - 1];
                const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
                if (B < 2 || B > 6) continue;
                const A = (!p2 && p3) + (!p3 && p4) + (!p4 && p5) + (!p5 && p6) + (!p6 && p7) + (!p7 && p8) + (!p8 && p9) + (!p9 && p2);
                if (A !== 1) continue;
                if (pass === 0 ? (p2 && p4 && p6) || (p4 && p6 && p8) : (p2 && p4 && p8) || (p2 && p6 && p8)) continue;
                del.push(i);
            }
            for (const i of del) m[i] = 0;
            if (del.length) changed = true;
        }
        pts = pts.filter(i => m[i]);
    }
    // remove redundant "elbow" pixels so diagonal steps don't look like junctions
    for (const i of pts) {
        if (!m[i]) continue;
        const n = m[i - w], e = m[i + 1], s = m[i + w], wv = m[i - 1];
        if ((n && e && !s && !wv && !m[i + w - 1]) || (e && s && !n && !wv && !m[i - w - 1]) ||
            (s && wv && !n && !e && !m[i - w + 1]) || (wv && n && !s && !e && !m[i + w + 1])) m[i] = 0;
    }
    return m;
}

/** Trace a skeleton into polylines (split at junctions), dropping short side-spurs. */
function traceSkeleton(sk, sd, w, h) {
    const N8 = [-w - 1, -w, -w + 1, 1, w + 1, w, w - 1, -1];
    const nb = (i) => { const r = []; for (const d of N8) if (sk[i + d]) r.push(i + d); return r; };
    const deg = (i) => { let c = 0; for (const d of N8) if (sk[i + d]) c++; return c; };
    const seen = new Set();
    const ek = (a, b) => a < b ? a * 16777216 + b : b * 16777216 + a;
    const chains = [];
    const walk = (a, b) => {
        const path = [a, b]; seen.add(ek(a, b));
        let prev = a, cur = b;
        while (deg(cur) === 2) {
            const next = nb(cur).find(q => q !== prev && !seen.has(ek(cur, q)));
            if (next === undefined) break;
            seen.add(ek(cur, next));
            path.push(next); prev = cur; cur = next;
            if (next === a) break; // closed loop
        }
        return path;
    };
    const pix = [];
    for (let i = w; i < w * (h - 1); i++) if (sk[i]) pix.push(i);
    for (const i of pix) {
        if (deg(i) === 2) continue;
        if (deg(i) === 0) continue;
        for (const q of nb(i)) if (!seen.has(ek(i, q))) chains.push(walk(i, q));
    }
    for (const i of pix) { // pure loops (e.g. the letter O)
        if (deg(i) !== 2) continue;
        for (const q of nb(i)) if (!seen.has(ek(i, q))) chains.push(walk(i, q));
    }
    // prune spurs: a branch from a free end to a junction that is shorter than the stroke is wide
    const out = [];
    for (const c of chains) {
        const a = c[0], b = c[c.length - 1];
        const da = deg(a), db = deg(b);
        const spur = (da === 1 && db >= 3) || (db === 1 && da >= 3);
        if (spur) {
            const j = da >= 3 ? a : b;
            if (c.length < Math.max(4, sd[j] * 2.2 + 2)) continue;
        }
        const pts = [];
        for (const i of c) pts.push(i % w, Math.floor(i / w));
        out.push(pts);
    }
    return out;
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
        const finish = (color, raw, forceOpen, minL = minLen) => {
            let a = smooth(raw, smoothIt);
            a = simplify(a, eps);
            if (a.length < 4 || length(a) < minL) return;
            if (minL > 0 && minL === minLen) {
                // a tiny closed loop can still be 3 mm "long" all the way round — judge loops by their size
                let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
                for (let k = 0; k < a.length; k += 2) {
                    if (a[k] < x0) x0 = a[k]; if (a[k] > x1) x1 = a[k];
                    if (a[k + 1] < y0) y0 = a[k + 1]; if (a[k + 1] > y1) y1 = a[k + 1];
                }
                if (Math.max(x1 - x0, y1 - y0) < minL) return;
            }
            paths.push({ color, closed: !forceOpen && isClosed(a), pts: toMM(a) });
        };

        masks.forEach((m, mi) => {
            let pm = new Uint8Array(W * Ht);
            for (let y = 0; y < h; y++) pm.set(m.data.subarray(y * w, y * w + w), (y + 1) * W + 1);
            if (opts.despeckle) pm = opening(pm, W, Ht);
            const { sd, max } = signedDistance(pm, W, Ht);
            if (m.style === 'centre') {
                // one pen stroke down the middle of every line/shape of this colour
                for (const c of traceSkeleton(thin(pm, W, Ht), sd, W, Ht)) finish(m.color, c, false);
                self.postMessage({ id, type: 'progress', value: (mi + 1) / masks.length });
                return;
            }
            const levels = [];
            if (mode === 'outline') levels.push(0);
            else {
                const penR = Math.max(0, +opts.penMM || 0) / 2 * pxPerMM;
                const step = Math.max(0.25, (+opts.spacingMM || 0.5) * pxPerMM);
                const first = Math.max(0, penR);
                for (let L = first; L <= max && levels.length < 4000; L += step) levels.push(L);
                if (opts.thinAreas && first > 0.75) {
                    // lines thinner than the pen get one stroke down their middle — use a proper
                    // connected skeleton (the old ridge finder broke thin lines into dashes)
                    const sk = thin(pm, W, Ht);
                    const lim = first + 0.75;
                    for (let i = 0; i < sk.length; i++) if (sk[i] && sd[i] > lim) sk[i] = 0;
                    for (const c of traceSkeleton(sk, sd, W, Ht)) finish(m.color, c, true);
                }
            }
            let field = sd;
            if (mode === 'fill' && ((+opts.centreDensity || 1) > 1.001 || (+opts.organic || 0) > 0)) {
                const penR = Math.max(0, +opts.penMM || 0) / 2 * pxPerMM;
                const step = Math.max(0.25, (+opts.spacingMM || 0.5) * pxPerMM);
                const cf = contourField(sd, pm, W, Ht, step, Math.max(0, penR), +opts.centreDensity || 1, +opts.organic || 0, pxPerMM, opts.seed);
                field = cf.F;
                levels.length = 0;
                for (let k = 0; k <= cf.max && levels.length < 4000; k++) levels.push(k);
            }
            // fill mode: small inner rings near the middle are kept even if shorter than "Min length",
            // otherwise the centre of every shape is left blank
            const fillPenR = Math.max(0, +opts.penMM || 0) / 2 * pxPerMM;
            // inner rings of a filled shape must never be dropped, or the middle is left empty —
            // only throw away ones smaller than the pen tip itself
            const innerMin = mode === 'fill' ? Math.min(minLen, Math.max(1, fillPenR * 2)) : minLen;
            if (mode === 'fill' && levels.length) {
                // whatever gap is left in the middle (past the last ring) gets one stroke down its centre
                const unit = field === sd ? Math.max(0.25, (+opts.spacingMM || 0.5) * pxPerMM) : 1;
                const last = levels[levels.length - 1];
                const gapAt = last + Math.min(unit * 0.35, field === sd ? fillPenR * 0.6 : 0.35);
                const sk = thin(pm, W, Ht);
                for (let i = 0; i < sk.length; i++) if (sk[i] && field[i] <= gapAt) sk[i] = 0;
                for (const c of traceSkeleton(sk, sd, W, Ht)) finish(m.color, c, true, innerMin);
            }
            levels.forEach((L, li) => {
                for (const c of isoContours(field, W, Ht, L)) finish(m.color, c, false, li > 0 ? innerMin : minLen);
                if (li % 10 === 9) self.postMessage({ id, type: 'progress', value: (mi + li / levels.length) / masks.length });
            });
            self.postMessage({ id, type: 'progress', value: (mi + 1) / masks.length });
        });
        self.postMessage({ id, type: 'done', paths }, paths.map(p => p.pts.buffer));
    } catch (err) {
        self.postMessage({ id, type: 'error', error: String(err && err.message || err) });
    }
};
