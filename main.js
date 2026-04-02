import { SVGToGCode } from './svg-to-gcode.js';
import { HPGLConverter } from './hpgl-converter.js';

class Design {
    constructor(id, name, lines) {
        this.id = id;
        this.name = name;
        this.rawLines = lines;
        this.x = 0; // mm
        this.y = 0; // mm
        this.scale = 1.0;
        this.rotation = 0; // degrees
        this.bbox = this.calculateBBox();
        this._optimizedLines = null;
    }

    get lines() {
        const optimize = document.getElementById('optimizePath')?.checked;
        if (optimize) {
            if (!this._optimizedLines) {
                this._optimizedLines = this.optimizePaths(this.rawLines);
            }
            return this._optimizedLines;
        }
        return this.rawLines;
    }

    optimizePaths(lines) {
        const header = [];
        const subPaths = [];
        let current = [];
        const coordRegex = /([XYZ])([-+]?[0-9]*\.?[0-9]+)/gi;

        let foundFirstMove = false;
        lines.forEach(line => {
            const upLine = line.toUpperCase();
            const isMove = /^(G[0-3])(?:\s|$)/.test(upLine);
            const hasX = /X([-+]?[0-9]*\.?[0-9]+)/i.test(line);
            const hasY = /Y([-+]?[0-9]*\.?[0-9]+)/i.test(line);

            if (!foundFirstMove && !isMove && !hasX && !hasY) {
                header.push(line);
                return;
            }
            foundFirstMove = true;

            if (/^G0(?:\s|$)/.test(upLine)) {
                if (current.length > 0) subPaths.push(current);
                current = [line];
            } else if (isMove || hasX || hasY) {
                current.push(line);
            } else {
                if (current.length > 0) {
                    current.push(line);
                }
            }
        });
        if (current.length > 0) subPaths.push(current);

        if (subPaths.length <= 1) return lines;

        let globalX = 0, globalY = 0;
        const updateCoords = (line) => {
            coordRegex.lastIndex = 0;
            let match;
            while ((match = coordRegex.exec(line)) !== null) {
                if (match[1].toUpperCase() === 'X') globalX = parseFloat(match[2]);
                if (match[1].toUpperCase() === 'Y') globalY = parseFloat(match[2]);
            }
        };

        const getStartPos = (path) => {
            // Need to know what X/Y would be BEFORE this path starts
            // but the path itself might omit X or Y relying on previous state.
            // For simplicity in this NN, we'll extract the first X/Y mentioned in the path.
            let x = null, y = null;
            for (const line of path) {
                coordRegex.lastIndex = 0;
                let match;
                while ((match = coordRegex.exec(line)) !== null) {
                    if (match[1].toUpperCase() === 'X' && x === null) x = parseFloat(match[2]);
                    if (match[1].toUpperCase() === 'Y' && y === null) y = parseFloat(match[2]);
                }
                if (x !== null && y !== null) break;
            }
            return { x: x ?? 0, y: y ?? 0 };
        };

        const getEndPos = (path) => {
            let x = null, y = null;
            for (let i = path.length - 1; i >= 0; i--) {
                coordRegex.lastIndex = 0;
                let match;
                while ((match = coordRegex.exec(path[i])) !== null) {
                    if (match[1].toUpperCase() === 'X' && x === null) x = parseFloat(match[2]);
                    if (match[1].toUpperCase() === 'Y' && y === null) y = parseFloat(match[2]);
                }
                if (x !== null && y !== null) break;
            }
            return { x: x ?? 0, y: y ?? 0 };
        };

        const optimized = [...header];
        const unvisited = [...subPaths];
        let currentPos = { x: 0, y: 0 };

        while (unvisited.length > 0) {
            let minDist = Infinity;
            let nextIdx = -1;

            for (let i = 0; i < unvisited.length; i++) {
                const start = getStartPos(unvisited[i]);
                const dist = Math.hypot(start.x - currentPos.x, start.y - currentPos.y);
                if (dist < minDist) {
                    minDist = dist;
                    nextIdx = i;
                }
            }

            const nextPath = unvisited.splice(nextIdx, 1)[0];
            optimized.push(...nextPath);
            currentPos = getEndPos(nextPath);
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
     * Bulk send: writes an entire string in chunks.
     * Hardware flow control (RTS/CTS) will pace the transfer —
     * the cutter pulls data from its buffer at its own speed.
     * Returns once all data has been handed to the serial port.
     */
    async sendBulk(dataString, abortCheck) {
        if (!this.isConnected || !this.writer) return;
        const encoder = new TextEncoder();
        const allBytes = encoder.encode(dataString);
        const totalBytes = allBytes.byteLength;
        let sent = 0;

        if (this.onLog) this.onLog(`Bulk sending ${totalBytes} bytes (${Math.ceil(totalBytes / this.CHUNK_SIZE)} chunks)...`, 'info');

        while (sent < totalBytes) {
            if (abortCheck && abortCheck()) {
                if (this.onLog) this.onLog('Bulk send aborted.', 'info');
                return false;
            }

            const end = Math.min(sent + this.CHUNK_SIZE, totalBytes);
            const chunk = allBytes.slice(sent, end);
            await this.writer.write(chunk);
            sent = end;

            if (this.onProgress) this.onProgress(sent, totalBytes);

            // Throttle / Yield to UI
            const throttleEnabled = document.getElementById('serialThrottle')?.checked;
            const throttleDelay = parseInt(document.getElementById('throttleDelay')?.value || '50');

            if (throttleEnabled) {
                await new Promise(r => setTimeout(r, throttleDelay));
            } else {
                await new Promise(r => setTimeout(r, 0));
            }
        }

        if (this.onLog) this.onLog(`Bulk send complete: ${totalBytes} bytes sent.`, 'info');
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
            design.lines.forEach(line => {
                const upLine = line.toUpperCase();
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
        } else {
            if (wEl) wEl.value = 0;
            if (hEl) hEl.value = 0;
            if (fEl) fEl.textContent = "No file selected";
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

        this.designs.forEach((design, index) => {
            const isSelected = this.selectedIndices.has(index);
            ctx.save();

            const designW = design.bbox.width * design.scale;
            const designH = design.bbox.height * design.scale;

            // Use the SAME rotation math as the payload builders
            const rad = (design.rotation * Math.PI) / 180;
            const dcx = designW / 2;
            const dcy = designH / 2;

            const getTransformedMM = (rawX, rawY) => {
                let x = (rawX - design.bbox.minX) * design.scale;
                let y = (rawY - design.bbox.minY) * design.scale;

                if (this.mirrorX) x = designW - x;
                if (this.mirrorY) y = designH - y;

                const nx = (x - dcx) * Math.cos(rad) - (y - dcy) * Math.sin(rad) + dcx;
                const ny = (x - dcx) * Math.sin(rad) + (y - dcy) * Math.cos(rad) + dcy;

                return { x: design.x + nx, y: design.y + ny };
            };

            ctx.strokeStyle = isSelected ? '#38bdf8' : 'rgba(148, 163, 184, 0.5)';
            ctx.lineWidth = isSelected ? 1.5 : 1;
            ctx.beginPath();

            let curX = 0, curY = 0;
            const coordRegex = /([XYZ])([-+]?[0-9]*\.?[0-9]+)/gi;

            design.lines.forEach(line => {
                const upLine = line.toUpperCase();
                if (/^(G0|G1)(?:\s|$)/.test(upLine)) {
                    coordRegex.lastIndex = 0;
                    let match;
                    while ((match = coordRegex.exec(line)) !== null) {
                        const axis = match[1].toUpperCase();
                        const val = parseFloat(match[2]);
                        if (axis === 'X') curX = val;
                        if (axis === 'Y') curY = val;
                    }

                    const mm = getTransformedMM(curX, curY);
                    const px = mmToPx(mm.x, mm.y);

                    if (upLine.includes('G1')) ctx.lineTo(px.x, px.y);
                    else ctx.moveTo(px.x, px.y);
                }
            });
            ctx.stroke();

            if (isSelected) {
                // Compute axis-aligned bounding box of the rotated design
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

                // Only draw resize handle if only ONE is selected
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
            const reader = new FileReader();
            reader.onload = (e) => {
                const content = e.target.result;
                const isSVG = file.name.toLowerCase().endsWith('.svg');
                let lines = [];

                if (isSVG) {
                    const converter = new SVGToGCode();
                    lines = converter.convert(content);
                } else {
                    lines = content.split('\n')
                        .map(l => l.trim())
                        .filter(l => l.length > 0 && !l.startsWith(';'));
                }
                gcode.addDesign(file.name, lines);
                document.getElementById('fileInfo').hidden = false;
            };
            reader.readAsText(file);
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
     * Build the complete HPGL payload for all designs.
     * Returns a single string ready to bulk-send.
     */
    const buildHPGLPayload = (designs, rotate90, mirrorX, mirrorY) => {
        const parts = ['IN;\nPU;\nSP1;\n'];
        let initialPos = null;
        let lastMachineX = null;
        let lastMachineY = null;

        // Current parser state (persists across lines and designs)
        let curX = 0;
        let curY = 0;
        let lastG = 'G0';

        for (const design of designs) {
            const designW = design.bbox.width * design.scale;
            const designH = design.bbox.height * design.scale;

            const getTransformedCoords = (rawX, rawY) => {
                let x = (rawX - design.bbox.minX) * design.scale;
                let y = (rawY - design.bbox.minY) * design.scale;

                if (mirrorX) x = designW - x;
                if (mirrorY) y = designH - y;

                const rad = (design.rotation * Math.PI) / 180;
                const cx = designW / 2;
                const cy = designH / 2;

                const nx = (x - cx) * Math.cos(rad) - (y - cy) * Math.sin(rad) + cx;
                const ny = (x - cx) * Math.sin(rad) + (y - cy) * Math.cos(rad) + cy;

                let fx = design.x + nx;
                let fy = design.y + ny;

                if (rotate90) {
                    return { x: fy, y: gcode.canvasWidth - fx };
                }
                return { x: fx, y: fy };
            };

            for (const line of design.lines) {
                const upLine = line.trim().toUpperCase();
                const gMatch = upLine.match(/^(G[0-3])(?:\s|$)/);
                if (gMatch) lastG = gMatch[1];

                const isMove = /^(G[0-3])(?:\s|$)/.test(upLine);
                const hasX = /X([-+]?[0-9]*\.?[0-9]+)/i.test(line);
                const hasY = /Y([-+]?[0-9]*\.?[0-9]+)/i.test(line);

                if (isMove || hasX || hasY) {
                    const matchX = line.match(/X([-+]?[0-9]*\.?[0-9]+)/i);
                    const matchY = line.match(/Y([-+]?[0-9]*\.?[0-9]+)/i);

                    if (matchX) curX = parseFloat(matchX[1]);
                    if (matchY) curY = parseFloat(matchY[1]);

                    const p = getTransformedCoords(curX, curY);
                    const hX = Math.round(p.x * 40);
                    const hY = Math.round(p.y * 40);

                    const isFirstMoveOfJob = initialPos === null;
                    if (isFirstMoveOfJob) initialPos = { x: hX, y: hY };

                    // Filter out redundant movements (same spot)
                    if (hX === lastMachineX && hY === lastMachineY) continue;

                    // FORCE first move of the job to be PU (Pen Up) to avoid diagonal start lines
                    const cmd = (isFirstMoveOfJob || lastG === 'G0') ? 'PU' : 'PD';
                    parts.push(`${cmd}${hX},${hY};\n`);

                    lastMachineX = hX;
                    lastMachineY = hY;
                }
            }
        }

        // Return to starting position (Home)
        if (initialPos !== null) {
            parts.push(`PU;\nPU${initialPos.x},${initialPos.y};\n`);
        } else {
            parts.push('PU;\nPU0,0;\n');
        }
        return parts.join('');
    };

    /**
     * Build the complete G-code payload for all designs.
     */
    const buildGCodePayload = (designs, rotate90, mirrorX, mirrorY) => {
        const outputLines = [];
        let startPos = null;

        for (const design of designs) {
            const designW = design.bbox.width * design.scale;
            const designH = design.bbox.height * design.scale;

            const getTransformedCoords = (rawX, rawY) => {
                let x = (rawX - design.bbox.minX) * design.scale;
                let y = (rawY - design.bbox.minY) * design.scale;

                // Apply mirroring relative to design center
                if (mirrorX) x = designW - x;
                if (mirrorY) y = designH - y;

                const rad = (design.rotation * Math.PI) / 180;
                const cx = designW / 2;
                const cy = designH / 2;

                const nx = (x - cx) * Math.cos(rad) - (y - cy) * Math.sin(rad) + cx;
                const ny = (x - cx) * Math.sin(rad) + (y - cy) * Math.cos(rad) + cy;

                let fx = design.x + nx;
                let fy = design.y + ny;

                if (rotate90) {
                    return { x: fy, y: gcode.canvasWidth - fx };
                }
                return { x: fx, y: fy };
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

                    const p = getTransformedCoords(curX, curY);

                    // Track starting position for homing
                    if (!startPos) startPos = { x: p.x, y: p.y };

                    let transformedLine = line
                        .replace(/X[-+]?[0-9]*\.?[0-9]+/i, `X${p.x.toFixed(3)}`)
                        .replace(/Y[-+]?[0-9]*\.?[0-9]+/i, `Y${p.y.toFixed(3)}`);

                    // Handle arc center offsets (I, J)
                    if (matchI || matchJ) {
                        const iVal = matchI ? parseFloat(matchI[1]) : 0;
                        const jVal = matchJ ? parseFloat(matchJ[1]) : 0;

                        // I,J are relative to current X,Y. To scale/rotate them, we treat them as a vector.
                        const rad = (design.rotation * Math.PI) / 180;

                        // 1. Scale
                        let scaledI = iVal * design.scale;
                        let scaledJ = jVal * design.scale;

                        // 2. Mirror (invert the vector component if mirrored)
                        if (mirrorX) scaledI = -scaledI;
                        if (mirrorY) scaledJ = -scaledJ;

                        // 3. Rotate
                        let rotI = scaledI * Math.cos(rad) - scaledJ * Math.sin(rad);
                        let rotJ = scaledI * Math.sin(rad) + scaledJ * Math.cos(rad);

                        // 4. Output Rotation
                        if (rotate90) {
                            const tmp = rotI;
                            rotI = rotJ; // Y becomes X
                            rotJ = -tmp; // -X becomes Y
                        }

                        // If mirrored, the arc direction (G2 vs G3) reverses!
                        const isMirrored = (mirrorX ? 1 : 0) ^ (mirrorY ? 1 : 0);
                        if (isMirrored) {
                            if (/^G2(?:\s|$)/.test(transformedLine)) transformedLine = transformedLine.replace('G2', 'G3');
                            else if (/^G3(?:\s|$)/.test(transformedLine)) transformedLine = transformedLine.replace('G3', 'G2');
                        }

                        transformedLine = transformedLine
                            .replace(/I[-+]?[0-9]*\.?[0-9]+/i, `I${rotI.toFixed(3)}`)
                            .replace(/J[-+]?[0-9]*\.?[0-9]+/i, `J${rotJ.toFixed(3)}`);
                    }

                    outputLines.push(transformedLine);
                } else {
                    outputLines.push(line);
                }
            }
        }

        // Return to starting position
        if (startPos) {
            outputLines.push(`G0 X${startPos.x.toFixed(3)} Y${startPos.y.toFixed(3)}`);
        } else {
            outputLines.push('G0 X0 Y0');
        }
        return outputLines.join('\r\n') + '\r\n';
    };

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
                // Build the entire HPGL payload then bulk-send
                if (serial.onLog) serial.onLog('Building HPGL payload...', 'info');
                const payload = buildHPGLPayload(gcode.designs, rotate90, mirrorX, mirrorY);
                if (serial.onLog) serial.onLog(`Payload ready: ${payload.length} chars, sending to cutter...`, 'info');

                const success = await serial.sendBulk(payload, () => !isJobRunning);

                if (success) {
                    if (serial.onLog) serial.onLog('Job sent! Cutter is now running independently.', 'info');
                }
            } else {
                // Build the entire G-code payload then bulk-send
                if (serial.onLog) serial.onLog('Building G-code payload...', 'info');
                const payload = buildGCodePayload(gcode.designs, rotate90, mirrorX, mirrorY);
                if (serial.onLog) serial.onLog(`Payload ready: ${payload.length} chars, sending to cutter...`, 'info');

                const success = await serial.sendBulk(payload, () => !isJobRunning);

                if (success) {
                    if (serial.onLog) serial.onLog('Job sent! Cutter is now running independently.', 'info');
                }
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
