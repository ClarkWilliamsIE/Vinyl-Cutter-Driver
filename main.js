import { SVGToGCode } from './svg-to-gcode.js';
import { HPGLConverter } from './hpgl-converter.js';

class Design {
    constructor(id, name, lines) {
        this.id = id;
        this.name = name;
        this.rawLines = lines;
        
        this.colors = new Set();
        lines.forEach(line => {
            if (line.startsWith('; COLOR:')) {
                this.colors.add(line.split(':')[1].trim());
            }
        });
        if (this.colors.size === 0) this.colors.add('#f8fafc'); // Default fallback
        this.activeColors = new Set(this.colors);

        this.x = 0; // mm
        this.y = 0; // mm
        this.scale = 1.0;
        this.rotation = 0; // degrees
        this.bbox = this.calculateBBox();
        this._optimizedLines = null;
    }

    get lines() {
        // Filter raw lines based on active colors
        const filteredLines = [];
        let currentColor = Array.from(this.colors)[0];

        for (const line of this.rawLines) {
            if (line.startsWith('; COLOR:')) {
                currentColor = line.split(':')[1].trim();
                if (this.activeColors.has(currentColor)) filteredLines.push(line);
                continue;
            }
            if (this.activeColors.has(currentColor)) {
                filteredLines.push(line);
            }
        }

        const optimize = document.getElementById('optimizePath')?.checked;
        if (optimize) {
            if (!this._optimizedLines) {
                this._optimizedLines = this.optimizePaths(filteredLines);
            }
            return this._optimizedLines;
        }
        return filteredLines;
    }
    
    invalidateOptimization() {
        this._optimizedLines = null;
        this._geometry = null;
    }

    invalidateGeometry() {
        this._geometry = null;
    }

    /** Build (or return cached) typed-array geometry for fast canvas rendering. */
    _buildGeometry() {
        if (this._geometry) return this._geometry;

        const palette = Array.from(this.colors);
        const xs = [], ys = [], cmds = [], colorIdxArr = [];
        let curColorIdx = 0;
        let prevX = 0, prevY = 0;

        for (const line of this.rawLines) {
            if (line.startsWith('; COLOR:')) {
                const c = line.split(':')[1].trim();
                const idx = palette.indexOf(c);
                curColorIdx = idx === -1 ? 0 : idx;
                continue;
            }
            const upLine = line.toUpperCase();
            const isG0 = /^G0(?:\s|$)/.test(upLine);
            const isG1 = /^G1(?:\s|$)/.test(upLine);
            if (!isG0 && !isG1) continue;

            const xm = line.match(/X([-+]?[0-9]*\.?[0-9]+)/i);
            const ym = line.match(/Y([-+]?[0-9]*\.?[0-9]+)/i);
            const nx = xm ? parseFloat(xm[1]) : prevX;
            const ny = ym ? parseFloat(ym[1]) : prevY;
            xs.push(nx); ys.push(ny);
            cmds.push(isG0 ? 0 : 1);
            colorIdxArr.push(curColorIdx);
            prevX = nx; prevY = ny;
        }

        this._geometry = {
            xs: new Float32Array(xs),
            ys: new Float32Array(ys),
            cmds: new Uint8Array(cmds),
            colorIdx: new Uint16Array(colorIdxArr),
            palette,
        };
        return this._geometry;
    }

    optimizePaths(lines) {
        const header = [];
        const subPaths = [];
        let current = [];
        let foundFirstMove = false;

        lines.forEach(line => {
            const upLine = line.toUpperCase();
            const isMove = /^(G[0-3])(?:\s|$)/.test(upLine);
            const hasX = /X([-+]?[0-9]*\.?[0-9]+)/i.test(line);
            const hasY = /Y([-+]?[0-9]*\.?[0-9]+)/i.test(line);
            if (!foundFirstMove && !isMove && !hasX && !hasY) { header.push(line); return; }
            foundFirstMove = true;
            if (/^G0(?:\s|$)/.test(upLine)) {
                if (current.length > 0) subPaths.push(current);
                current = [line];
            } else if (isMove || hasX || hasY) {
                current.push(line);
            } else if (current.length > 0) {
                current.push(line);
            }
        });
        if (current.length > 0) subPaths.push(current);
        if (subPaths.length <= 1) return lines;

        // Safety cap: skip sort if too many paths (already fast enough)
        if (subPaths.length > 60000) {
            console.warn('[optimizePaths] Too many paths to sort, skipping.');
            return lines;
        }

        // Extract start points
        const getFirstXY = (path) => {
            for (const ln of path) {
                const xm = ln.match(/X([-+]?[0-9]*\.?[0-9]+)/i);
                const ym = ln.match(/Y([-+]?[0-9]*\.?[0-9]+)/i);
                if (xm && ym) return { x: parseFloat(xm[1]), y: parseFloat(ym[1]) };
            }
            return { x: 0, y: 0 };
        };
        const getLastXY = (path) => {
            for (let i = path.length - 1; i >= 0; i--) {
                const xm = path[i].match(/X([-+]?[0-9]*\.?[0-9]+)/i);
                const ym = path[i].match(/Y([-+]?[0-9]*\.?[0-9]+)/i);
                if (xm && ym) return { x: parseFloat(xm[1]), y: parseFloat(ym[1]) };
            }
            return { x: 0, y: 0 };
        };

        // Build flat k-d tree over start points
        const n = subPaths.length;
        const pts = subPaths.map((p, i) => { const s = getFirstXY(p); return { x: s.x, y: s.y, idx: i }; });

        const buildKD = (arr, depth = 0) => {
            if (arr.length === 0) return null;
            if (arr.length === 1) return { pt: arr[0], left: null, right: null };
            const axis = depth % 2;
            arr.sort((a, b) => axis === 0 ? a.x - b.x : a.y - b.y);
            const mid = arr.length >> 1;
            return {
                pt: arr[mid],
                left: buildKD(arr.slice(0, mid), depth + 1),
                right: buildKD(arr.slice(mid + 1), depth + 1),
            };
        };

        const nnSearch = (node, qx, qy, best, depth = 0) => {
            if (!node) return best;
            const d = Math.hypot(node.pt.x - qx, node.pt.y - qy);
            if (!node.pt._visited && d < best.dist) best = { dist: d, pt: node.pt };
            const axis = depth % 2;
            const diff = axis === 0 ? qx - node.pt.x : qy - node.pt.y;
            const [near, far] = diff <= 0 ? [node.left, node.right] : [node.right, node.left];
            best = nnSearch(near, qx, qy, best, depth + 1);
            if (diff * diff < best.dist) best = nnSearch(far, qx, qy, best, depth + 1);
            return best;
        };

        const tree = buildKD([...pts]);
        const optimized = [...header];
        let curX = 0, curY = 0;

        for (let count = 0; count < n; count++) {
            const best = nnSearch(tree, curX, curY, { dist: Infinity, pt: null });
            if (!best.pt) break;
            best.pt._visited = true;
            const path = subPaths[best.pt.idx];
            optimized.push(...path);
            const end = getLastXY(path);
            curX = end.x; curY = end.y;
        }

        return optimized;
    }

    calculateBBox() {
        let x = 0, y = 0;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        const coordRegex = /([XYZ])([-+]?[0-9]*\.?[0-9]+)/gi;

        this.rawLines.forEach(line => {
            const upLine = line.toUpperCase();
            const isMove = /^(G[0-3])(?:\s|$)/.test(upLine);
            const hasX = /X([-+]?[0-9]*\.?[0-9]+)/i.test(line);
            const hasY = /Y([-+]?[0-9]*\.?[0-9]+)/i.test(line);

            if (isMove || hasX || hasY) {
                let match;
                coordRegex.lastIndex = 0;
                while ((match = coordRegex.exec(line)) !== null) {
                    const axis = match[1].toUpperCase();
                    const val = parseFloat(match[2]);
                    if (axis === 'X') x = val;
                    if (axis === 'Y') y = val;
                }
                minX = Math.min(minX, x);
                minY = Math.min(minY, y);
                maxX = Math.max(maxX, x);
                maxY = Math.max(maxY, y);
            }
        });

        if (minX === Infinity) return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
        return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
    }
}

class SerialManager {
    constructor() {
        this.port = null;
        this.reader = null;
        this.writer = null;
        this.isConnected = false;
        this.onLog = null;
        this.onProgress = null; // Progress callback (sent, total)
        this.lineEnding = '\r\n';
        this.CHUNK_SIZE = 4096; // 4KB chunks for bulk send
    }

    async connect(baudRate = 9600, flowControl = 'hardware') {
        try {
            if (this.onLog) this.onLog('Requesting Serial Port...', 'info');
            this.port = await navigator.serial.requestPort();

            if (this.onLog) this.onLog(`Opening port at ${baudRate} baud...`, 'info');
            await this.port.open({
                baudRate,
                dataBits: 8,
                stopBits: 1,
                parity: 'none',
                flowControl: flowControl
            });

            this.writer = this.port.writable.getWriter();
            this.isConnected = true;
            this.readLoop();
            if (this.onLog) this.onLog('Serial Port Opened Successfully.', 'info');
            return true;
        } catch (err) {
            let errorMsg = err.message || 'Unknown Error';
            if (err.name === 'NotFoundError') errorMsg = 'No port selected.';
            if (err.name === 'InvalidStateError') errorMsg = 'Port already open.';
            if (err.name === 'SecurityError') errorMsg = 'Access denied by browser security.';

            console.error('Serial Connection Failed:', err);
            if (this.onLog) this.onLog(`Connection Failed: ${errorMsg}`, 'error');
            return false;
        }
    }

    async readLoop() {
        while (this.port.readable && this.isConnected) {
            this.reader = this.port.readable.getReader();
            try {
                while (true) {
                    const { value, done } = await this.reader.read();
                    if (done) break;
                    const text = new TextDecoder().decode(value);
                    if (this.onLog) this.onLog(text, 'received');
                }
            } catch (err) {
                console.error('Read Error:', err);
            } finally {
                this.reader.releaseLock();
            }
        }
    }

    async send(data) {
        if (!this.isConnected || !this.writer) return;
        const encoder = new TextEncoder();
        const bytes = encoder.encode(data + this.lineEnding);
        await this.writer.write(bytes);
        if (this.onLog) this.onLog(data, 'sent', bytes);
    }

    /**
     * Send raw bytes without adding line ending. Used for bulk transfer.
     */
    async sendRaw(bytes) {
        if (!this.isConnected || !this.writer) return;
        await this.writer.write(bytes);
    }

    /**
     * Bulk send: accepts a plain string OR a generator that yields string chunks.
     * Hardware flow control (RTS/CTS) paces the transfer.
     * Returns true on success, false if aborted.
     *
     * Uses MessageChannel for yielding instead of setTimeout(0).
     * MessageChannel tasks are NOT throttled in background tabs — Chrome clamps
     * setTimeout to ≥1 s after ~1 min in background, which would stall the cut job.
     */
    async sendBulk(dataOrGen, abortCheck) {
        if (!this.isConnected || !this.writer) return;
        const encoder = new TextEncoder();
        const isGen = typeof dataOrGen !== 'string';
        const iterable = isGen ? dataOrGen : [dataOrGen];
        const totalEstimate = isGen ? null : encoder.encode(dataOrGen).byteLength;
        let totalSent = 0;

        if (!isGen && this.onLog) this.onLog(`Bulk sending ${totalEstimate} bytes...`, 'info');

        // Background-tab-safe yield: MessageChannel is not throttled unlike setTimeout(0)
        const mcYield = () => new Promise(resolve => {
            const mc = new MessageChannel();
            mc.port1.onmessage = resolve;
            mc.port2.postMessage(null);
        });

        for (const chunk of iterable) {
            if (abortCheck && abortCheck()) {
                if (this.onLog) this.onLog('Bulk send aborted.', 'info');
                return false;
            }
            const bytes = encoder.encode(chunk);
            let offset = 0;
            while (offset < bytes.byteLength) {
                if (abortCheck && abortCheck()) {
                    if (this.onLog) this.onLog('Bulk send aborted.', 'info');
                    return false;
                }
                const end = Math.min(offset + this.CHUNK_SIZE, bytes.byteLength);
                await this.writer.write(bytes.slice(offset, end));
                totalSent += end - offset;
                offset = end;
                if (this.onProgress && totalEstimate) this.onProgress(totalSent, totalEstimate);

                const throttled = document.getElementById('serialThrottle')?.checked;
                if (throttled) {
                    // Safety Throttle: intentionally slow — setTimeout is fine here
                    const delay = parseInt(document.getElementById('throttleDelay')?.value || '50');
                    await new Promise(r => setTimeout(r, delay));
                } else {
                    // Normal mode: yield without background-tab throttling
                    await mcYield();
                }
            }
        }

        if (this.onLog) this.onLog(`Bulk send complete: ${totalSent} bytes sent.`, 'info');
        return true;
    }



    async setSignals(signals) {
        if (!this.isConnected || !this.port) return;
        try {
            await this.port.setSignals(signals);
            if (this.onLog) this.onLog(`Signals set: ${JSON.stringify(signals)}`, 'info');
        } catch (err) {
            console.error('Failed to set signals:', err);
        }
    }

    async disconnect() {
        this.isConnected = false;
        if (this.reader) await this.reader.cancel();
        if (this.writer) this.writer.releaseLock();
        if (this.port) await this.port.close();
    }
}

class GCodeHandler {
    constructor(canvas) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.designs = [];
        this.selectedIndices = new Set();
        this.canvasWidth = 300; // Virtual canvas size (mm)
        this.canvasHeight = 300;

        // View transform
        this.viewZoom = 1.0;
        this.viewPan = { x: 0, y: 0 }; // In canvas pixels

        this.isDragging = false;
        this.isResizing = false;
        this.isPanning = false;
        this.isBoxSelecting = false;
        this.boxStart = { x: 0, y: 0 };
        this.boxEnd = { x: 0, y: 0 };

        this.lastMousePos = { x: 0, y: 0 };
        this.mirrorX = document.getElementById('mirrorX')?.checked || false;
        this.mirrorY = document.getElementById('mirrorY')?.checked || true;
    }

    addDesign(name, lines) {
        const id = Date.now() + Math.random();
        const design = new Design(id, name, lines);
        this.designs.push(design);
        this.selectedIndices.clear();
        this.selectedIndices.add(this.designs.length - 1);
        this.syncInputs();
        this.draw();
        return design;
    }

    getSelected() {
        const firstIdx = Array.from(this.selectedIndices)[0];
        return this.designs[firstIdx] ?? null;
    }

    deleteSelected() {
        if (this.selectedIndices.size > 0) {
            const sorted = Array.from(this.selectedIndices).sort((a, b) => b - a);
            sorted.forEach(idx => this.designs.splice(idx, 1));
            this.selectedIndices.clear();
            this.syncInputs();
            this.draw();
        }
    }

    ungroupSelected() {
        const selected = this.getSelected();
        if (!selected) return;

        const subPaths = [];
        let currentPath = [];
        const header = [];
        let foundFirstMove = false;

        selected.rawLines.forEach(line => {
            const upLine = line.toUpperCase();
            if (!foundFirstMove && !/^(G0|G1)(?:\s|$)/.test(upLine)) {
                header.push(line);
                return;
            }
            foundFirstMove = true;

            if (/^G0(?:\s|$)/.test(upLine)) {
                if (currentPath.length > 0) subPaths.push(currentPath);
                currentPath = [line];
            } else if (/^G1(?:\s|$)/.test(upLine)) {
                currentPath.push(line);
            } else {
                if (currentPath.length > 0) {
                    currentPath.push(line);
                }
            }
        });
        if (currentPath.length > 0) subPaths.push(currentPath);

        if (subPaths.length <= 1) return; // Nothing to ungroup

        // Create new designs for each subpath
        const newDesigns = subPaths.map((pathLines, i) => {
            const d = new Design(Date.now() + i + Math.random(), `${selected.name} (part ${i + 1})`, [...header, ...pathLines]);
            d.scale = selected.scale;
            d.rotation = selected.rotation;
            // Adjust X/Y to keep visual position consistent
            d.x = selected.x + (d.bbox.minX - selected.bbox.minX) * selected.scale;
            d.y = selected.y + (d.bbox.minY - selected.bbox.minY) * selected.scale;
            return d;
        });

        // Replace selected design with new designs
        const originalIdx = this.designs.indexOf(selected);
        this.designs.splice(originalIdx, 1, ...newDesigns);
        this.selectedIndices.clear();
        newDesigns.forEach(d => this.selectedIndices.add(this.designs.indexOf(d)));
        this.syncInputs();
        this.draw();
    }

    groupSelected() {
        if (this.selectedIndices.size <= 1) return;

        const selected = Array.from(this.selectedIndices).map(idx => this.designs[idx]);
        const name = selected.map(d => d.name.split('.')[0]).slice(0, 2).join(' + ') + (selected.length > 2 ? '...' : '') + ' (Group)';

        // Bake everyone's current transform into a single G-code block
        // We'll use the canvas 0,0 as global origin for the baked lines
        const bakedLines = [];
        selected.forEach(design => {
            const designW = design.bbox.width * design.scale;
            const designH = design.bbox.height * design.scale;

            const getTransformedCoords = (rawX, rawY) => {
                let x = (rawX - design.bbox.minX) * design.scale;
                let y = (rawY - design.bbox.minY) * design.scale;
                const rad = (design.rotation * Math.PI) / 180;
                const cx = designW / 2;
                const cy = designH / 2;
                const nx = (x - cx) * Math.cos(rad) - (y - cy) * Math.sin(rad) + cx;
                const ny = (x - cx) * Math.sin(rad) + (y - cy) * Math.cos(rad) + cy;
                return { x: design.x + nx, y: design.y + ny };
            };

            let curX = design.bbox.minX, curY = design.bbox.minY;
            design.rawLines.forEach(line => {
                const upLine = line.toUpperCase();
                if (line.startsWith('; COLOR:')) {
                    bakedLines.push(line);
                    return;
                }
                const matchX = line.match(/X([-+]?[0-9]*\.?[0-9]+)/i);
                const matchY = line.match(/Y([-+]?[0-9]*\.?[0-9]+)/i);

                if (matchX || matchY) {
                    if (matchX) curX = parseFloat(matchX[1]);
                    if (matchY) curY = parseFloat(matchY[1]);
                    const p = getTransformedCoords(curX, curY);
                    let newLine = line;
                    if (matchX) newLine = newLine.replace(/X[-+]?[0-9]*\.?[0-9]+/i, `X${p.x.toFixed(3)}`);
                    else newLine += ` X${p.x.toFixed(3)}`;
                    if (matchY) newLine = newLine.replace(/Y[-+]?[0-9]*\.?[0-9]+/i, `Y${p.y.toFixed(3)}`);
                    else newLine += ` Y${p.y.toFixed(3)}`;
                    bakedLines.push(newLine);
                } else if (/^(G0|G1)(?:\s|$)/.test(upLine)) {
                    bakedLines.push(line);
                }
            });
        });

        const newDesign = new Design(Date.now() + Math.random(), name, bakedLines);
        // The new design already has its internal coordinates shifted to match its visual position,
        // so we set x, y to its internal min and scale/rotation to identity.
        newDesign.x = newDesign.bbox.minX;
        newDesign.y = newDesign.bbox.minY;
        newDesign.scale = 1.0;
        newDesign.rotation = 0;

        // Remove old designs (sort descending to keep indices valid during splice)
        const sortedIndices = Array.from(this.selectedIndices).sort((a, b) => b - a);
        sortedIndices.forEach(idx => this.designs.splice(idx, 1));

        this.designs.push(newDesign);
        this.selectedIndices.clear();
        this.selectedIndices.add(this.designs.length - 1);
        this.syncInputs();
        this.draw();
    }

    syncInputs() {
        const selected = this.getSelected();
        const wEl = document.getElementById('designWidth');
        const hEl = document.getElementById('designHeight');
        const sEl = document.getElementById('designScale');
        const svEl = document.getElementById('scaleVal');
        const rEl = document.getElementById('designRotation');
        const xEl = document.getElementById('valX');
        const yEl = document.getElementById('valY');
        const fEl = document.getElementById('fileName');

        if (selected) {
            const w = selected.bbox.width * selected.scale;
            const h = selected.bbox.height * selected.scale;
            if (wEl) wEl.value = Math.round(w);
            if (hEl) hEl.value = Math.round(h);
            if (sEl) sEl.value = selected.scale;
            if (svEl) svEl.textContent = selected.scale.toFixed(1);
            if (rEl) rEl.value = selected.rotation;
            if (xEl) xEl.textContent = Math.round(selected.x);
            if (yEl) yEl.textContent = Math.round(selected.y);
            if (fEl) fEl.textContent = selected.name;

            const colorLayers = document.getElementById('colorLayers');
            const colorContainer = document.getElementById('colorContainer');
            if (colorLayers && colorContainer) {
                if (selected.colors && selected.colors.size > 0) {
                    colorLayers.style.display = 'block';
                    colorContainer.innerHTML = '';
                    selected.colors.forEach(c => {
                        const lbl = document.createElement('label');
                        lbl.className = 'toggle';
                        lbl.style.display = 'flex';
                        lbl.style.alignItems = 'center';
                        lbl.style.gap = '0.3rem';
                        lbl.style.background = 'rgba(255,255,255,0.05)';
                        lbl.style.padding = '4px 8px';
                        lbl.style.borderRadius = '4px';

                        const chk = document.createElement('input');
                        chk.type = 'checkbox';
                        chk.checked = selected.activeColors.has(c);
                        chk.addEventListener('change', (e) => {
                            if (e.target.checked) selected.activeColors.add(c);
                            else selected.activeColors.delete(c);
                            selected.invalidateOptimization();
                            this.draw();
                        });

                        const swatch = document.createElement('span');
                        swatch.style.width = '12px';
                        swatch.style.height = '12px';
                        swatch.style.borderRadius = '50%';
                        swatch.style.background = c;
                        swatch.style.display = 'inline-block';
                        swatch.style.border = '1px solid rgba(255,255,255,0.2)';

                        lbl.appendChild(chk);
                        lbl.appendChild(swatch);
                        colorContainer.appendChild(lbl);
                    });
                } else {
                    colorLayers.style.display = 'none';
                }
            }

        } else {
            if (wEl) wEl.value = 0;
            if (hEl) hEl.value = 0;
            if (fEl) fEl.textContent = "No file selected";
            const colorLayers = document.getElementById('colorLayers');
            if (colorLayers) colorLayers.style.display = 'none';
        }
    }

    updateFromWidth(newWidth) {
        const selected = this.getSelected();
        if (selected && selected.bbox.width > 0) {
            selected.scale = newWidth / selected.bbox.width;
            this.syncInputs();
            this.draw();
        }
    }

    updateFromHeight(newHeight) {
        const selected = this.getSelected();
        if (selected && selected.bbox.height > 0) {
            selected.scale = newHeight / selected.bbox.height;
            this.syncInputs();
            this.draw();
        }
    }

    draw() {
        const { ctx, canvas } = this;
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        const padding = 20;
        const baseScale = Math.min(
            (canvas.width - padding * 2) / this.canvasWidth,
            (canvas.height - padding * 2) / this.canvasHeight
        );
        const finalScale = baseScale * this.viewZoom;

        const viewOffsetX = (canvas.width - this.canvasWidth * finalScale) / 2 + this.viewPan.x;
        const viewOffsetY = (canvas.height - this.canvasHeight * finalScale) / 2 + this.viewPan.y;

        // Background
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(viewOffsetX, viewOffsetY, this.canvasWidth * finalScale, this.canvasHeight * finalScale);

        // Grid
        ctx.strokeStyle = '#334155';
        ctx.lineWidth = 1;
        ctx.strokeRect(viewOffsetX, viewOffsetY, this.canvasWidth * finalScale, this.canvasHeight * finalScale);

        ctx.stroke();

        // Axis Labels
        ctx.fillStyle = '#94a3b8';
        ctx.font = '10px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';

        // X-axis labels
        for (let x = 0; x <= this.canvasWidth; x += 50) {
            const px = viewOffsetX + x * finalScale;
            ctx.fillText(x.toString(), px, viewOffsetY + this.canvasHeight * finalScale + 4);
        }

        // Y-axis labels
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (let y = 0; y <= this.canvasHeight; y += 50) {
            const py = viewOffsetY + (this.canvasHeight - y) * finalScale;
            ctx.fillText(y.toString(), viewOffsetX - 6, py);
        }

        // Axis Titles
        ctx.font = 'bold 10px Inter, sans-serif';
        ctx.fillText('Y (mm)', viewOffsetX - 6, viewOffsetY - 10);
        ctx.textAlign = 'center';
        ctx.fillText('X (mm)', viewOffsetX + (this.canvasWidth * finalScale) / 2, viewOffsetY + this.canvasHeight * finalScale + 20);

        const mmToPx = (mmX, mmY) => {
            return {
                x: viewOffsetX + mmX * finalScale,
                y: viewOffsetY + (this.canvasHeight - mmY) * finalScale
            };
        };

        // Visible mm rectangle for viewport culling (with margin)
        const visMX0 = (-viewOffsetX / finalScale) - 5;
        const visMX1 = ((canvas.width - viewOffsetX) / finalScale) + 5;
        const visMY0 = this.canvasHeight - ((canvas.height - viewOffsetY) / finalScale) - 5;
        const visMY1 = this.canvasHeight - (-viewOffsetY / finalScale) + 5;

        // LOD: minimum screen distance (px) between consecutive draw calls
        const lodMinPx = 1.2;
        const lodMinMM = lodMinPx / finalScale;

        this.designs.forEach((design, index) => {
            const isSelected = this.selectedIndices.has(index);

            // Fast bbox visibility cull
            const dRight  = design.x + design.bbox.width  * design.scale;
            const dTop    = design.y + design.bbox.height * design.scale;
            if (dRight < visMX0 || design.x > visMX1 || dTop < visMY0 || design.y > visMY1) return;

            ctx.save();

            const designW = design.bbox.width * design.scale;
            const designH = design.bbox.height * design.scale;
            const rad = (design.rotation * Math.PI) / 180;
            const cosRad = Math.cos(rad), sinRad = Math.sin(rad);
            const dcx = designW / 2, dcy = designH / 2;
            const mX = this.mirrorX, mY = this.mirrorY;

            const getTransformedMM = (rawX, rawY) => {
                let x = (rawX - design.bbox.minX) * design.scale;
                let y = (rawY - design.bbox.minY) * design.scale;
                if (mX) x = designW - x;
                if (mY) y = designH - y;
                const nx = (x - dcx) * cosRad - (y - dcy) * sinRad + dcx;
                const ny = (x - dcx) * sinRad + (y - dcy) * cosRad + dcy;
                return { x: design.x + nx, y: design.y + ny };
            };

            // Use typed-array geometry cache
            const geo = design._buildGeometry();
            const { xs, ys, cmds, colorIdx, palette } = geo;

            ctx.lineWidth = 1;

            let lastColorIdx = -1;
            let lastDrawX = -Infinity, lastDrawY = -Infinity;

            ctx.beginPath();

            for (let i = 0; i < xs.length; i++) {
                const ci = colorIdx[i];

                // Color change — stroke accumulated path and begin new one
                if (ci !== lastColorIdx) {
                    ctx.stroke();
                    ctx.beginPath();
                    const color = palette[ci] ?? '#f8fafc';
                    const active = design.activeColors.has(color);
                    ctx.strokeStyle = active ? color : (isSelected ? 'rgba(56,189,248,0.1)' : 'rgba(148,163,184,0.1)');
                    if (isSelected) { ctx.shadowColor = color; ctx.shadowBlur = 2; }
                    lastColorIdx = ci;
                    lastDrawX = -Infinity; lastDrawY = -Infinity;
                }

                const cmd = cmds[i]; // 0=G0 moveTo, 1=G1 lineTo

                // LOD: skip G1 points that are too close to the last drawn point
                if (cmd === 1) {
                    const dx = xs[i] - lastDrawX, dy = ys[i] - lastDrawY;
                    if (dx * dx + dy * dy < lodMinMM * lodMinMM) continue;
                }

                const mm = getTransformedMM(xs[i], ys[i]);
                const px = mmToPx(mm.x, mm.y);

                if (cmd === 0) ctx.moveTo(px.x, px.y);
                else           ctx.lineTo(px.x, px.y);

                lastDrawX = xs[i]; lastDrawY = ys[i];
            }
            ctx.stroke();
            ctx.shadowBlur = 0;

            if (isSelected) {
                const corners = [
                    getTransformedMM(design.bbox.minX, design.bbox.minY),
                    getTransformedMM(design.bbox.maxX, design.bbox.minY),
                    getTransformedMM(design.bbox.minX, design.bbox.maxY),
                    getTransformedMM(design.bbox.maxX, design.bbox.maxY)
                ];
                const mmXs = corners.map(c => c.x);
                const mmYs = corners.map(c => c.y);
                const bMin = mmToPx(Math.min(...mmXs), Math.min(...mmYs));
                const bMax = mmToPx(Math.max(...mmXs), Math.max(...mmYs));
                ctx.strokeStyle = 'rgba(56, 189, 248, 0.4)';
                ctx.setLineDash([2, 5]);
                ctx.strokeRect(bMin.x, bMax.y, bMax.x - bMin.x, bMin.y - bMax.y);
                ctx.setLineDash([]);
                if (this.selectedIndices.size === 1) {
                    ctx.fillStyle = '#38bdf8';
                    ctx.beginPath();
                    ctx.arc(bMax.x, bMax.y, 6 / this.viewZoom + 2, 0, Math.PI * 2);
                    ctx.fill();
                }
            }
            ctx.restore();
        });



        // Origin crosshair
        ctx.strokeStyle = '#f8fafc';
        ctx.lineWidth = 1;
        ctx.beginPath();
        const origin = mmToPx(0, 0);
        ctx.moveTo(origin.x - 10, origin.y); ctx.lineTo(origin.x + 10, origin.y);
        ctx.moveTo(origin.x, origin.y - 10); ctx.lineTo(origin.x, origin.y + 10);
        ctx.stroke();

        // Box selection UI
        if (this.isBoxSelecting) {
            ctx.strokeStyle = '#38bdf8';
            ctx.setLineDash([5, 5]);
            ctx.lineWidth = 1;
            ctx.strokeRect(this.boxStart.x, this.boxStart.y, this.boxEnd.x - this.boxStart.x, this.boxEnd.y - this.boxStart.y);
            ctx.fillStyle = 'rgba(56, 189, 248, 0.1)';
            ctx.fillRect(this.boxStart.x, this.boxStart.y, this.boxEnd.x - this.boxStart.x, this.boxEnd.y - this.boxStart.y);
            ctx.setLineDash([]);
        }
    }
}

// UI Setup
document.addEventListener('DOMContentLoaded', () => {
    const serial = new SerialManager();
    const canvas = document.getElementById('previewCanvas');
    const gcode = new GCodeHandler(canvas);
    let isJobRunning = false;

    // Resize canvas
    const resizeCanvas = () => {
        canvas.width = canvas.parentElement.clientWidth;
        canvas.height = canvas.parentElement.clientHeight;
        gcode.draw();
    };
    window.addEventListener('resize', resizeCanvas);
    resizeCanvas();

    const logEl = document.getElementById('terminalLog');
    serial.onLog = (msg, type, bytes) => {
        const div = document.createElement('div');
        div.className = `log-line ${type}`;

        const mode = document.getElementById('terminalMode').value;
        let displayMsg = msg;

        if (mode === 'hex' && bytes) {
            displayMsg = Array.from(bytes).map(b => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
        }

        div.textContent = `[${type}] ${displayMsg}`;
        logEl.appendChild(div);
        logEl.scrollTop = logEl.scrollHeight;
    };

    // Connection
    document.getElementById('connectBtn').addEventListener('click', async () => {
        const btn = document.getElementById('connectBtn');
        const badge = document.getElementById('serialStatus');

        const baud = parseInt(document.getElementById('baudRate').value);
        const flow = document.getElementById('flowControl').value;
        const ending = document.getElementById('lineEnding').value.replace('\\r', '\r').replace('\n', '\n');

        btn.disabled = true;
        btn.textContent = 'Connecting...';

        serial.lineEnding = ending;
        const success = await serial.connect(baud, flow);

        if (success) {
            badge.textContent = 'Connected';
            badge.className = 'status-badge connected';
            btn.textContent = 'Disconnect';
            btn.disabled = false;
            document.querySelectorAll('.job-controls button').forEach(b => b.disabled = false);
        } else {
            btn.textContent = 'Connect Cutter';
            btn.disabled = false;
        }
    });

    // Signal Toggles
    ['dtrToggle', 'rtsToggle'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('change', () => {
                const signals = {
                    dataTerminalReady: document.getElementById('dtrToggle').checked,
                    requestToSend: document.getElementById('rtsToggle').checked
                };
                serial.setSignals(signals);
            });
        }
    });

    // Design Settings
    ['canvasWidth', 'canvasHeight'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('input', (e) => {
                gcode[id] = parseFloat(e.target.value) || 300;
                gcode.draw();
            });
        }
    });

    document.getElementById('designScale').addEventListener('input', (e) => {
        const selected = gcode.getSelected();
        if (selected) {
            selected.scale = parseFloat(e.target.value);
            document.getElementById('scaleVal').textContent = selected.scale.toFixed(1);
            gcode.syncInputs();
            gcode.draw();
        }
    });

    document.getElementById('designRotation').addEventListener('input', (e) => {
        const selected = gcode.getSelected();
        if (selected) {
            selected.rotation = parseFloat(e.target.value) || 0;
            gcode.draw();
        }
    });

    document.getElementById('designWidth').addEventListener('change', (e) => {
        gcode.updateFromWidth(parseFloat(e.target.value) || 0);
    });

    document.getElementById('designHeight').addEventListener('change', (e) => {
        gcode.updateFromHeight(parseFloat(e.target.value) || 0);
    });

    ['mirrorX', 'mirrorY', 'optimizePath', 'serialThrottle'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('change', (e) => {
                if (id === 'optimizePath') {
                    // Reset optimized paths when toggle changes
                    gcode.designs.forEach(d => d._optimizedLines = null);
                } else if (id === 'serialThrottle') {
                    document.getElementById('throttleConfig').style.display = e.target.checked ? 'flex' : 'none';
                } else {
                    gcode[id] = e.target.checked;
                }
                gcode.draw();
            });
        }
    });

    // Mouse Interaction
    canvas.addEventListener('mousedown', (e) => {
        const rect = canvas.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;

        gcode.lastMousePos = { x: mouseX, y: mouseY };

        if (e.button === 1) { // Middle click pan
            gcode.isPanning = true;
            canvas.style.cursor = 'grabbing';
            e.preventDefault();
            return;
        }

        const padding = 20;
        const baseScale = Math.min((canvas.width - padding * 2) / gcode.canvasWidth, (canvas.height - padding * 2) / gcode.canvasHeight);
        const finalScale = baseScale * gcode.viewZoom;
        const viewOffsetX = (canvas.width - gcode.canvasWidth * finalScale) / 2 + gcode.viewPan.x;
        const viewOffsetY = (canvas.height - gcode.canvasHeight * finalScale) / 2 + gcode.viewPan.y;

        const mmToPx = (mmX, mmY) => ({
            x: viewOffsetX + mmX * finalScale,
            y: viewOffsetY + (gcode.canvasHeight - mmY) * finalScale
        });

        // Loop backwards through designs to select top-most
        let hitFound = false;

        // Only check resize handle if exactly one design is selected
        if (gcode.selectedIndices.size === 1) {
            const d = gcode.getSelected();
            const bMaxX = viewOffsetX + (d.x + d.bbox.width * d.scale) * finalScale;
            const bMaxY = viewOffsetY + (gcode.canvasHeight - (d.y + d.bbox.height * d.scale)) * finalScale;
            const dist = Math.hypot(mouseX - bMaxX, mouseY - bMaxY);
            if (dist < 15) {
                gcode.isResizing = true;
                hitFound = true;
            }
        }

        if (!hitFound) {
            for (let i = gcode.designs.length - 1; i >= 0; i--) {
                const d = gcode.designs[i];
                const bMin = mmToPx(d.x, d.y);
                const bMax = mmToPx(d.x + d.bbox.width * d.scale, d.y + d.bbox.height * d.scale);
                if (mouseX >= bMin.x && mouseX <= bMax.x && mouseY >= bMax.y && mouseY <= bMin.y) {
                    if (e.shiftKey) {
                        if (gcode.selectedIndices.has(i)) gcode.selectedIndices.delete(i);
                        else gcode.selectedIndices.add(i);
                    } else {
                        if (!gcode.selectedIndices.has(i)) {
                            gcode.selectedIndices.clear();
                            gcode.selectedIndices.add(i);
                        }
                    }
                    gcode.isDragging = true;
                    gcode.syncInputs();
                    gcode.draw();
                    hitFound = true;
                    break;
                }
            }
        }

        if (!hitFound) {
            if (!e.shiftKey) gcode.selectedIndices.clear();
            gcode.isBoxSelecting = true;
            gcode.boxStart = { x: mouseX, y: mouseY };
            gcode.boxEnd = { x: mouseX, y: mouseY };
            gcode.syncInputs();
            gcode.draw();
        }
    });

    window.addEventListener('mousemove', (e) => {
        const rect = canvas.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;

        if (gcode.isPanning) {
            const dx = mouseX - gcode.lastMousePos.x;
            const dy = mouseY - gcode.lastMousePos.y;
            gcode.viewPan.x += dx;
            gcode.viewPan.y += dy;
            gcode.lastMousePos = { x: mouseX, y: mouseY };
            gcode.draw();
            return;
        }

        if (gcode.isBoxSelecting) {
            gcode.boxEnd = { x: mouseX, y: mouseY };
            gcode.draw();
            return;
        }

        if (!gcode.isDragging && !gcode.isResizing) {
            // Update cursor based on hover
            const padding = 20;
            const baseScale = Math.min((canvas.width - padding * 2) / gcode.canvasWidth, (canvas.height - padding * 2) / gcode.canvasHeight);
            const finalScale = baseScale * gcode.viewZoom;
            const viewOffsetX = (canvas.width - gcode.canvasWidth * finalScale) / 2 + gcode.viewPan.x;
            const viewOffsetY = (canvas.height - gcode.canvasHeight * finalScale) / 2 + gcode.viewPan.y;

            let cursor = 'crosshair';
            if (gcode.selectedIndices.size === 1) {
                const selected = gcode.getSelected();
                const bMaxX = viewOffsetX + (selected.x + selected.bbox.width * selected.scale) * finalScale;
                const bMaxY = viewOffsetY + (gcode.canvasHeight - (selected.y + selected.bbox.height * selected.scale)) * finalScale;
                const dist = Math.hypot(mouseX - bMaxX, mouseY - bMaxY);
                if (dist < 15) cursor = 'nwse-resize';
            }
            canvas.style.cursor = cursor;
            return;
        }

        const dx = mouseX - gcode.lastMousePos.x;
        const dy = mouseY - gcode.lastMousePos.y;

        const padding = 20;
        const baseScale = Math.min((canvas.width - padding * 2) / gcode.canvasWidth, (canvas.height - padding * 2) / gcode.canvasHeight);
        const finalScale = baseScale * gcode.viewZoom;

        if (gcode.isResizing) {
            const selected = gcode.getSelected();
            if (selected) {
                const currentWidth = selected.bbox.width * selected.scale;
                const dw = dx / finalScale;
                gcode.updateFromWidth(Math.max(1, currentWidth + dw));
            }
        } else if (gcode.isDragging) {
            gcode.selectedIndices.forEach(idx => {
                const d = gcode.designs[idx];
                d.x += dx / finalScale;
                d.y -= dy / finalScale;
            });
            gcode.syncInputs();
        }

        gcode.lastMousePos = { x: mouseX, y: mouseY };
        gcode.draw();
    });

    window.addEventListener('mouseup', () => {
        if (gcode.isBoxSelecting) {
            const x1 = Math.min(gcode.boxStart.x, gcode.boxEnd.x);
            const y1 = Math.min(gcode.boxStart.y, gcode.boxEnd.y);
            const x2 = Math.max(gcode.boxStart.x, gcode.boxEnd.x);
            const y2 = Math.max(gcode.boxStart.y, gcode.boxEnd.y);

            const padding = 20;
            const baseScale = Math.min((canvas.width - padding * 2) / gcode.canvasWidth, (canvas.height - padding * 2) / gcode.canvasHeight);
            const finalScale = baseScale * gcode.viewZoom;
            const viewOffsetX = (canvas.width - gcode.canvasWidth * finalScale) / 2 + gcode.viewPan.x;
            const viewOffsetY = (canvas.height - gcode.canvasHeight * finalScale) / 2 + gcode.viewPan.y;

            const mmToPx = (mmX, mmY) => ({
                x: viewOffsetX + mmX * finalScale,
                y: viewOffsetY + (gcode.canvasHeight - mmY) * finalScale
            });

            gcode.designs.forEach((d, i) => {
                const bMin = mmToPx(d.x, d.y);
                const bMax = mmToPx(d.x + d.bbox.width * d.scale, d.y + d.bbox.height * d.scale);
                // In canvas pixels: y1 is top, y2 is bottom, bMax.y is design top, bMin.y is design bottom
                const dTop = bMax.y, dBottom = bMin.y, dLeft = bMin.x, dRight = bMax.x;

                // Intersection check
                const intersects = !(dLeft > x2 || dRight < x1 || dTop > y2 || dBottom < y1);
                if (intersects) {
                    gcode.selectedIndices.add(i);
                }
            });
            gcode.isBoxSelecting = false;
            gcode.syncInputs();
            gcode.draw();
        }
        gcode.isDragging = false;
        gcode.isResizing = false;
        gcode.isPanning = false;
        canvas.style.cursor = 'crosshair';
    });

    canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;

        const zoomSpeed = 0.001;
        const lastZoom = gcode.viewZoom;
        gcode.viewZoom *= (1 - e.deltaY * zoomSpeed);
        gcode.viewZoom = Math.min(Math.max(0.1, gcode.viewZoom), 20);

        // Adjust pan to zoom towards mouse
        const zoomRatio = gcode.viewZoom / lastZoom;
        gcode.viewPan.x = mouseX - (mouseX - gcode.viewPan.x) * zoomRatio;
        gcode.viewPan.y = mouseY - (mouseY - gcode.viewPan.y) * zoomRatio;

        gcode.draw();
    }, { passive: false });

    // Deletion
    const deleteSelected = () => gcode.deleteSelected();
    document.getElementById('deleteBtn').addEventListener('click', deleteSelected);
    document.getElementById('groupBtn').addEventListener('click', () => {
        gcode.groupSelected();
    });
    document.getElementById('ungroupBtn').addEventListener('click', () => {
        gcode.ungroupSelected();
    });
    window.addEventListener('keydown', (e) => {
        if (e.key === 'Delete' || e.key === 'Backspace') {
            if (document.activeElement.tagName !== 'INPUT') {
                deleteSelected();
            }
        }
    });

    // File Handling
    const dropZone = document.getElementById('dropZone');
    const canvasContainer = document.getElementById('canvasContainer');
    const fileInput = document.getElementById('fileInput');

    document.getElementById('fileSelectBtn').addEventListener('click', () => fileInput.click());

    const handleFiles = (files) => {
        Array.from(files).forEach(file => {
            const isSVG = file.name.toLowerCase().endsWith('.svg');

            if (isSVG) {
                // SVG parsing via self-contained Web Worker (no DOM APIs needed)
                const loadId = `loading-${Date.now()}`;
                const loadDiv = document.createElement('div');
                loadDiv.id = loadId;
                loadDiv.className = 'loading-entry';
                loadDiv.innerHTML = `<span>⏳ Parsing <b>${file.name}</b>…</span><progress id="${loadId}-bar" value="0" max="100" style="width:100%;margin-top:4px;"></progress>`;
                const fileInfo = document.getElementById('fileInfo');
                fileInfo.hidden = false;
                fileInfo.appendChild(loadDiv);

                const reader = new FileReader();
                reader.onload = (e) => {
                    const worker = new Worker('./svg-worker.js');
                    let accumLines = [];

                    worker.onmessage = (msg) => {
                        const { type } = msg.data;
                        if (type === 'batch') {
                            accumLines.push(...msg.data.lines);
                            const bar = document.getElementById(`${loadId}-bar`);
                            if (bar) bar.value = Math.round(msg.data.received / msg.data.total * 100);
                        } else if (type === 'done') {
                            worker.terminate();
                            document.getElementById(loadId)?.remove();
                            gcode.addDesign(file.name, accumLines);
                        } else if (type === 'error') {
                            worker.terminate();
                            document.getElementById(loadId)?.remove();
                            if (serial.onLog) serial.onLog(`SVG parse error: ${msg.data.error}`, 'error');
                        }
                    };
                    worker.onerror = (err) => {
                        worker.terminate();
                        document.getElementById(loadId)?.remove();
                        if (serial.onLog) serial.onLog(`Worker error: ${err.message}`, 'error');
                    };
                    worker.postMessage({ svgText: e.target.result });
                };
                reader.readAsText(file);

            } else {
                // G-code / plain text: read synchronously (files are small)
                const reader = new FileReader();
                reader.onload = (e) => {
                    const lines = e.target.result.split('\n')
                        .map(l => l.trim())
                        .filter(l => l.length > 0 && !l.startsWith(';'));
                    gcode.addDesign(file.name, lines);
                    document.getElementById('fileInfo').hidden = false;
                };
                reader.readAsText(file);
            }
        });
    };


    fileInput.addEventListener('change', (e) => handleFiles(e.target.files));

    window.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropZone.classList.add('active');
    });

    window.addEventListener('dragleave', (e) => {
        e.preventDefault();
        e.stopPropagation();
        // Only remove active class if we're actually leaving the container
        if (e.relatedTarget === null || !canvasContainer.contains(e.relatedTarget)) {
            dropZone.classList.remove('active');
        }
    });

    window.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropZone.classList.remove('active');
        if (e.dataTransfer && e.dataTransfer.files.length > 0) {
            handleFiles(e.dataTransfer.files);
        }
    });


    // Controls
    // Progress bar setup
    const progressContainer = document.getElementById('progressContainer');
    const progressBar = document.getElementById('progressBar');
    const progressText = document.getElementById('progressText');

    serial.onProgress = (sent, total) => {
        if (progressContainer && progressBar && progressText) {
            const pct = Math.round((sent / total) * 100);
            progressBar.style.width = pct + '%';
            progressText.textContent = `Sending: ${pct}% (${(sent / 1024).toFixed(1)}KB / ${(total / 1024).toFixed(1)}KB)`;
        }
    };

    const showProgress = (show) => {
        if (progressContainer) progressContainer.style.display = show ? 'block' : 'none';
        if (progressBar) progressBar.style.width = '0%';
        if (progressText) progressText.textContent = '';
    };

    /**
     * Generator: yields HPGL command chunks for all designs.
     * Never builds the full payload string in memory.
     */
    function* buildHPGLPayload(designs, rotate90, mirrorX, mirrorY) {
        yield 'IN;\nPU;\nSP1;\n';
        let initialPos = null;
        let lastMachineX = null;
        let lastMachineY = null;
        let curX = 0, curY = 0, lastG = 'G0';

        for (const design of designs) {
            const designW = design.bbox.width * design.scale;
            const designH = design.bbox.height * design.scale;
            const rad = (design.rotation * Math.PI) / 180;
            const cosR = Math.cos(rad), sinR = Math.sin(rad);
            const cx = designW / 2, cy = designH / 2;

            const getTC = (rawX, rawY) => {
                let x = (rawX - design.bbox.minX) * design.scale;
                let y = (rawY - design.bbox.minY) * design.scale;
                if (mirrorX) x = designW - x;
                if (mirrorY) y = designH - y;
                const nx = (x - cx) * cosR - (y - cy) * sinR + cx;
                const ny = (x - cx) * sinR + (y - cy) * cosR + cy;
                let fx = design.x + nx, fy = design.y + ny;
                return rotate90 ? { x: fy, y: gcode.canvasWidth - fx } : { x: fx, y: fy };
            };

            for (const line of design.lines) {
                const upLine = line.trim().toUpperCase();
                const gMatch = upLine.match(/^(G[0-3])(?:\s|$)/);
                if (gMatch) lastG = gMatch[1];
                const hasX = /X([-+]?[0-9]*\.?[0-9]+)/i.test(line);
                const hasY = /Y([-+]?[0-9]*\.?[0-9]+)/i.test(line);
                const isMove = /^(G[0-3])(?:\s|$)/.test(upLine);
                if (isMove || hasX || hasY) {
                    const matchX = line.match(/X([-+]?[0-9]*\.?[0-9]+)/i);
                    const matchY = line.match(/Y([-+]?[0-9]*\.?[0-9]+)/i);
                    if (matchX) curX = parseFloat(matchX[1]);
                    if (matchY) curY = parseFloat(matchY[1]);
                    const p = getTC(curX, curY);
                    const hX = Math.round(p.x * 40);
                    const hY = Math.round(p.y * 40);
                    const isFirst = initialPos === null;
                    if (isFirst) initialPos = { x: hX, y: hY };
                    if (hX === lastMachineX && hY === lastMachineY) continue;
                    const cmd = (isFirst || lastG === 'G0') ? 'PU' : 'PD';
                    yield `${cmd}${hX},${hY};\n`;
                    lastMachineX = hX; lastMachineY = hY;
                }
            }
        }

        if (initialPos !== null) yield `PU;\nPU${initialPos.x},${initialPos.y};\n`;
        else yield 'PU;\nPU0,0;\n';
    }

    /**
     * Generator: yields G-code line chunks for all designs.
     */
    function* buildGCodePayload(designs, rotate90, mirrorX, mirrorY) {
        let startPos = null;
        const YIELD_EVERY = 500; // yield a chunk every N lines
        let buf = [];
        const flush = function*() { if (buf.length) { yield buf.join('\r\n') + '\r\n'; buf = []; } };

        for (const design of designs) {
            const designW = design.bbox.width * design.scale;
            const designH = design.bbox.height * design.scale;
            const rad = (design.rotation * Math.PI) / 180;
            const cosR = Math.cos(rad), sinR = Math.sin(rad);
            const cx2 = designW / 2, cy2 = designH / 2;

            const getTC = (rawX, rawY) => {
                let x = (rawX - design.bbox.minX) * design.scale;
                let y = (rawY - design.bbox.minY) * design.scale;
                if (mirrorX) x = designW - x;
                if (mirrorY) y = designH - y;
                const nx = (x - cx2) * cosR - (y - cy2) * sinR + cx2;
                const ny = (x - cx2) * sinR + (y - cy2) * cosR + cy2;
                let fx = design.x + nx, fy = design.y + ny;
                return rotate90 ? { x: fy, y: gcode.canvasWidth - fx } : { x: fx, y: fy };
            };

            let curX = design.bbox.minX, curY = design.bbox.minY;

            for (const line of design.lines) {
                const upLine = line.toUpperCase();
                const matchX = line.match(/X([-+]?[0-9]*\.?[0-9]+)/i);
                const matchY = line.match(/Y([-+]?[0-9]*\.?[0-9]+)/i);
                const matchI = line.match(/I([-+]?[0-9]*\.?[0-9]+)/i);
                const matchJ = line.match(/J([-+]?[0-9]*\.?[0-9]+)/i);

                if (matchX || matchY) {
                    if (matchX) curX = parseFloat(matchX[1]);
                    if (matchY) curY = parseFloat(matchY[1]);
                    const p = getTC(curX, curY);
                    if (!startPos) startPos = { x: p.x, y: p.y };

                    let tl = line
                        .replace(/X[-+]?[0-9]*\.?[0-9]+/i, `X${p.x.toFixed(3)}`)
                        .replace(/Y[-+]?[0-9]*\.?[0-9]+/i, `Y${p.y.toFixed(3)}`);

                    if (matchI || matchJ) {
                        const iVal = matchI ? parseFloat(matchI[1]) : 0;
                        const jVal = matchJ ? parseFloat(matchJ[1]) : 0;
                        let sI = iVal * design.scale, sJ = jVal * design.scale;
                        if (mirrorX) sI = -sI;
                        if (mirrorY) sJ = -sJ;
                        let rI = sI * cosR - sJ * sinR;
                        let rJ = sI * sinR + sJ * cosR;
                        if (rotate90) { const tmp = rI; rI = rJ; rJ = -tmp; }
                        const isMirrored = (mirrorX ? 1 : 0) ^ (mirrorY ? 1 : 0);
                        if (isMirrored) {
                            if (/^G2(?:\s|$)/.test(tl)) tl = tl.replace('G2', 'G3');
                            else if (/^G3(?:\s|$)/.test(tl)) tl = tl.replace('G3', 'G2');
                        }
                        tl = tl.replace(/I[-+]?[0-9]*\.?[0-9]+/i, `I${rI.toFixed(3)}`)
                               .replace(/J[-+]?[0-9]*\.?[0-9]+/i, `J${rJ.toFixed(3)}`);
                    }
                    buf.push(tl);
                } else {
                    buf.push(line);
                }

                if (buf.length >= YIELD_EVERY) yield* flush();
            }
        }

        const finalLine = startPos
            ? `G0 X${startPos.x.toFixed(3)} Y${startPos.y.toFixed(3)}`
            : 'G0 X0 Y0';
        buf.push(finalLine);
        yield* flush();
    }

    document.getElementById('startBtn').addEventListener('click', async () => {
        if (isJobRunning) return;
        isJobRunning = true;
        document.getElementById('startBtn').disabled = true;
        document.getElementById('pauseBtn').disabled = false;
        document.getElementById('stopBtn').disabled = false;
        showProgress(true);

        const protocol = document.getElementById('protocol').value;
        const rotate90 = document.getElementById('rotateOutput')?.checked;
        const mirrorX = document.getElementById('mirrorX')?.checked;
        const mirrorY = document.getElementById('mirrorY')?.checked;

        try {
            if (protocol === 'hpgl') {
                if (serial.onLog) serial.onLog('Streaming HPGL payload to cutter...', 'info');
                const success = await serial.sendBulk(buildHPGLPayload(gcode.designs, rotate90, mirrorX, mirrorY), () => !isJobRunning);
                if (success && serial.onLog) serial.onLog('Job sent! Cutter is now running independently.', 'info');
            } else {
                if (serial.onLog) serial.onLog('Streaming G-code payload to cutter...', 'info');
                const success = await serial.sendBulk(buildGCodePayload(gcode.designs, rotate90, mirrorX, mirrorY), () => !isJobRunning);
                if (success && serial.onLog) serial.onLog('Job sent! Cutter is now running independently.', 'info');
            }
        } catch (err) {
            console.error('Job error:', err);
            if (serial.onLog) serial.onLog(`Job error: ${err.message}`, 'error');
        }

        isJobRunning = false;
        document.getElementById('startBtn').disabled = false;
        document.getElementById('pauseBtn').disabled = true;
        document.getElementById('stopBtn').disabled = true;
        showProgress(false);
    });

    // Test Circle Button
    document.getElementById('testCircleBtn').addEventListener('click', async () => {
        const protocol = document.getElementById('protocol').value;
        const log = (msg) => serial.onLog(msg, 'info');

        if (protocol === 'hpgl') {
            log("Sending HPGL Test Circle...");
            const converter = new HPGLConverter();
            // 20mm circle at 10,10
            const cmds = converter.getCircle(10, 10, 20);
            for (const cmd of cmds) {
                await serial.send(cmd);
                await new Promise(r => setTimeout(r, 100));
            }
        } else {
            log("Sending G-code Test Circle...");
            // Simple G-code circle
            const r = 20;
            const steps = 36;
            await serial.send("G21");
            await serial.send("G90");
            await serial.send("G0 X10 Y10");
            for (let i = 0; i <= steps; i++) {
                const angle = (i / steps) * Math.PI * 2;
                const x = 10 + r * Math.cos(angle);
                const y = 10 + r * Math.sin(angle);
                await serial.send(`G1 X${x.toFixed(3)} Y${y.toFixed(3)}`);
                await new Promise(r => setTimeout(r, 10));
            }
            await serial.send("G0 X0 Y0");
        }
    });

    document.getElementById('stopBtn').addEventListener('click', async () => {
        isJobRunning = false;
        document.getElementById('pauseBtn').disabled = true;
        document.getElementById('stopBtn').disabled = true;
        document.getElementById('startBtn').disabled = false;
        const protocol = document.getElementById('protocol').value;
        // Stop immediately, LIFT PEN, and return home
        if (protocol === 'hpgl') {
            await serial.send("PU;"); // explicitly lift pen first
            await new Promise(r => setTimeout(r, 50)); // tiny delay
            await serial.send("PU0,0;");
        } else {
            await serial.send("M0"); // Software stop
            await serial.send("M5"); // Spindle/Laser off / Pen Up
            await serial.send("G0 X0 Y0");
        }
    });

    document.getElementById('pauseBtn').addEventListener('click', async () => {
        isJobRunning = false; // Halts the chunk sending loop
        document.getElementById('pauseBtn').disabled = true;
        document.getElementById('startBtn').disabled = false;
        const protocol = document.getElementById('protocol').value;
        if (protocol === 'hpgl') {
            await serial.send("PU;"); // lift pen
        } else {
            await serial.send("M0");
            await serial.send("M5");
        }
        if (serial.onLog) serial.onLog('Job paused. Pen lifted.', 'warning');
    });

    // Jogging
    const jogDistance = 10;
    const jogMap = {
        'jogUp': `G0 Y${jogDistance}`,
        'jogDown': `G0 Y-${jogDistance}`,
        'jogLeft': `G0 X-${jogDistance}`,
        'jogRight': `G0 X${jogDistance}`
    };

    Object.entries(jogMap).forEach(([id, cmd]) => {
        document.getElementById(id).addEventListener('click', () => {
            serial.send(cmd);
        });
    });

    document.getElementById('manualCommand').addEventListener('keypress', (e) => {
        if (e.key === 'Enter') {
            serial.send(e.target.value);
            e.target.value = '';
        }
    });
});
