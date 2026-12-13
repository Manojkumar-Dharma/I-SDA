/**
 * E13a - WSU display format members: detection, names in columns 7-12, array D specifications and E specifications.
 * The expected screen positions are those of the DDS that IBM i compiled from the converted sample (DSPWSUAR).
 */
'use strict';
const path = require('path');
const fs = require('fs');
const { check } = require('./helpers/harness');
const Parser = require('../sfgrParser.js');
const Model = require('../sfgrModel.js');
const Writer = require('../sfgrWriter.js');
const Diagnostics = require('../sfgrDiagnostics.js');
const Hover = require('../sfgrHover.js');

const dir = path.join(__dirname, '../../docs/sda-reference/source');
const WSU = fs.readFileSync(path.join(dir, 'dspwsuar.dspf36'), 'utf8').replace(/\r\n/g, '\n');
const SFGR = fs.readFileSync(path.join(dir, 'stipfm.dspf36'), 'utf8');
const lines = WSU.split('\n');

console.log('detection');
const parsed = Parser.parse(WSU);
check('the WSU sample is detected', parsed.dialect === 'wsu' && Parser.detectDialect(WSU) === 'wsu');
check('an ordinary SFGR member is not', Parser.parse(SFGR).dialect !== 'wsu' && Parser.detectDialect(SFGR) !== 'wsu');
check('the only error is the wrong fill direction', parsed.problems.filter((p) => p.severity === 'error').map((p) => p.code).join() === 'wsuFill');
check('arrays with no E specification are warned about', parsed.problems.filter((p) => p.code === 'wsuNoArray').length === 2);
const reported = Diagnostics.analyze(WSU).diagnostics || Diagnostics.analyze(WSU);
check('diagnostics report no error on the E lines', Array.isArray(reported) && !reported.some((d) => /error/i.test(String(d.severity)) && /^\s*E/.test((lines[d.line - 1] || '').slice(5))));

console.log('\nlayout');
const rec = Model.buildModel(WSU).records[0];
const at = (name) => rec.fields.filter((f) => String(f.name).replace(/\(.*/, '') === name).map((f) => f.location.line + '/' + f.location.column).join(' ');
const len = (name) => rec.fields.find((f) => String(f.name).replace(/\(.*/, '') === name).length;
check('ARRAYR fills across rows', at('ARRAYR') === '5/6 5/17 5/28 7/6 7/17 7/28 9/6 9/17 9/28 11/6 11/17 11/28' && len('ARRAYR') === 9);
check('ARRAYJ is spaced by its edited width', at('ARRAYJ') === '13/6 13/21 13/36 15/6 15/21 15/36');
check('ARRAYY is spaced by its date edit', at('ARRAYY') === '17/6 17/17 19/6 19/17' && len('ARRAYY') === 6);
check('ARRAYZ fills down columns', at('ARRAYZ') === '21/6 22/6 23/6 21/15 22/15 23/15' && len('ARRAYZ') === 5);
check('ARRAYS keeps one position between elements', at('ARRAYS') === '3/20 3/25 4/20 4/25' && len('ARRAYS') === 4);
check('the plain fields stay where they were', at('FLDA') === '3/2' && at('FLDB') === '14/8');
check('an array with no E specification is one placeholder', at('ARRBAD').split(' ').length === 1);
check('elements are numbered', rec.fields.some((f) => f.name === 'ARRAYR(12)'));

console.log('\nwriter');
const ref = { line: rec.fields.find((f) => f.name === 'ARRAYR(1)').sfgr.line };
const lengthEdit = Writer.setValue(WSU, ref, 'length', '5');
check('an array entry has no length to set', lengthEdit.ok === false);
const moved = Writer.setValue(WSU, ref, 'column', '8');
check('moving the start of an array changes only its D line', moved.ok && moved.text.replace(/\r\n/g, '\n').split('\n').filter((l, i) => l !== lines[i]).length === 1);
const movedAt = Model.buildModel(moved.text).records[0].fields.filter((f) => /^ARRAYR\(/.test(f.name)).map((f) => f.location.column);
check('  and every element moves with it', movedAt.join() === [8, 19, 30, 8, 19, 30, 8, 19, 30, 8, 19, 30].join());
check('a name over 6 characters is refused', Writer.setValue(WSU, ref, 'name', 'ABCDEFG').ok === false);

console.log('\nhover');
const eLine = lines.findIndex((l) => l[5] === 'E' && l[6] !== '*');
const hover = (line, ch) => JSON.stringify(Hover.hoverAt(WSU, line, ch) || '');
check('an E specification is explained', /array/i.test(hover(eLine, 27)));
check('an array D specification explains its columns', /element/i.test(hover(ref.line - 1, 13)));
