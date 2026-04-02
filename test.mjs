import fs from 'fs';
const code = fs.readFileSync('./svg-to-gcode.js', 'utf8');
const exportRegex = /export class SVGToGCode/g;
eval(code.replace(exportRegex, 'class SVGToGCode'));


const converter = new SVGToGCode();
const testSvgContent = \`<svg width="2mm" height="2mm" viewBox="0 0 2 2" xmlns="http://www.w3.org/2000/svg">
  <path d="M 0,1 C 0.5,0 1.5,0 2,1" />
  <circle cx="1" cy="1" r="1" />
</svg>\`;

// Fake DOM parser for the test
class FakeElement {
    constructor(tag, attrs) {
        this.tagName = tag;
        this.attrs = attrs;
        this.children = [];
    }
    getAttribute(name) { return this.attrs[name] || null; }
    get parentElement() { return null; }
}

const svgEl = new FakeElement('svg', { width: '2mm', height: '2mm', viewBox: '0 0 2 2' });
const pathEl = new FakeElement('path', { d: 'M 0,1 C 0.5,0 1.5,0 2,1' });
const circleEl = new FakeElement('circle', { cx: '1', cy: '1', r: '1' });
svgEl.children = [pathEl, circleEl];

// Override DOMParser for the test
global.DOMParser = class {
    parseFromString() {
        return { documentElement: svgEl };
    }
};

const gcode = converter.convert(testSvgContent);
console.log("Generated lines:", gcode.length);
console.log("First 15 lines:\n", gcode.slice(0, 15).join('\n'));
