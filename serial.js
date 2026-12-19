/**
 * serial.js — Web Serial connection + job streaming.
 *
 * Improvements over the original driver:
 *  - chunks are split on command boundaries, so a pause/stop never lands in the
 *    middle of a "PD123,456;" command
 *  - pause really pauses and resume continues from where it stopped (the old
 *    Start-after-Pause re-sent the whole job from the beginning)
 *  - proper disconnect, and the UI is told when the cable is unplugged
 *  - optional "wait for ok" line-by-line streaming for GRBL-style G-code machines
 */

/**
 * Estimates how long the cutter takes to carry out a chunk of commands, so sending can be
 * paced to the machine instead of the wire. Tracks pen position across chunks.
 * Deliberately conservative-ish: per-command and blade up/down overheads are included.
 */
export function makeMotionModel(protocol, cutSpeed, travelSpeed) {
    let x = 0, y = 0, down = false, abs = true, dx0 = 0, dy0 = 0;
    const vc = Math.max(1, cutSpeed), vt = Math.max(vc, travelSpeed);
    // overheads: blade up/down, per command, and corners. A corner costs time in proportion to
    // how sharply the blade turns: smooth curves (many tiny, nearly straight steps) are almost
    // free, a full reversal costs CORNER seconds.
    const PEN = 0.1, CMD = 0.002, CORNER = 0.04;
    const move = (nx, ny, cutting) => {
        const ddx = nx - x, ddy = ny - y, len = Math.hypot(ddx, ddy);
        if (len < 1e-9) return 0;
        let t = len / (cutting ? vc : vt);
        if (cutting && (dx0 || dy0)) {
            const cos = Math.max(-1, Math.min(1, (ddx * dx0 + ddy * dy0) / len));
            t += CORNER * Math.acos(cos) / Math.PI;
        }
        dx0 = cutting ? ddx / len : 0; dy0 = cutting ? ddy / len : 0;
        x = nx; y = ny;
        return t;
    };
    if (protocol === 'hpgl') {
        return (chunk) => {
            let t = 0;
            for (const raw of chunk.split(/[;\n]+/)) {
                const c = raw.trim();
                if (c.length < 2) continue;
                const op = c.slice(0, 2).toUpperCase();
                t += CMD;
                if (op === 'PA') abs = true; else if (op === 'PR') abs = false;
                if (op === 'PU') { if (down) t += PEN; down = false; }
                else if (op === 'PD') { if (!down) t += PEN; down = true; }
                else if (op !== 'PA' && op !== 'PR') continue;
                const n = (c.slice(2).match(/[-+]?\d+(?:\.\d+)?/g) || []).map(Number);
                for (let k = 0; k + 1 < n.length; k += 2) {
                    t += move(abs ? n[k] / 40 : x + n[k] / 40, abs ? n[k + 1] / 40 : y + n[k + 1] / 40, down);
                }
            }
            return t;
        };
    }
    return (chunk) => {
        let t = 0;
        for (const raw of chunk.split('\n')) {
            const c = raw.replace(/;.*/, '').trim().toUpperCase();
            if (!c) continue;
            t += CMD;
            const g = c.match(/^G0*([0-3])\b/);
            const mx = c.match(/X([-+]?\d*\.?\d+)/), my = c.match(/Y([-+]?\d*\.?\d+)/);
            if (/^M[35]\b/.test(c) || /\bZ/.test(c)) t += PEN;
            if (g && (mx || my)) t += move(mx ? +mx[1] : x, my ? +my[1] : y, g[1] !== '0');
        }
        return t;
    };
}

export class SerialManager {
    constructor() {
        this.supported = typeof navigator !== 'undefined' && 'serial' in navigator;
        this.port = null;
        this.writer = null;
        this.reader = null;
        this.isConnected = false;
        this.lineEnding = '\r\n';
        this.chunkSize = 64;      // small, command-aligned chunks so pauses/XOFF take effect quickly
        this.baudRate = 9600;
        this.xoff = false;        // cutter asked us to stop sending (software flow control)
        this._xonWaiters = [];
        this._xoffSeen = false;
        this.listeners = {};
        this._rxBuf = '';
        this._okWaiters = [];
        this._job = null;
        if (this.supported) {
            navigator.serial.addEventListener('disconnect', (e) => {
                if (this.port && e.target === this.port) this._handleLost();
            });
        }
    }

    on(evt, fn) { (this.listeners[evt] ||= []).push(fn); }
    emit(evt, ...a) { (this.listeners[evt] || []).forEach(fn => fn(...a)); }
    log(msg, type = 'info', bytes) { this.emit('log', msg, type, bytes); }

    async connect({ baudRate = 9600, flowControl = 'hardware', dtr = true, rts = true } = {}) {
        // 'xonxoff' isn't a Web Serial mode: open without hardware flow control and handle
        // XON/XOFF ourselves (we honour XON/XOFF in every mode anyway).
        if (flowControl === 'xonxoff') flowControl = 'none';
        this.baudRate = baudRate;
        this.xoff = false;
        if (!this.supported) throw new Error('Web Serial is not supported in this browser');
        let port;
        try {
            port = await navigator.serial.requestPort();
        } catch (err) {
            if (err.name === 'NotFoundError') { this.log('No port selected.', 'warn'); return false; }
            throw err;
        }
        this.log(`Opening port at ${baudRate} baud…`);
        try {
            await port.open({ baudRate, dataBits: 8, stopBits: 1, parity: 'none', flowControl });
        } catch (err) {
            const msg = err.name === 'InvalidStateError' ? 'Port is already open (another tab or program is using it).' : err.message;
            this.log(`Connection failed: ${msg}`, 'error');
            throw new Error(msg);
        }
        this.port = port;
        this.writer = port.writable.getWriter();
        this.isConnected = true;
        try { await port.setSignals({ dataTerminalReady: dtr, requestToSend: rts }); } catch { /* not all adapters support it */ }
        this._readPromise = this._readLoop();
        const info = port.getInfo ? port.getInfo() : {};
        this.log(`Connected${info.usbVendorId ? ` (USB ${info.usbVendorId.toString(16)}:${(info.usbProductId || 0).toString(16)})` : ''}.`);
        this.emit('state', true);
        return true;
    }

    async _readLoop() {
        const decoder = new TextDecoder();
        while (this.port && this.port.readable && this.isConnected) {
            this.reader = this.port.readable.getReader();
            try {
                while (true) {
                    const { value, done } = await this.reader.read();
                    if (done) break;
                    // XON (0x11) / XOFF (0x13): the cutter's "go" / "stop, my buffer is full"
                    let other = [];
                    for (const b of value) {
                        if (b === 0x13) this._setXoff(true);
                        else if (b === 0x11) this._setXoff(false);
                        else other.push(b);
                    }
                    if (!other.length) continue;
                    const bytes = Uint8Array.from(other);
                    const text = decoder.decode(bytes, { stream: true });
                    // make other control characters visible instead of blank lines
                    const shown = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, c => `<0x${c.charCodeAt(0).toString(16).padStart(2, '0')}>`);
                    this.log(shown, 'received', bytes);
                    this._rxBuf += text;
                    let nl;
                    while ((nl = this._rxBuf.search(/[\r\n]/)) >= 0) {
                        const line = this._rxBuf.slice(0, nl).trim();
                        this._rxBuf = this._rxBuf.slice(nl + 1);
                        if (!line) continue;
                        if (/^ok\b/i.test(line) || /^error/i.test(line)) {
                            const w = this._okWaiters.shift();
                            if (w) w(line);
                        }
                    }
                }
            } catch (err) {
                if (this.isConnected) this.log(`Read error: ${err.message}`, 'error');
            } finally {
                try { this.reader.releaseLock(); } catch { }
                this.reader = null;
            }
        }
    }

    _handleLost() {
        if (!this.isConnected) return;
        this.isConnected = false;
        this.abort();
        this.log('Cutter disconnected (cable unplugged or powered off).', 'error');
        try { this.writer && this.writer.releaseLock(); } catch { }
        this.writer = null; this.port = null;
        this.emit('state', false);
    }

    async disconnect() {
        if (!this.port) return;
        this.abort();
        this.isConnected = false;
        try { if (this.reader) await this.reader.cancel(); } catch { }
        try { await this._readPromise; } catch { }
        try { if (this.writer) { await this.writer.close().catch(() => { }); this.writer.releaseLock(); } } catch { }
        try { await this.port.close(); } catch { }
        this.port = null; this.writer = null;
        this.log('Disconnected.');
        this.emit('state', false);
    }

    async setSignals(signals) {
        if (!this.port) return;
        try { await this.port.setSignals(signals); this.log(`Signals: ${JSON.stringify(signals)}`); }
        catch (err) { this.log(`Could not set signals: ${err.message}`, 'warn'); }
    }

    async writeRaw(str, logIt = true) {
        if (!this.isConnected || !this.writer) throw new Error('Not connected');
        const bytes = new TextEncoder().encode(str);
        await this.writer.write(bytes);
        if (logIt) this.log(str.trim(), 'sent', bytes);
    }

    sendLine(str) { return this.writeRaw(str + this.lineEnding); }

    _waitOk(timeoutMs = 30000) {
        return new Promise((resolve, reject) => {
            const t = setTimeout(() => {
                const i = this._okWaiters.indexOf(done);
                if (i >= 0) this._okWaiters.splice(i, 1);
                reject(new Error('Timed out waiting for "ok" from the machine'));
            }, timeoutMs);
            const done = (line) => { clearTimeout(t); resolve(line); };
            this._okWaiters.push(done);
        });
    }

    _setXoff(on) {
        if (on === this.xoff) { if (on) this._xoffCount = (this._xoffCount || 0) + 1; return; }
        this.xoff = on;
        if (on) {
            this._xoffCount = (this._xoffCount || 0) + 1;
            if (!this._xoffSeen) {
                this._xoffSeen = true;
                this.log('Cutter uses XON/XOFF flow control — sending now pauses whenever its buffer is full.', 'info');
            }
            this.emit('flow', true);
        } else {
            this._xonWaiters.splice(0).forEach(r => r());
            this.emit('flow', false);
        }
    }
    _waitXon() {
        if (!this.xoff) return Promise.resolve();
        return new Promise(r => this._xonWaiters.push(r));
    }

    get xoffCount() { return this._xoffCount || 0; }
    get busy() { return !!this._job; }
    get paused() { return !!(this._job && this._job.paused); }

    pause() { if (this._job && !this._job.paused) { this._job.paused = true; this.emit('pause', true); } }
    resume() {
        if (this._job && this._job.paused) {
            this._job.paused = false;
            const r = this._job.resumeFn; this._job.resumeFn = null;
            if (r) r();
            this.emit('pause', false);
        }
    }
    abort() {
        if (this._job) {
            this._job.aborted = true;
            const r = this._job.resumeFn; this._job.resumeFn = null;
            if (r) r();
        }
        this._okWaiters.splice(0).forEach(w => w('abort'));
        this._xonWaiters.splice(0).forEach(r => r());
    }

    /**
     * Stream a job.
     * @param text      full payload
     * @param o.protocol 'hpgl' | 'gcode'
     * @param o.waitOk  line-by-line with "ok" handshake (GRBL)
     * @param o.throttleMs delay between chunks (0 = none)
     * @param o.penUp / o.penDown commands to send on pause / resume (raw, newline added)
     * @param o.onProgress (fraction, sentBytes, totalBytes)
     * @returns 'done' | 'aborted'
     */
    async runJob(text, o = {}) {
        if (!this.isConnected) throw new Error('Not connected');
        if (this._job) throw new Error('A job is already running');
        const job = this._job = { paused: false, aborted: false, resumeFn: null };
        const enc = new TextEncoder();
        const total = enc.encode(text).byteLength;

        // command-aligned chunks
        const lines = text.split(/(?<=\n)/);
        const chunks = [];
        if (o.waitOk) chunks.push(...lines.filter(l => l.trim() && !l.trim().startsWith(';')));
        else {
            let buf = '';
            for (const l of lines) {
                if (buf.length + l.length > this.chunkSize && buf) { chunks.push(buf); buf = ''; }
                buf += l;
            }
            if (buf) chunks.push(buf);
        }
        const penIsDownAfter = (chunk, prev) => {
            let state = prev;
            if (o.protocol === 'hpgl') {
                const m = chunk.match(/P([UD])[^;]*;(?![\s\S]*P[UD])/);
                if (m) state = m[1] === 'D';
            } else {
                for (const ln of chunk.split('\n')) {
                    const t = ln.trim();
                    if (o.penDown && t === o.penDown.trim()) state = true;
                    else if (o.penUp && t === o.penUp.trim()) state = false;
                    else if (!o.penDown && /^G0\b/i.test(t)) state = false;
                    else if (!o.penDown && /^G[123]\b/i.test(t)) state = true;
                }
            }
            return state;
        };

        const mcYield = () => new Promise(r => { const mc = new MessageChannel(); mc.port1.onmessage = r; mc.port2.postMessage(null); });
        const sleep = (ms) => new Promise(r => setTimeout(r, ms));
        let sent = 0, penDown = false;
        const bytesPerMs = (this.baudRate || 9600) / 10 / 1000;    // 8N1 = 10 bits per byte
        const LEAD_MS = 60;                                           // how far ahead of the wire we may queue
        let lineFree = performance.now();
        this.xoff = false;
        const xoff0 = this.xoffCount;

        // Safe pacing: model when the cutter will have *executed* each chunk and never let more
        // than `bufferBytes` of not-yet-executed commands sit in its memory. This works even if
        // the cutter has no working flow control at all; XON/XOFF is still obeyed on top.
        const pacing = o.pacing && o.pacing.enabled && !o.waitOk ? o.pacing : null;
        const model = pacing ? makeMotionModel(o.protocol, pacing.cutSpeed, pacing.travelSpeed) : null;
        const inflight = []; let inflightBytes = 0, busyUntil = performance.now(), pacedWaits = 0;
        const drain = () => {
            const now = performance.now();
            while (inflight.length && inflight[0][0] <= now) inflightBytes -= inflight.shift()[1];
        };
        try {
            for (let i = 0; i < chunks.length; i++) {
                if (job.paused && !job.aborted) {
                    if (penDown) {
                        if (o.protocol === 'hpgl') await this.writeRaw('PU;\n', true);
                        else if (o.penUp) await this.writeRaw(o.penUp + this.lineEnding, true);
                    }
                    this.log('Paused — blade lifted. The cutter will finish what is already in its buffer.', 'warn');
                    await new Promise(r => { job.resumeFn = r; });
                    if (!job.aborted) {
                        this.log('Resuming…');
                        if (penDown && o.protocol !== 'hpgl' && o.penDown) await this.writeRaw(o.penDown + this.lineEnding, true);
                    }
                }
                if (job.aborted) return 'aborted';
                // software flow control: hold while the cutter says its buffer is full
                if (this.xoff) {
                    await this._waitXon();
                    if (job.aborted) return 'aborted';
                    lineFree = performance.now();
                }
                // pace to the serial line rate so only a little data sits in OS/adapter buffers;
                // otherwise an XOFF can't stop what is already queued and the cutter overflows
                const lead = performance.now() - (lineFree - LEAD_MS);
                if (lead < 0) await new Promise(r => setTimeout(r, -lead));
                if (this.xoff) { i--; continue; }
                const bytes = enc.encode(chunks[i]);
                if (pacing) {
                    // wait until the cutter has (by our estimate) worked through enough of its buffer
                    drain();
                    let waited = false;
                    while (inflight.length && inflightBytes + bytes.byteLength > pacing.bufferBytes) {
                        if (job.aborted || job.paused || this.xoff) break;
                        waited = true;
                        await sleep(Math.max(5, Math.min(250, inflight[0][0] - performance.now())));
                        drain();
                    }
                    if (waited) pacedWaits++;
                    if (job.aborted) return 'aborted';
                    if (job.paused || this.xoff) { i--; continue; }
                }
                await this.writer.write(bytes);
                const now = performance.now();
                lineFree = Math.max(lineFree, now) + bytes.byteLength / bytesPerMs;
                if (pacing) {
                    // the cutter can start these moves once they've arrived; it finishes them after
                    // everything before them. Slower-than-expected machines: raise `slow`.
                    const exec = model(chunks[i]) * 1000 * (pacing.slow || 1);
                    busyUntil = Math.max(busyUntil, lineFree) + exec;
                    inflight.push([busyUntil, bytes.byteLength]); inflightBytes += bytes.byteLength;
                }
                if (o.waitOk) {
                    const res = await this._waitOk();
                    if (res === 'abort') return 'aborted';
                    if (/^error/i.test(res)) this.log(`Machine reported ${res} on: ${chunks[i].trim()}`, 'error');
                }
                sent += bytes.byteLength;
                penDown = penIsDownAfter(chunks[i], penDown);
                o.onProgress && o.onProgress(sent / total, sent, total);
                if (o.throttleMs > 0) await new Promise(r => setTimeout(r, o.throttleMs));
                else await mcYield(); // not throttled in background tabs, unlike setTimeout(0)
            }
            if (!job.aborted) {
                const x = this.xoffCount - xoff0;
                this.log(`Flow: ${x ? `cutter sent ${x} XOFF (buffer-full) signal${x === 1 ? '' : 's'}` : 'cutter sent no XON/XOFF signals'}` +
                    (pacing ? `; safe pacing held back ${pacedWaits} time${pacedWaits === 1 ? '' : 's'} (buffer ${pacing.bufferBytes} B, paced for ${Math.round(pacing.cutSpeed / (pacing.slow || 1))} mm/s with safety margin).` : '; safe pacing is off.'), 'info');
            }
            return job.aborted ? 'aborted' : 'done';
        } finally {
            this._job = null;
            this.emit('pause', false);
        }
    }
}
