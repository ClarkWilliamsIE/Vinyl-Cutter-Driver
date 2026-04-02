
export class HPGLConverter {
    constructor(options = {}) {
        this.scale = options.scale || 40; // Default HPGL units are 40 per mm
    }

    // G-code lines to HPGL
    convert(gcodeLines, options = {}) {
        const {
            designScale = 1.0,
            designX = 0,
            designY = 0,
            designMinX = 0,
            designMinY = 0
        } = options;

        const hpgl = [];
        hpgl.push('IN;\n'); // Initialize
        hpgl.push('PU;\n'); // Ensure pen up
        hpgl.push('SP1;\n'); // Select Pen 1

        const coordRegex = /([XY])([-+]?[0-9]*\.?[0-9]+)/gi;
        let curX = 0;
        let curY = 0;
        let lastG = 'G0';
        let lastHpglX = null;
        let lastHpglY = null;
        let initialPos = null;

        gcodeLines.forEach(line => {
            const upLine = line.trim().toUpperCase();
            const gMatch = upLine.match(/^(G[0-3])(?:\s|$)/);
            if (gMatch) lastG = gMatch[1];

            const isMove = /^(G[0-3])(?:\s|$)/.test(upLine);
            const hasX = /X([-+]?[0-9]*\.?[0-9]+)/i.test(line);
            const hasY = /Y([-+]?[0-9]*\.?[0-9]+)/i.test(line);

            if (isMove || hasX || hasY) {
                let match;
                coordRegex.lastIndex = 0;
                while ((match = coordRegex.exec(line)) !== null) {
                    const axis = match[1].toUpperCase();
                    const val = parseFloat(match[2]);
                    if (axis === 'X') curX = val;
                    else curY = val;
                }

                // Transform current modal state
                const tx = designX + (curX - designMinX) * designScale;
                const ty = designY + (curY - designMinY) * designScale;
                const hX = Math.round(tx * this.scale);
                const hY = Math.round(ty * this.scale);

                if (initialPos === null) initialPos = { x: hX, y: hY };
                if (hX === lastHpglX && hY === lastHpglY) return;

                const cmd = (lastG === 'G0') ? 'PU' : 'PD';
                hpgl.push(`${cmd}${hX},${hY};\n`);

                lastHpglX = hX;
                lastHpglY = hY;
            }
        });

        if (initialPos !== null) {
            hpgl.push('PU;\n');
            hpgl.push(`PU${initialPos.x},${initialPos.y};\n`); // Return home
        } else {
            hpgl.push('PU;\n');
            hpgl.push('PU0,0;\n');
        }
        return hpgl;
    }

    getCircle(cx, cy, r) {
        const hpgl = ['IN;', 'SP1;'];
        const steps = 72;
        for (let i = 0; i <= steps; i++) {
            const angle = (i / steps) * Math.PI * 2;
            const x = Math.round((cx + r * Math.cos(angle)) * this.scale);
            const y = Math.round((cy + r * Math.sin(angle)) * this.scale);
            hpgl.push(`${i === 0 ? 'PU' : 'PD'}${x},${y};`);
        }
        return hpgl;
    }
}
