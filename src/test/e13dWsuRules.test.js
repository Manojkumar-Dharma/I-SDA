/**
 * E13d - the rules of the WSU D specification (SC21-7905-2 chapter 16).
 */
'use strict';
const { check } = require('./helpers/harness');
const Parser = require('../sfgrParser.js');
const Diagnostics = require('../sfgrDiagnostics.js');

const at = (...parts) => parts.reduce((l, p) => l.padEnd(p[0] - 1) + p[1], '');
const S = at([6, 'S'], [7, 'ENTRY'], [23, 'Y']);
// cols: an object of column -> text
const d = (name, cols) => at(...[[6, 'D'], [7, name], [19, ' 3'], [21, ' 2']].concat(Object.keys(cols || {}).map(Number).sort((a, b) => a - b).map((c) => [c, cols[c]])));
const run = (line) => Parser.parse(S + '\n' + line).problems.filter((p) => p.code === 'wsuField');
const has = (line, column, severity) => run(line).some((p) => p.column === column && p.severity === severity);

console.log('allowed entries');
check('a plain input field', run(d('F1', { 26: 'Y', 27: 'S', 32: '01', 37: 'N' })).length === 0);
check('an edited output field', run(d('F1', { 23: 'Y', 25: 'J' })).length === 0);
check('data type M is not WSU', has(d('F1', { 26: 'Y', 27: 'M' }), 27, 'warning'));
check('an indicator over 89', has(d('F1', { 23: '95' }), 23, 'warning'));
check('column 34', has(d('F1', { 26: 'Y', 34: 'Y' }), 34, 'warning'));

console.log('\ncombinations');
check('an edit code on an input field', has(d('F1', { 25: 'Z', 26: 'Y' }), 25, 'error'));
check('an edit code with no name', has(d('', { 25: 'Z' }), 25, 'error'));
check('input entries on an output field', has(d('F1', { 23: 'Y', 29: 'Y' }), 29, 'warning'));
check('mandatory fill with adjust/fill', has(d('F1', { 26: 'Y', 28: 'Y', 31: 'Z' }), 31, 'warning'));
check('mandatory entry with protect', has(d('F1', { 26: 'Y', 29: 'Y', 37: 'Y' }), 37, 'warning'));
check('nondisplay with underline', has(d('F1', { 26: 'Y', 43: 'Y', 47: 'Y' }), 43, 'warning'));
check('reverse, underline and high intensity', has(d('F1', { 26: 'Y', 39: 'Y', 45: 'Y', 47: 'Y' }), 45, 'error'));
check('line 1 column 1', Parser.parse(S + '\n' + at([6, 'D'], [7, 'F1'], [19, ' 1'], [21, ' 1'], [26, 'Y'])).problems.some((p) => p.column === 21));

console.log('\ndiagnostics');
const amp = S + '\n' + d('&F1', { 26: 'Y' });
check('a name may start with &', Diagnostics.analyze(amp).diagnostics.length === 0);
const bad = Diagnostics.analyze(S + '\n' + d('F1', { 26: 'Y', 27: 'M' })).diagnostics;
check('one message per wrong entry', bad.length === 1);
