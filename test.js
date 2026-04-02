const fs = require('fs');

// Read the class file and mock export
let code = fs.readFileSync('svg-to-gcode.js', 'utf8');
code = code.replace(/export class SVGToGCode/, 'class SVGToGCode');
eval(code);

const converter = new SVGToGCode();

// 1. Test linearizeEllipse (creates a circle at 0,0 with r=1)
const gcode = [];
converter.linearizeEllipse(0, 0, 1, 1, gcode, [], 1.0);
console.log("ellipse steps:", gcode.length);
console.log(gcode.slice(0, 5).join('\\n'));

// 2. Test parsePathData & commandsToGCode
// Tiny 2mm bezier curve
const commands = converter.parsePathData("M 0,1 C 0.5,0 1.5,0 2,1");
const pathLines = converter.commandsToGCode(commands, [], 1.0);
console.log("\npath steps:", pathLines.length);
console.log(pathLines.slice(0, 10).join('\n'));

