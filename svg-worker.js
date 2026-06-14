/**
 * svg-worker.js – True Web Worker (no DOMParser needed)
 *
 * Implements a lightweight regex/stack-based SVG parser that works entirely
 * without DOM APIs, making it safe to run inside a Web Worker.
 *
 * Supported shapes: path, rect, circle, ellipse, line, polyline, polygon
 * Supported transforms: matrix, translate, scale, rotate, skewX, skewY
 * Colour resolution: walks the element attribute stack (no computed styles)
 */

const BATCH_SIZE = 5000;

// ─── Colour helpers ──────────────────────────────────────────────────────────

const COLOR_NAMES = {
    black:'#000000',white:'#ffffff',red:'#ff0000',green:'#008000',
    blue:'#0000ff',yellow:'#ffff00',cyan:'#00ffff',magenta:'#ff00ff',
    orange:'#ffa500',purple:'#800080',pink:'#ffc0cb',gray:'#808080',
    grey:'#808080',silver:'#c0c0c0',gold:'#ffd700',brown:'#a52a2a',
    navy:'#000080',teal:'#008080',lime:'#00ff00',maroon:'#800000',
    olive:'#808000',coral:'#ff7f50',salmon:'#fa8072',violet:'#ee82ee',
    indigo:'#4b0082',turquoise:'#40e0d0',tan:'#d2b48c',crimson:'#dc143c',
    lavender:'#e6e6fa',beige:'#f5f5dc',aqua:'#00ffff',fuchsia:'#ff00ff',
    chartreuse:'#7fff00',peru:'#cd853f',
};

function normalizeColor(s) {
    if (!s) return null;
    const l = s.toLowerCase().trim();
    if (l === 'none' || l === 'transparent') return null;
    if (/^#[0-9a-f]{3}$/.test(l)) return '#' + l[1]+l[1]+l[2]+l[2]+l[3]+l[3];
    if (/^#[0-9a-f]{6}$/.test(l)) return l;
    const rgb = l.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
    if (rgb) return '#' + [rgb[1],rgb[2],rgb[3]].map(n=>parseInt(n).toString(16).padStart(2,'0')).join('');
    return COLOR_NAMES[l] || l;
}

// ─── Transform helpers ───────────────────────────────────────────────────────

function identityMatrix() { return [1,0,0,1,0,0]; }

function multiplyMatrix(a, b) {
    return [
        a[0]*b[0] + a[2]*b[1],
        a[1]*b[0] + a[3]*b[1],
        a[0]*b[2] + a[2]*b[3],
        a[1]*b[2] + a[3]*b[3],
        a[0]*b[4] + a[2]*b[5] + a[4],
        a[1]*b[4] + a[3]*b[5] + a[5],
    ];
}

function parseTransformMatrix(t) {
    if (!t) return null;
    let m = identityMatrix();
    const re = /([a-z]+)\(([^)]+)\)/gi;
    let match;
    while ((match = re.exec(t)) !== null) {
        const type = match[1].toLowerCase();
        const args = match[2].trim().split(/[\s,]+/).map(Number);
        let tm;
        switch (type) {
            case 'matrix':    tm = args; break;
            case 'translate': tm = [1,0,0,1,args[0]||0,args[1]||0]; break;
            case 'scale':     tm = [args[0]||1,0,0,args[1]??args[0]??1,0,0]; break;
            case 'rotate': {
                const a = (args[0]||0)*Math.PI/180, cx=args[1]||0, cy=args[2]||0;
                tm = multiplyMatrix([1,0,0,1,cx,cy], multiplyMatrix(
                    [Math.cos(a),Math.sin(a),-Math.sin(a),Math.cos(a),0,0],
                    [1,0,0,1,-cx,-cy]));
                break;
            }
            case 'skewx': { const a=Math.tan(args[0]*Math.PI/180); tm=[1,0,a,1,0,0]; break; }
            case 'skewy': { const a=Math.tan(args[0]*Math.PI/180); tm=[1,a,0,1,0,0]; break; }
            default: continue;
        }
        m = multiplyMatrix(m, tm);
    }
    return m;
}

function applyMatrix(m, x, y) {
    return { x: m[0]*x + m[2]*y + m[4], y: m[1]*x + m[3]*y + m[5] };
}

// ─── Path data parser ────────────────────────────────────────────────────────

const FLATNESS = 0.1; // mm tolerance

function adaptiveCubic(x0,y0,x1,y1,x2,y2,x3,y3,pts,depth=0) {
    const dx=x3-x0, dy=y3-y0, len=Math.sqrt(dx*dx+dy*dy);
    const d1=Math.abs((x1-x0)*dy-(y1-y0)*dx), d2=Math.abs((x2-x0)*dy-(y2-y0)*dx);
    if ((d1+d2 < FLATNESS*len+1e-6) || depth>10) { pts.push(x3,y3); return; }
    const mx01=(x0+x1)/2,my01=(y0+y1)/2, mx12=(x1+x2)/2,my12=(y1+y2)/2,
          mx23=(x2+x3)/2,my23=(y2+y3)/2, mx012=(mx01+mx12)/2,my012=(my01+my12)/2,
          mx123=(mx12+mx23)/2,my123=(my12+my23)/2, mx0123=(mx012+mx123)/2,my0123=(my012+my123)/2;
    adaptiveCubic(x0,y0,mx01,my01,mx012,my012,mx0123,my0123,pts,depth+1);
    adaptiveCubic(mx0123,my0123,mx123,my123,mx23,my23,x3,y3,pts,depth+1);
}

function adaptiveQuad(x0,y0,x1,y1,x2,y2,pts,depth=0) {
    const dx=x2-x0, dy=y2-y0, len=Math.sqrt(dx*dx+dy*dy);
    const d=Math.abs((x1-x0)*dy-(y1-y0)*dx);
    if (d < FLATNESS*len+1e-6 || depth>10) { pts.push(x2,y2); return; }
    const mx01=(x0+x1)/2,my01=(y0+y1)/2, mx12=(x1+x2)/2,my12=(y1+y2)/2,
          mx012=(mx01+mx12)/2,my012=(my01+my12)/2;
    adaptiveQuad(x0,y0,mx01,my01,mx012,my012,pts,depth+1);
    adaptiveQuad(mx012,my012,mx12,my12,x2,y2,pts,depth+1);
}

// Returns flat array: [isMove, x, y, isMove, x, y, ...]  (isMove: 1=G0, 0=G1)
function parsePath(d) {
    const result = []; // [cmd, x, y, ...]
    const re = /([MLHVCSQTAZmlhvcsqtaz])([^MLHVCSQTAZmlhvcsqtaz]*)/g;
    let match, cx=0,cy=0,sx=0,sy=0,lcp2x=0,lcp2y=0,lastCmd='';
    while ((match=re.exec(d))!==null) {
        const type=match[1];
        const rel=type===type.toLowerCase();
        const up=type.toUpperCase();
        const args=match[2].trim().split(/[\s,]+/).map(Number).filter(n=>!isNaN(n));
        switch(up) {
            case 'M': for(let i=0;i<args.length;i+=2){
                const nx=rel?(cx+args[i]):args[i], ny=rel?(cy+args[i+1]):args[i+1];
                cx=nx;cy=ny;
                result.push(i===0?1:0,nx,ny); // first is moveTo
                if(i===0){sx=cx;sy=cy;}
            } lcp2x=cx;lcp2y=cy; break;
            case 'L': for(let i=0;i<args.length;i+=2){
                cx=rel?(cx+args[i]):args[i]; cy=rel?(cy+args[i+1]):args[i+1];
                result.push(0,cx,cy);
            } lcp2x=cx;lcp2y=cy; break;
            case 'H': args.forEach(v=>{cx=rel?(cx+v):v; result.push(0,cx,cy);}); lcp2x=cx;lcp2y=cy; break;
            case 'V': args.forEach(v=>{cy=rel?(cy+v):v; result.push(0,cx,cy);}); lcp2x=cx;lcp2y=cy; break;
            case 'C': for(let i=0;i<args.length;i+=6){
                const x1=rel?cx+args[i]:args[i],y1=rel?cy+args[i+1]:args[i+1],
                      x2=rel?cx+args[i+2]:args[i+2],y2=rel?cy+args[i+3]:args[i+3],
                      x=rel?cx+args[i+4]:args[i+4],y=rel?cy+args[i+5]:args[i+5];
                const pts=[]; adaptiveCubic(cx,cy,x1,y1,x2,y2,x,y,pts);
                for(let j=0;j<pts.length;j+=2) result.push(0,pts[j],pts[j+1]);
                lcp2x=x2;lcp2y=y2; cx=x;cy=y;
            } break;
            case 'S': for(let i=0;i<args.length;i+=4){
                const x1=(lastCmd==='C'||lastCmd==='S')?(2*cx-lcp2x):cx,
                      y1=(lastCmd==='C'||lastCmd==='S')?(2*cy-lcp2y):cy,
                      x2=rel?cx+args[i]:args[i],y2=rel?cy+args[i+1]:args[i+1],
                      x=rel?cx+args[i+2]:args[i+2],y=rel?cy+args[i+3]:args[i+3];
                const pts=[]; adaptiveCubic(cx,cy,x1,y1,x2,y2,x,y,pts);
                for(let j=0;j<pts.length;j+=2) result.push(0,pts[j],pts[j+1]);
                lcp2x=x2;lcp2y=y2; cx=x;cy=y;
            } break;
            case 'Q': for(let i=0;i<args.length;i+=4){
                const x1=rel?cx+args[i]:args[i],y1=rel?cy+args[i+1]:args[i+1],
                      x=rel?cx+args[i+2]:args[i+2],y=rel?cy+args[i+3]:args[i+3];
                const pts=[]; adaptiveQuad(cx,cy,x1,y1,x,y,pts);
                for(let j=0;j<pts.length;j+=2) result.push(0,pts[j],pts[j+1]);
                lcp2x=x1;lcp2y=y1; cx=x;cy=y;
            } break;
            case 'T': for(let i=0;i<args.length;i+=2){
                const x1=(lastCmd==='Q'||lastCmd==='T')?(2*cx-lcp2x):cx,
                      y1=(lastCmd==='Q'||lastCmd==='T')?(2*cy-lcp2y):cy,
                      x=rel?cx+args[i]:args[i],y=rel?cy+args[i+1]:args[i+1];
                const pts=[]; adaptiveQuad(cx,cy,x1,y1,x,y,pts);
                for(let j=0;j<pts.length;j+=2) result.push(0,pts[j],pts[j+1]);
                lcp2x=x1;lcp2y=y1; cx=x;cy=y;
            } break;
            case 'A': for(let i=0;i<args.length;i+=7){
                let rx=Math.abs(args[i]),ry=Math.abs(args[i+1]),xr=args[i+2]*Math.PI/180;
                const large=args[i+3],sweep=args[i+4],
                      ex=rel?cx+args[i+5]:args[i+5],ey=rel?cy+args[i+6]:args[i+6];
                if(rx===0||ry===0){result.push(0,ex,ey);cx=ex;cy=ey;break;}
                const cos=Math.cos(xr),sin=Math.sin(xr);
                const dx2=(cx-ex)/2,dy2=(cy-ey)/2;
                const x1p=cos*dx2+sin*dy2,y1p=-sin*dx2+cos*dy2;
                let lam=x1p*x1p/(rx*rx)+y1p*y1p/(ry*ry);
                if(lam>1){const s=Math.sqrt(lam);rx*=s;ry*=s;}
                let sq=Math.max(0,(rx*rx*ry*ry-rx*rx*y1p*y1p-ry*ry*x1p*x1p)/(rx*rx*y1p*y1p+ry*ry*x1p*x1p));
                if(large===sweep) sq=-Math.sqrt(sq); else sq=Math.sqrt(sq);
                const cxp=sq*rx*y1p/ry,cyp=-sq*ry*x1p/rx;
                const ccx=cos*cxp-sin*cyp+(cx+ex)/2,ccy=sin*cxp+cos*cyp+(cy+ey)/2;
                const ux=(x1p-cxp)/rx,uy=(y1p-cyp)/ry,vx=(-x1p-cxp)/rx,vy=(-y1p-cyp)/ry;
                let theta1=Math.atan2(uy,ux);
                let dtheta=Math.atan2(vy,vx)-theta1;
                if(sweep===0&&dtheta>0) dtheta-=2*Math.PI;
                if(sweep===1&&dtheta<0) dtheta+=2*Math.PI;
                const steps=Math.max(4,Math.ceil(Math.abs(dtheta)*Math.max(rx,ry)/FLATNESS));
                for(let s=1;s<=steps;s++){
                    const t=theta1+(s/steps)*dtheta;
                    const px=cos*rx*Math.cos(t)-sin*ry*Math.sin(t)+ccx;
                    const py=sin*rx*Math.cos(t)+cos*ry*Math.sin(t)+ccy;
                    result.push(0,px,py);
                }
                cx=ex;cy=ey;
            } break;
            case 'Z': result.push(0,sx,sy); cx=sx;cy=sy; lcp2x=cx;lcp2y=cy; break;
        }
        lastCmd=up;
    }
    return result;
}

// ─── Lightweight XML element parser ─────────────────────────────────────────

function parseXML(xml) {
    // Returns a flat list of {tag, attrs, depth}
    const elements = [];
    // Remove comments and CDATA
    xml = xml.replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g,'');
    const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9_:-]*)([^>]*?)(\/?)>/g;
    let match;
    let depth = 0;
    const attrStack = [{}]; // stack of inherited attributes per depth level
    while ((match=tagRe.exec(xml))!==null) {
        const closing=match[1]==='/';
        const selfClose=match[4]==='/';
        const tag=match[2].toLowerCase().replace(/^[a-z]+:/,''); // strip namespace
        const attrStr=match[3];
        if (closing) { depth--; attrStack.pop(); continue; }
        // Parse attributes
        const attrs = {};
        const attrRe = /([a-zA-Z_:][a-zA-Z0-9_:.-]*)=["']([^"']*)["']/g;
        let am;
        while ((am=attrRe.exec(attrStr))!==null) {
            attrs[am[1].toLowerCase()] = am[2];
        }
        elements.push({ tag, attrs, depth, inherited: { ...attrStack[attrStack.length-1] } });
        if (!selfClose) {
            // Push inherited style context for children
            const next = { ...attrStack[attrStack.length-1] };
            // Merge fill/stroke/display from this element
            const style = attrs.style || '';
            const inlineStyle = {};
            style.split(';').forEach(s => {
                const [k,v] = s.split(':');
                if (k && v) inlineStyle[k.trim().toLowerCase()] = v.trim();
            });
            for (const k of ['fill','stroke','display','visibility','opacity']) {
                const v = inlineStyle[k] || attrs[k];
                if (v !== undefined) next[k] = v;
            }
            if (attrs.transform) next._transform = combineTransforms(next._transform, attrs.transform);
            attrStack.push(next);
            depth++;
        }
    }
    return elements;
}

function combineTransforms(existing, newT) {
    if (!newT) return existing;
    if (!existing) return newT;
    // Combine as string; applyTransform will parse each time
    return existing + ' ' + newT;
}

// ─── Main conversion ─────────────────────────────────────────────────────────

function convertSVG(svgText) {
    // Extract viewBox/width to compute unit scale
    const vbMatch = svgText.match(/viewBox=["']([^"']+)["']/i);
    const wMatch  = svgText.match(/<svg[^>]+\bwidth=["']([^"']+)["']/i);
    let viewScale = 1;
    if (vbMatch && wMatch) {
        const vb = vbMatch[1].trim().split(/[\s,]+/).map(Number);
        const w  = parseFloat(wMatch[1]);
        if (vb[2] > 0 && w > 0) viewScale = w / vb[2];
    }

    const elements = parseXML(svgText);
    const lines = ['G21 ; Units in mm', 'G90 ; Absolute positioning'];
    let lastColor = null;

    const NON_VISUAL = new Set(['defs','clippath','mask','symbol','metadata','title',
        'desc','pattern','filter','lineargradient','radialgradient','marker',
        'style','script','font','font-face','image']);

    for (const el of elements) {
        const { tag, attrs, inherited } = el;
        if (NON_VISUAL.has(tag) || tag === 'g') continue;

        // Visibility
        const display = (attrs.style||'').match(/display\s*:\s*(\S+)/i)?.[1] || attrs.display || inherited.display || '';
        if (display === 'none') continue;
        const vis = (attrs.style||'').match(/visibility\s*:\s*(\S+)/i)?.[1] || attrs.visibility || inherited.visibility || '';
        if (vis === 'hidden') continue;

        // Build combined transform matrix
        let m = identityMatrix();
        if (inherited._transform) {
            const im = parseTransformMatrix(inherited._transform);
            if (im) m = multiplyMatrix(m, im);
        }
        if (attrs.transform) {
            const em = parseTransformMatrix(attrs.transform);
            if (em) m = multiplyMatrix(m, em);
        }

        const tx = (x, y) => {
            const p = applyMatrix(m, x, y);
            return { x: p.x * viewScale, y: p.y * viewScale };
        };

        // Resolve color
        const style = attrs.style || '';
        const strokeM = style.match(/stroke\s*:\s*([^;]+)/i);
        const fillM   = style.match(/fill\s*:\s*([^;]+)/i);
        const color = normalizeColor(
            (strokeM && strokeM[1].trim()) ||
            attrs.stroke ||
            (fillM && fillM[1].trim()) ||
            attrs.fill ||
            inherited.stroke ||
            inherited.fill ||
            '#000000'
        ) || '#000000';

        if (color !== lastColor) {
            lines.push(`; COLOR: ${color}`);
            lastColor = color;
        }

        // Emit geometry
        const fa = n => n.toFixed(5);
        const move = (x,y) => { const p=tx(x,y); lines.push(`G0 X${fa(p.x)} Y${fa(p.y)}`); };
        const draw = (x,y) => { const p=tx(x,y); lines.push(`G1 X${fa(p.x)} Y${fa(p.y)}`); };

        if (tag === 'path') {
            const d = attrs.d || '';
            const pts = parsePath(d);
            for (let i = 0; i < pts.length; i += 3) {
                if (pts[i] === 1) move(pts[i+1], pts[i+2]);
                else              draw(pts[i+1], pts[i+2]);
            }
        } else if (tag === 'rect') {
            const x=+(attrs.x||0),y=+(attrs.y||0),w=+(attrs.width||0),h=+(attrs.height||0);
            if (w>0&&h>0) { move(x,y); draw(x+w,y); draw(x+w,y+h); draw(x,y+h); draw(x,y); }
        } else if (tag === 'circle' || tag === 'ellipse') {
            const cx=+(attrs.cx||0),cy=+(attrs.cy||0);
            const rx=+(attrs.rx||attrs.r||0),ry=+(attrs.ry||attrs.r||0);
            if (rx>0&&ry>0) {
                const steps=Math.max(16,Math.ceil(Math.PI*2*Math.max(rx,ry)/FLATNESS));
                for(let i=0;i<=steps;i++){
                    const a=(i/steps)*Math.PI*2;
                    const px=cx+rx*Math.cos(a),py=cy+ry*Math.sin(a);
                    if(i===0) move(px,py); else draw(px,py);
                }
            }
        } else if (tag === 'line') {
            move(+(attrs.x1||0),+(attrs.y1||0)); draw(+(attrs.x2||0),+(attrs.y2||0));
        } else if (tag === 'polyline' || tag === 'polygon') {
            const pts = (attrs.points||'').trim().split(/[\s,]+/).map(Number);
            for (let i=0;i<pts.length;i+=2){
                if(i===0) move(pts[0],pts[1]); else draw(pts[i],pts[i+1]);
            }
            if (tag==='polygon' && pts.length>=4) draw(pts[0],pts[1]);
        }
    }
    return lines;
}

// ─── Worker message handler ──────────────────────────────────────────────────

self.onmessage = (e) => {
    const { svgText } = e.data;
    try {
        const lines = convertSVG(svgText);
        const total = lines.length;
        for (let i = 0; i < total; i += BATCH_SIZE) {
            const end = Math.min(i + BATCH_SIZE, total);
            self.postMessage({ type: 'batch', lines: lines.slice(i, end), received: end, total });
        }
        self.postMessage({ type: 'done', total });
    } catch (err) {
        self.postMessage({ type: 'error', error: err.message + '\n' + err.stack });
    }
};
