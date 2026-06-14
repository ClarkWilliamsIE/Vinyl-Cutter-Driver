
export class SVGToGCode {
    constructor(options = {}) {
        this.scale = options.scale || 1.0;
        this.unitScale = 1.0; // default px
        this.flatness = options.flatness || 0.02; // mm tolerance for adaptive subdivision (smooth enough for cutters, 0.01 creates too many segments)
    }

    // Non-visual SVG containers and elements whose children should be ignored
    static NON_VISUAL_TAGS = new Set([
        'defs', 'clippath', 'clippath', 'mask', 'symbol', 'metadata',
        'title', 'desc', 'pattern', 'filter',
        'lineargradient', 'radialgradient', 'marker',
        'style', 'script', 'font', 'font-face', 'image'
    ]);

    /**
     * Check if an element is inside a non-visual container
     */
    isVisible(el) {
        // Check display/visibility styles
        const style = el.getAttribute('style') || '';
        if (/display\s*:\s*none/i.test(style)) return false;
        if (/visibility\s*:\s*hidden/i.test(style)) return false;
        if (el.getAttribute('display') === 'none') return false;
        if (el.getAttribute('visibility') === 'hidden') return false;

        // Walking up the tree to check for non-visual ancestors
        let parent = el.parentElement;
        while (parent) {
            const tag = parent.tagName.toLowerCase();
            if (SVGToGCode.NON_VISUAL_TAGS.has(tag)) return false;
            // Also check parent display/visibility
            const pStyle = parent.getAttribute('style') || '';
            if (/display\s*:\s*none/i.test(pStyle)) return false;
            if (parent.getAttribute('display') === 'none') return false;
            if (parent.getAttribute('opacity') === '0') return false;
            if (/opacity\s*:\s*0/i.test(pStyle)) return false;
            parent = parent.parentElement;
        }

        // Check for opacity 0 on element itself
        const elOpacity = el.getAttribute('opacity');
        if (elOpacity === '0') return false;
        if (/opacity\s*:\s*0/i.test(style)) return false;

        // Check for fill="none" and stroke="none" (effectively invisible)
        // Only if it's a shape/path, not a group
        const tag = el.tagName.toLowerCase();
        if (tag !== 'g') {
            const fill = (el.getAttribute('fill') || '').toLowerCase();
            const stroke = (el.getAttribute('stroke') || '').toLowerCase();
            // In SVG, if neither fill nor stroke are defined, it defaults to black fill.
            // If they are explicitly 'none', then it's invisible unless it has a class/style.
            const hasFill = fill && fill !== 'none';
            const hasStroke = stroke && stroke !== 'none';
            const hasStyle = el.getAttribute('style') || el.getAttribute('class');

            if (el.getAttribute('fill') === 'none' && el.getAttribute('stroke') === 'none' && !hasStyle) {
                return false;
            }
        }

        return true;
    }

    standardizeColor(colorStr) {
        if (!colorStr) return null;
        const lower = colorStr.toLowerCase().trim();
        if (lower === 'none' || lower === 'transparent') return null;

        if (!this.colorCache) this.colorCache = new Map();
        if (this.colorCache.has(lower)) return this.colorCache.get(lower);

        let result = lower;

        if (/^#[0-9a-f]{3,8}$/.test(lower)) {
            // Expand shorthand #rgb -> #rrggbb
            if (lower.length === 4) {
                result = '#' + lower[1] + lower[1] + lower[2] + lower[2] + lower[3] + lower[3];
            } else {
                result = lower.substring(0, 7);
            }
        } else {
            const rgbMatch = lower.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
            if (rgbMatch) {
                const toH = n => parseInt(n).toString(16).padStart(2, '0');
                result = `#${toH(rgbMatch[1])}${toH(rgbMatch[2])}${toH(rgbMatch[3])}`;
            } else {
                const hslMatch = lower.match(/^hsla?\(\s*([\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%/);
                if (hslMatch) {
                    const h = parseFloat(hslMatch[1]) / 360;
                    const s = parseFloat(hslMatch[2]) / 100;
                    const l = parseFloat(hslMatch[3]) / 100;
                    let r, g, b;
                    if (s === 0) {
                        r = g = b = l;
                    } else {
                        const hue2rgb = (p, q, t) => {
                            if (t < 0) t += 1; if (t > 1) t -= 1;
                            if (t < 1/6) return p + (q - p) * 6 * t;
                            if (t < 1/2) return q;
                            if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
                            return p;
                        };
                        const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
                        const p = 2 * l - q;
                        r = hue2rgb(p, q, h + 1/3);
                        g = hue2rgb(p, q, h);
                        b = hue2rgb(p, q, h - 1/3);
                    }
                    const toH = x => Math.round(x * 255).toString(16).padStart(2, '0');
                    result = `#${toH(r)}${toH(g)}${toH(b)}`;
                } else {
                    result = SVGToGCode.COLOR_NAMES[lower] || lower;
                }
            }
        }

        this.colorCache.set(lower, result);
        return result;
    }

    static COLOR_NAMES = {
        'black':'#000000','white':'#ffffff','red':'#ff0000','green':'#008000',
        'blue':'#0000ff','yellow':'#ffff00','cyan':'#00ffff','magenta':'#ff00ff',
        'orange':'#ffa500','purple':'#800080','pink':'#ffc0cb','gray':'#808080',
        'grey':'#808080','silver':'#c0c0c0','gold':'#ffd700','brown':'#a52a2a',
        'navy':'#000080','teal':'#008080','lime':'#00ff00','maroon':'#800000',
        'olive':'#808000','coral':'#ff7f50','salmon':'#fa8072','violet':'#ee82ee',
        'indigo':'#4b0082','turquoise':'#40e0d0','tan':'#d2b48c','khaki':'#f0e68c',
        'crimson':'#dc143c','lavender':'#e6e6fa','beige':'#f5f5dc','ivory':'#fffff0',
        'aqua':'#00ffff','fuchsia':'#ff00ff','chartreuse':'#7fff00','peru':'#cd853f',
    };

    resolveColor(el) {
        let current = el;
        while (current && current.tagName && current.tagName.toLowerCase() !== 'svg') {
            const style = current.getAttribute('style') || '';
            const strokeMatch = style.match(/stroke\s*:\s*([^;]+)/i);
            if (strokeMatch && strokeMatch[1].trim() !== 'none') return this.standardizeColor(strokeMatch[1].trim());
            
            const strokeAttr = current.getAttribute('stroke');
            if (strokeAttr && strokeAttr !== 'none') return this.standardizeColor(strokeAttr);

            const fillMatch = style.match(/fill\s*:\s*([^;]+)/i);
            if (fillMatch && fillMatch[1].trim() !== 'none') return this.standardizeColor(fillMatch[1].trim());

            const fillAttr = current.getAttribute('fill');
            if (fillAttr && fillAttr !== 'none') return this.standardizeColor(fillAttr);
            
            current = current.parentElement;
        }
        return '#000000';
    }

    parseTransform(transformStr) {
        if (!transformStr) return null;
        const transforms = [];
        const regex = /([a-z]+)\(([^)]+)\)/gi;
        let match;
        while ((match = regex.exec(transformStr)) !== null) {
            const type = match[1].toLowerCase();
            const args = match[2].trim().split(/[\s,]+/).map(parseFloat);
            transforms.push({ type, args });
        }
        return transforms;
    }

    applyTransforms(x, y, stack) {
        let tx = x, ty = y;
        // Apply stack in reverse (leaf to root)
        for (let i = stack.length - 1; i >= 0; i--) {
            const transforms = stack[i];
            if (!transforms) continue;
            // Apply each transform in that element's attribute in reverse order
            for (let j = transforms.length - 1; j >= 0; j--) {
                const { type, args } = transforms[j];
                switch (type) {
                    case 'translate':
                        tx += args[0] || 0;
                        ty += (args[1] !== undefined ? args[1] : 0);
                        break;
                    case 'scale':
                        tx *= args[0] || 1;
                        ty *= (args[1] !== undefined ? args[1] : args[0] || 1);
                        break;
                    case 'rotate':
                        const angle = (args[0] || 0) * Math.PI / 180;
                        const cx = args[1] || 0;
                        const cy = args[2] || 0;
                        const rx = tx - cx;
                        const ry = ty - cy;
                        tx = rx * Math.cos(angle) - ry * Math.sin(angle) + cx;
                        ty = rx * Math.sin(angle) + ry * Math.cos(angle) + cy;
                        break;
                    case 'matrix':
                        if (args.length === 6) {
                            const [a, b, c, d, e, f] = args;
                            const nx = a * tx + c * ty + e;
                            const ny = b * tx + d * ty + f;
                            tx = nx; ty = ny;
                        }
                        break;
                }
            }
        }
        return { x: tx, y: ty };
    }

    getEffectiveScale(stack, viewScale) {
        const p0 = this.applyTransforms(0, 0, stack);
        const p1 = this.applyTransforms(1, 0, stack);
        const dx = (p1.x - p0.x) * viewScale;
        const dy = (p1.y - p0.y) * viewScale;
        return Math.sqrt(dx * dx + dy * dy);
    }

    convert(svgContent) {
        const parser = new DOMParser();
        const svgDoc = parser.parseFromString(svgContent, 'image/svg+xml');
        const svgEl = svgDoc.documentElement;
        const gcode = [];

        gcode.push('G21 ; Units in mm');
        gcode.push('G90 ; Absolute positioning');

        // Handle viewBox scaling and units
        const viewBoxAttr = svgEl.getAttribute('viewBox');
        let viewScale = 1.0;

        const parseUnit = (val) => {
            if (!val) return null;
            const match = val.match(/^([0-9.]+)([a-z%]*)$/i);
            if (!match) return parseFloat(val);
            const num = parseFloat(match[1]);
            const unit = match[2].toLowerCase();
            switch (unit) {
                case 'mm': return num;
                case 'cm': return num * 10;
                case 'in': return num * 25.4;
                case 'pt': return num * 25.4 / 72;
                case 'pc': return num * 25.4 / 6;
                case 'px':
                default: return num;
            }
        };

        const widthAttr = parseUnit(svgEl.getAttribute('width'));
        const heightAttr = parseUnit(svgEl.getAttribute('height'));

        if (viewBoxAttr) {
            const vb = viewBoxAttr.split(/[\s,]+/).map(parseFloat);
            if (vb.length === 4 && vb[2] > 0) {
                const targetW = widthAttr || vb[2];
                viewScale = targetW / vb[2];
            }
        }

        let lastColor = null;

        const processElement = (el, transformStack) => {
            if (!this.isVisible(el)) return;

            const currentTransform = this.parseTransform(el.getAttribute('transform'));
            const newStack = currentTransform ? [...transformStack, currentTransform] : transformStack;

            const tag = el.tagName.toLowerCase();
            if (tag === 'g') {
                for (const child of el.children) {
                    processElement(child, newStack);
                }
                return; // G tags don't draw directly
            }
            
            // For drawn elements, resolve color and emit if changed
            const shapeColor = this.resolveColor(el);
            if (shapeColor && shapeColor !== lastColor) {
                gcode.push(`; COLOR: ${shapeColor}`);
                lastColor = shapeColor;
            }

            if (tag === 'path') {
                const d = el.getAttribute('d');
                if (d) {
                    const commands = this.parsePathData(d);
                    const rawLines = this.commandsToGCode(commands, newStack, viewScale);
                    gcode.push(...rawLines);
                }
            } else if (tag === 'rect') {
                const x = parseFloat(el.getAttribute('x') || 0);
                const y = parseFloat(el.getAttribute('y') || 0);
                const w = parseFloat(el.getAttribute('width') || 0);
                const h = parseFloat(el.getAttribute('height') || 0);
                if (w > 0 && h > 0) {
                    const p1 = this.applyTransforms(x, y, newStack);
                    const p2 = this.applyTransforms(x + w, y, newStack);
                    const p3 = this.applyTransforms(x + w, y + h, newStack);
                    const p4 = this.applyTransforms(x, y + h, newStack);
                    gcode.push(
                        `G0 X${(p1.x * viewScale).toFixed(5)} Y${(p1.y * viewScale).toFixed(5)}`,
                        `G1 X${(p2.x * viewScale).toFixed(5)} Y${(p2.y * viewScale).toFixed(5)}`,
                        `G1 X${(p3.x * viewScale).toFixed(5)} Y${(p3.y * viewScale).toFixed(5)}`,
                        `G1 X${(p4.x * viewScale).toFixed(5)} Y${(p4.y * viewScale).toFixed(5)}`,
                        `G1 X${(p1.x * viewScale).toFixed(5)} Y${(p1.y * viewScale).toFixed(5)}`
                    );
                }
            } else if (tag === 'circle' || tag === 'ellipse') {
                const cx = parseFloat(el.getAttribute('cx') || 0);
                const cy = parseFloat(el.getAttribute('cy') || 0);
                const rx = parseFloat(el.getAttribute('rx') || el.getAttribute('r') || 0);
                const ry = parseFloat(el.getAttribute('ry') || el.getAttribute('r') || 0);
                if (rx > 0 && ry > 0) {
                    this.linearizeEllipse(cx, cy, rx, ry, gcode, newStack, viewScale);
                }
            } else if (tag === 'line') {
                const x1 = parseFloat(el.getAttribute('x1') || 0);
                const y1 = parseFloat(el.getAttribute('y1') || 0);
                const x2 = parseFloat(el.getAttribute('x2') || 0);
                const y2 = parseFloat(el.getAttribute('y2') || 0);
                const p1 = this.applyTransforms(x1, y1, newStack);
                const p2 = this.applyTransforms(x2, y2, newStack);
                gcode.push(
                    `G0 X${(p1.x * viewScale).toFixed(5)} Y${(p1.y * viewScale).toFixed(5)}`,
                    `G1 X${(p2.x * viewScale).toFixed(5)} Y${(p2.y * viewScale).toFixed(5)}`
                );
            } else if (tag === 'polyline' || tag === 'polygon') {
                const pointsStr = el.getAttribute('points');
                if (pointsStr) {
                    const isClosed = tag === 'polygon';
                    this.linearizePoints(pointsStr, isClosed, gcode, newStack, viewScale);
                }
            }
        };

        for (const child of svgEl.children) {
            processElement(child, []);
        }

        console.log(`[SVGToGCode] Parsing complete. Generated ${gcode.length} commands.`);

        if (gcode.length > 0) {
            console.log(`[SVGToGCode] First 10 commands:`, gcode.slice(0, 10));
        }

        return gcode;
    }

    linearizePoints(pointsStr, isClosed, gcode, stack, scale) {
        const points = pointsStr.trim().split(/[\s,]+/).map(parseFloat);
        if (points.length < 4) return;

        for (let i = 0; i < points.length; i += 2) {
            const x = points[i];
            const y = points[i + 1];
            if (isNaN(x) || isNaN(y)) continue;
            const p = this.applyTransforms(x, y, stack);
            gcode.push(`${i === 0 ? 'G0' : 'G1'} X${(p.x * scale).toFixed(5)} Y${(p.y * scale).toFixed(5)}`);
        }
        if (isClosed) {
            const p0 = this.applyTransforms(points[0], points[1], stack);
            gcode.push(`G1 X${(p0.x * scale).toFixed(5)} Y${(p0.y * scale).toFixed(5)}`);
        }
    }

    linearizeEllipse(cx, cy, rx, ry, gcode, stack, scale) {
        // If rx != ry, it's a true ellipse, which G-code G2/G3 arcs cannot represent (they only do circles)
        // Check if it's a perfect circle (within rounding error)
        if (Math.abs(rx - ry) > 0.001) {
            // It's an ellipse, we MUST linearize it into G1s
            const steps = 360;
            for (let i = 0; i <= steps; i++) {
                const angle = (i / steps) * Math.PI * 2;
                const x = cx + rx * Math.cos(angle);
                const y = cy + ry * Math.sin(angle);
                const p = this.applyTransforms(x, y, stack);
                gcode.push(`${i === 0 ? 'G0' : 'G1'} X${(p.x * scale).toFixed(5)} Y${(p.y * scale).toFixed(5)}`);
            }
        } else {
            // It's a perfect circle! We can use G2/G3 true arcs
            // G-code arcs cannot do a full 360 circle in one command safely on all interpreters,
            // so we split it into two 180-degree arcs.
            const r = rx;

            // Start point (right edge)
            const pStart = this.applyTransforms(cx + r, cy, stack);
            gcode.push(`G0 X${(pStart.x * scale).toFixed(5)} Y${(pStart.y * scale).toFixed(5)}`);

            // Mid point (left edge)
            const pMid = this.applyTransforms(cx - r, cy, stack);

            // To output an Arc, we need the I,J offsets.
            // I,J is the distance FROM the start point TO the center.
            // Since we applied transforms, we must transform the center as well to get the correct I,J.
            const pCenter = this.applyTransforms(cx, cy, stack);

            // Arc 1: Right to Left (Clockwise G2)
            let i1 = pCenter.x - pStart.x;
            let j1 = pCenter.y - pStart.y;
            gcode.push(`G2 X${(pMid.x * scale).toFixed(5)} Y${(pMid.y * scale).toFixed(5)} I${(i1 * scale).toFixed(5)} J${(j1 * scale).toFixed(5)}`);

            // Arc 2: Left back to Right (Clockwise G2)
            let i2 = pCenter.x - pMid.x;
            let j2 = pCenter.y - pMid.y;
            gcode.push(`G2 X${(pStart.x * scale).toFixed(5)} Y${(pStart.y * scale).toFixed(5)} I${(i2 * scale).toFixed(5)} J${(j2 * scale).toFixed(5)}`);
        }
    }

    parsePathData(d) {
        // Robust path data parser - preserves command case for relative/absolute distinction
        const commands = [];
        const regex = /([MLHVCSQTAZmlhvcsqtaz])([^MLHVCSQTAZmlhvcsqtaz]*)/g;
        let match;
        while ((match = regex.exec(d)) !== null) {
            const type = match[1]; // Preserving case
            const args = match[2].trim().split(/[\s,]+/).map(parseFloat).filter(n => !isNaN(n));
            commands.push({ type, args });
        }
        return commands;
    }

    commandsToGCode(commands, stack, scale) {
        const lines = [];
        let curX = 0, curY = 0;
        let startX = 0, startY = 0;
        let lastCp2X = 0, lastCp2Y = 0; // For S/T smooth curves
        let lastCmd = '';

        const effectiveScale = this.getEffectiveScale(stack, scale);

        const addGCode = (cmd, x, y) => {
            const p = this.applyTransforms(x, y, stack);
            lines.push(`${cmd} X${(p.x * scale).toFixed(5)} Y${(p.y * scale).toFixed(5)}`);
        };

        commands.forEach(cmd => {
            const type = cmd.type;
            const isRelative = type === type.toLowerCase();
            const cmdUpper = type.toUpperCase();
            const args = cmd.args;

            switch (cmdUpper) {
                case 'M':
                    for (let i = 0; i < args.length; i += 2) {
                        const nx = isRelative ? curX + args[i] : args[i];
                        const ny = isRelative ? curY + args[i + 1] : args[i + 1];
                        curX = nx; curY = ny;
                        if (i === 0) {
                            startX = curX; startY = curY;
                            addGCode('G0', curX, curY);
                        } else {
                            // Subsequent M coords are implicit L commands per SVG spec
                            addGCode('G1', curX, curY);
                        }
                    }
                    lastCp2X = curX; lastCp2Y = curY;
                    break;
                case 'L':
                    for (let i = 0; i < args.length; i += 2) {
                        const nx = isRelative ? curX + args[i] : args[i];
                        const ny = isRelative ? curY + args[i + 1] : args[i + 1];
                        curX = nx; curY = ny;
                        addGCode('G1', curX, curY);
                    }
                    lastCp2X = curX; lastCp2Y = curY;
                    break;
                case 'H':
                    args.forEach(val => {
                        curX = isRelative ? curX + val : val;
                        addGCode('G1', curX, curY);
                    });
                    lastCp2X = curX; lastCp2Y = curY;
                    break;
                case 'V':
                    args.forEach(val => {
                        curY = isRelative ? curY + val : val;
                        addGCode('G1', curX, curY);
                    });
                    lastCp2X = curX; lastCp2Y = curY;
                    break;
                case 'C': // Cubic Bezier: x1 y1, x2 y2, x y
                    for (let i = 0; i < args.length; i += 6) {
                        const x1 = isRelative ? curX + args[i] : args[i];
                        const y1 = isRelative ? curY + args[i + 1] : args[i + 1];
                        const x2 = isRelative ? curX + args[i + 2] : args[i + 2];
                        const y2 = isRelative ? curY + args[i + 3] : args[i + 3];
                        const x = isRelative ? curX + args[i + 4] : args[i + 4];
                        const y = isRelative ? curY + args[i + 5] : args[i + 5];
                        this.linearizeCubicAdaptive(curX, curY, x1, y1, x2, y2, x, y, (px, py) => addGCode('G1', px, py), 0, effectiveScale);
                        lastCp2X = x2; lastCp2Y = y2;
                        curX = x; curY = y;
                    }
                    break;
                case 'S': // Smooth cubic: x2 y2, x y (cp1 is reflection of previous cp2)
                    for (let i = 0; i < args.length; i += 4) {
                        // Reflect previous control point
                        let x1, y1;
                        if (lastCmd === 'C' || lastCmd === 'S') {
                            x1 = 2 * curX - lastCp2X;
                            y1 = 2 * curY - lastCp2Y;
                        } else {
                            x1 = curX;
                            y1 = curY;
                        }
                        const x2 = isRelative ? curX + args[i] : args[i];
                        const y2 = isRelative ? curY + args[i + 1] : args[i + 1];
                        const x = isRelative ? curX + args[i + 2] : args[i + 2];
                        const y = isRelative ? curY + args[i + 3] : args[i + 3];
                        this.linearizeCubicAdaptive(curX, curY, x1, y1, x2, y2, x, y, (px, py) => addGCode('G1', px, py), 0, effectiveScale);
                        lastCp2X = x2; lastCp2Y = y2;
                        curX = x; curY = y;
                    }
                    break;
                case 'Q': // Quadratic Bezier: x1 y1, x y
                    for (let i = 0; i < args.length; i += 4) {
                        const x1 = isRelative ? curX + args[i] : args[i];
                        const y1 = isRelative ? curY + args[i + 1] : args[i + 1];
                        const x = isRelative ? curX + args[i + 2] : args[i + 2];
                        const y = isRelative ? curY + args[i + 3] : args[i + 3];
                        this.linearizeQuadraticAdaptive(curX, curY, x1, y1, x, y, (px, py) => addGCode('G1', px, py), 0, effectiveScale);
                        lastCp2X = x1; lastCp2Y = y1;
                        curX = x; curY = y;
                    }
                    break;
                case 'T': // Smooth quadratic: x y (cp is reflection of previous cp)
                    for (let i = 0; i < args.length; i += 2) {
                        let x1, y1;
                        if (lastCmd === 'Q' || lastCmd === 'T') {
                            x1 = 2 * curX - lastCp2X;
                            y1 = 2 * curY - lastCp2Y;
                        } else {
                            x1 = curX;
                            y1 = curY;
                        }
                        const x = isRelative ? curX + args[i] : args[i];
                        const y = isRelative ? curY + args[i + 1] : args[i + 1];
                        this.linearizeQuadraticAdaptive(curX, curY, x1, y1, x, y, (px, py) => addGCode('G1', px, py), 0, effectiveScale);
                        lastCp2X = x1; lastCp2Y = y1;
                        curX = x; curY = y;
                    }
                    break;
                case 'A': // Arc: rx ry x-rotation large-arc sweep x y
                    for (let i = 0; i < args.length; i += 7) {
                        const rx = args[i];
                        const ry = args[i + 1];
                        const xRot = args[i + 2];
                        const largeArc = args[i + 3];
                        const sweep = args[i + 4];
                        const x = isRelative ? curX + args[i + 5] : args[i + 5];
                        const y = isRelative ? curY + args[i + 6] : args[i + 6];

                        // Pass addGCode as before, but also pass a new callback for true arcs
                        this.linearizeArc(curX, curY, rx, ry, xRot, largeArc, sweep, x, y,
                            (px, py) => addGCode('G1', px, py),
                            (px, py, cx, cy, sweepCCW) => {
                                const p = this.applyTransforms(px, py, stack);
                                const center = this.applyTransforms(cx, cy, stack);
                                const iOffset = center.x - this.applyTransforms(curX, curY, stack).x;
                                const jOffset = center.y - this.applyTransforms(curX, curY, stack).y;
                                const cmd = sweepCCW ? 'G3' : 'G2';
                                lines.push(`${cmd} X${(p.x * scale).toFixed(5)} Y${(p.y * scale).toFixed(5)} I${(iOffset * scale).toFixed(5)} J${(jOffset * scale).toFixed(5)}`);
                            }
                        );
                        curX = x; curY = y;
                    }
                    lastCp2X = curX; lastCp2Y = curY;
                    break;
                case 'Z':
                    curX = startX; curY = startY;
                    addGCode('G1', curX, curY);
                    lastCp2X = curX; lastCp2Y = curY;
                    break;
            }
            lastCmd = cmdUpper;
        });

        return lines;
    }

    linearizeCubicAdaptive(x0, y0, x1, y1, x2, y2, x3, y3, addPoint, depth = 0, scale = 1.0) {
        // Flatness check: measure max distance of control points from chord
        const dx = x3 - x0;
        const dy = y3 - y0;
        const chordLenSq = dx * dx + dy * dy;

        if (chordLenSq < 1e-10) {
            // Degenerate case: start and end are basically the same point
            addPoint(x3, y3);
            return;
        }

        // Distance of control points from the chord line
        const d1 = Math.abs((x1 - x0) * dy - (y1 - y0) * dx);
        const d2 = Math.abs((x2 - x0) * dy - (y2 - y0) * dx);
        const maxDist = (d1 + d2) / Math.sqrt(chordLenSq);

        // Scale-compensated flatness check
        if (maxDist * scale <= this.flatness || depth > 12) {
            // Flat enough or max recursion depth
            addPoint(x3, y3);
            return;
        }

        // de Casteljau split at t = 0.5
        const mx01 = (x0 + x1) / 2, my01 = (y0 + y1) / 2;
        const mx12 = (x1 + x2) / 2, my12 = (y1 + y2) / 2;
        const mx23 = (x2 + x3) / 2, my23 = (y2 + y3) / 2;
        const mx012 = (mx01 + mx12) / 2, my012 = (my01 + my12) / 2;
        const mx123 = (mx12 + mx23) / 2, my123 = (my12 + my23) / 2;
        const mx0123 = (mx012 + mx123) / 2, my0123 = (my012 + my123) / 2;

        this.linearizeCubicAdaptive(x0, y0, mx01, my01, mx012, my012, mx0123, my0123, addPoint, depth + 1, scale);
        this.linearizeCubicAdaptive(mx0123, my0123, mx123, my123, mx23, my23, x3, y3, addPoint, depth + 1, scale);
    }

    /**
     * Adaptive quadratic Bézier subdivision.
     */
    linearizeQuadraticAdaptive(x0, y0, x1, y1, x2, y2, addPoint, depth = 0, scale = 1.0) {
        // Flatness check
        const dx = x2 - x0;
        const dy = y2 - y0;
        const chordLenSq = dx * dx + dy * dy;

        if (chordLenSq < 1e-10) {
            addPoint(x2, y2);
            return;
        }

        const d = Math.abs((x1 - x0) * dy - (y1 - y0) * dx) / Math.sqrt(chordLenSq);

        // Scale-compensated flatness check
        if (d * scale <= this.flatness || depth > 12) {
            addPoint(x2, y2);
            return;
        }

        // de Casteljau split at t = 0.5
        const mx01 = (x0 + x1) / 2, my01 = (y0 + y1) / 2;
        const mx12 = (x1 + x2) / 2, my12 = (y1 + y2) / 2;
        const mx012 = (mx01 + mx12) / 2, my012 = (my01 + my12) / 2;

        this.linearizeQuadraticAdaptive(x0, y0, mx01, my01, mx012, my012, addPoint, depth + 1, scale);
        this.linearizeQuadraticAdaptive(mx012, my012, mx12, my12, x2, y2, addPoint, depth + 1, scale);
    }

    /**
     * Linearize an SVG arc (A command) by converting to cubic Bézier approximations.
     * Uses the standard SVG arc-to-center parameterization.
     */
    linearizeArc(x0, y0, rx, ry, xRotDeg, largeArcFlag, sweepFlag, x, y, addPoint) {
        // Handle degenerate cases
        if (rx === 0 || ry === 0 || (x0 === x && y0 === y)) {
            addPoint(x, y);
            return;
        }

        rx = Math.abs(rx);
        ry = Math.abs(ry);
        const xRot = (xRotDeg * Math.PI) / 180;
        const cosRot = Math.cos(xRot);
        const sinRot = Math.sin(xRot);

        // Step 1: Compute (x1', y1') - transformed midpoint
        const dx2 = (x0 - x) / 2;
        const dy2 = (y0 - y) / 2;
        const x1p = cosRot * dx2 + sinRot * dy2;
        const y1p = -sinRot * dx2 + cosRot * dy2;

        // Step 2: Compute (cx', cy') - transformed center
        let rxSq = rx * rx, rySq = ry * ry;
        const x1pSq = x1p * x1p, y1pSq = y1p * y1p;

        // Ensure radii are large enough
        let lambda = x1pSq / rxSq + y1pSq / rySq;
        if (lambda > 1) {
            const sqrtLambda = Math.sqrt(lambda);
            rx *= sqrtLambda;
            ry *= sqrtLambda;
            rxSq = rx * rx;
            rySq = ry * ry;
        }

        let sq = (rxSq * rySq - rxSq * y1pSq - rySq * x1pSq) / (rxSq * y1pSq + rySq * x1pSq);
        if (sq < 0) sq = 0;
        let coef = Math.sqrt(sq);
        if (largeArcFlag === sweepFlag) coef = -coef;

        const cxp = coef * (rx * y1p) / ry;
        const cyp = coef * -(ry * x1p) / rx;

        // Step 3: Compute center (cx, cy)
        const cx = cosRot * cxp - sinRot * cyp + (x0 + x) / 2;
        const cy = sinRot * cxp + cosRot * cyp + (y0 + y) / 2;

        // Step 4: Compute angles
        const vectorAngle = (ux, uy, vx, vy) => {
            const sign = (ux * vy - uy * vx < 0) ? -1 : 1;
            let dotVal = ux * vx + uy * vy;
            const lenProduct = Math.sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy));
            if (lenProduct === 0) return 0;
            dotVal = Math.max(-1, Math.min(1, dotVal / lenProduct));
            return sign * Math.acos(dotVal);
        };

        const theta1 = vectorAngle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
        let dTheta = vectorAngle(
            (x1p - cxp) / rx, (y1p - cyp) / ry,
            (-x1p - cxp) / rx, (-y1p - cyp) / ry
        );

        if (sweepFlag === 0 && dTheta > 0) dTheta -= Math.PI * 2;
        if (sweepFlag === 1 && dTheta < 0) dTheta += Math.PI * 2;

        // Step 5: Check if it's a true circle arc with NO x-axis rotation
        // G-code arcs (G2/G3) only support circular arcs (not elliptical) and cannot easily handle rotated coordinate systems natively in 2D planes on basic controllers.
        if (Math.abs(rx - ry) < 0.001 && Math.abs(xRotDeg) < 0.001) {
            // It's a true circular arc, we can use G2/G3!
            // sweepFlag: 1 is positive angle (counter-clockwise -> G3), 0 is negative angle (clockwise -> G2)
            // But SVG's Y-axis is inverted compared to standard Cartesian. 
            // In SVG, Y goes down. So sweep=1 (CCW in math) actually looks CW on screen.
            // g-code is standard Cartesian. Since we flip the Y axis later during render/output, 
            // we will just emit based on the math here. 
            // Actually, wait: `main.js` Y-flip handles it. 
            // Let's pass it cleanly. CCW = G3, CW = G2
            const isCCW = sweepFlag === 1;

            // We need to pass the target X,Y and the absolute center CX,CY to the caller
            if (arguments.length > 10 && typeof arguments[10] === 'function') {
                const addArc = arguments[10];
                addArc(x, y, cx, cy, isCCW);
                return;
            }
        }

        // Fallback: Approximate with line segments
        // Adaptive step count: 1 degree per step, or at least 16 steps
        const numSteps = Math.max(16, Math.ceil(Math.abs(dTheta) / (Math.PI / 180)));
        for (let i = 1; i <= numSteps; i++) {
            const t = theta1 + (i / numSteps) * dTheta;
            const px = cosRot * rx * Math.cos(t) - sinRot * ry * Math.sin(t) + cx;
            const py = sinRot * rx * Math.cos(t) + cosRot * ry * Math.sin(t) + cy;
            addPoint(px, py);
        }
    }
}
