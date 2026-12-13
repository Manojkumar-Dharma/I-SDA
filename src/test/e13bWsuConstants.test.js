/**
 * E13b - WSU constant types P, F, D (SC21-7905-2 chapter 16) and the one continuation line (any character in
 * column 80): parser, model, writer, diagnostics, hover and the designer.
 */
'use strict';
const { check } = require('./helpers/harness');
const { newWebviewDom, webviewHtml } = require('./helpers/common');
const Parser = require('../sfgrParser.js');
const Model = require('../sfgrModel.js');
const Writer = require('../sfgrWriter.js');
const Diagnostics = require('../sfgrDiagnostics.js');
const Hover = require('../sfgrHover.js');

// one line from [column, text] pairs
const at = (...parts) => parts.reduce((l, p) => l.padEnd(p[0] - 1) + p[1], '');
const d = (name, line, col, o) => at([6, 'D'], [7, name], [19, String(line).padStart(2)], [21, String(col).padStart(2)],
  [23, o.out || ''], [26, o.input || ''], [56, o.type || ''], [57, o.data || ''], [80, o.more || '']);
const SOURCE = [
  at([6, 'S'], [7, 'ENTRY']),
  d('CUSTNO', 3, 2, { input: 'Y', type: 'P', data: "'CUSTOMER NUMBER:'" }),
  d('', 4, 2, { type: 'P', data: "'IT''S A LONG PROMPT TH", more: '+' }),
  at([6, 'D'], [7, "AT RUNS ON'"]),
  d('NAME', 6, 2, { input: 'Y', type: 'F' }),
  d('CITY', 7, 2, { input: 'Y', type: 'D', data: 'LONDON' }),
  d('CODE', 8, 2, { input: 'Y', type: 'C', data: 'AB' }),
  d('', 9, 2, { type: 'M', data: '0001' }),
  ''
].join('\n');
const lines = SOURCE.split('\n');
const errors = (text) => Diagnostics.analyze(text).diagnostics.filter((x) => /error/i.test(String(x.severity)));

console.log('parser');
const parsed = Parser.parse(SOURCE);
check('quoted prompts make the member WSU, with no array or E specification', parsed.dialect === 'wsu');
check('no problems', parsed.problems.length === 0);
check('the continuation joins the prompt', Parser.promptOf(parsed.formats[0].fields[1].constantText) === "IT'S A LONG PROMPT THAT RUNS ON");
check('no diagnostics error', errors(SOURCE).length === 0);
const second = SOURCE.replace("AT RUNS ON'", "AT RUNS ON'".padEnd(73) + 'X');
check('a second continuation is an error', Parser.parse(second).problems.some((p) => p.code === 'wsuContinuation'));
const bad = [at([6, 'S'], [7, 'A']), d('X', 2, 2, { input: 'Y', type: 'F' }), d('Y', 3, 2, { input: 'Y', type: 'F', data: 'TEXT' }), d('Z', 4, 2, { type: 'D', data: 'V' })].join('\n');
check('type F with data, and type D with no input, are reported', Parser.parse(bad).problems.filter((p) => p.code === 'wsuConstant').length === 2);
check('an SFGR member is still SFGR', Parser.detectDialect(at([6, 'S'], [7, 'A']) + '\n' + at([6, 'D'], [7, 'F1'], [56, 'C'], [57, 'TEXT'])) === 'sfgr');

console.log('\nmodel');
const fields = Model.buildModel(SOURCE).records[0].fields;
const view = (list) => list.map((f) => [f.nameType === 'CONSTANT' ? "'" + f.constantValue + "'" : f.name, f.location.line, f.location.column, f.usage].join(' '));
const shown = view(fields);
check('P: the prompt, then the field after one blank', shown.includes("'CUSTOMER NUMBER:' 3 2 ") && shown.includes('CUSTNO 3 19 I'));
check('F: the name is the prompt, the field 7 columns on', shown.includes("'NAME' 6 2 ") && shown.includes('NAME 6 9 I'));
check('D: name prompt and the initial value', shown.includes("'CITY' 7 2 ") && shown.includes('CITY 7 9 I') &&
  fields.find((f) => f.name === 'CITY').keywords.some((k) => k.name === 'DFTVAL' && k.parameters === "'LONDON'"));
check('C: the initial value is in the field itself', shown.includes('CODE 8 2 I') && !shown.some((s) => s.startsWith("'CODE'")));
check('M: a message constant', shown.includes("'[0001]' 9 2 "));

console.log('\nwriter');
const textOf = (r) => r.text.replace(/\r\n/g, '\n');
const moved = Writer.setValue(SOURCE, { line: 2 }, 'column', '10');
check('moving a prompt moves its field too', moved.ok && view(Model.buildModel(textOf(moved)).records[0].fields).includes('CUSTNO 3 27 I'));
const retyped = Writer.setConstant(SOURCE, { line: 2 }, "O'NEIL:");
check('a prompt typed without apostrophes gets them', retyped.ok && textOf(retyped).split('\n')[1].slice(56).trimEnd() === "'O''NEIL:'");
check('type F takes no constant text', Writer.setConstant(SOURCE, { line: 5 }, 'x').ok === false);
check('more than one continuation is refused', Writer.setConstant(SOURCE, { line: 2 }, 'A'.repeat(100)).ok === false);
check('a WSU D specification takes no length', Writer.setValue(SOURCE, { line: 5 }, 'length', '5').ok === false);
const added = Writer.insertSpec(SOURCE, { format: 0, at: 'end' }, { type: 'D', values: { line: 10, column: 2, constantType: 'P' }, constant: 'Total' });
check('an added constant is a quoted prompt', added.ok && textOf(added).split('\n').some((l) => l.slice(55) === "P'Total'"));

console.log('\nhover');
const hover = (l, c) => JSON.stringify(Hover.hoverAt(SOURCE, l, c) || '');
check('constant type', /field name is the prompt/i.test(hover(4, 55)));
check('continuation line', /character in column 80/.test(hover(3, 10)));

setTimeout(async () => {
  console.log('\ndesigner');
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const posted = [];
  const html = webviewHtml('vscode-webview://fake', 'e13b', SOURCE, 'T.DSPF36', 'modern', 'green', 'sfgr');
  const dom = newWebviewDom(html, { beforeParse(window) {
    window.acquireVsCodeApi = () => ({ getState: () => null, setState: () => {}, postMessage: (m) => posted.push(m) });
    window.Element.prototype.getBoundingClientRect = function () { return { width: 800, height: 480, left: 0, top: 0, right: 800, bottom: 480, x: 0, y: 0, toJSON() {} }; };
  } });
  const w = dom.window, doc = w.document;
  const edits = () => posted.filter((m) => m.type === 'applyEdit');
  const elAt = (line, col) => Array.from(doc.querySelectorAll('.dspf-field')).find((el) => +el.getAttribute('data-render-line') === line && +el.getAttribute('data-render-column') === col);
  const mouse = (target, type, x, y) => target.dispatchEvent(new w.MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
  check('the prompt and the field are on the screen', !!elAt(3, 2) && !!elAt(3, 19));
  mouse(elAt(3, 19), 'mousedown', 100, 100); mouse(w, 'mousemove', 130, 100); mouse(w, 'mouseup', 130, 100); await tick();
  const text = edits().length ? edits()[edits().length - 1].text.replace(/\r\n/g, '\n') : '';
  const after = text.split('\n')[1] || '';
  check('dragging the field moves the specification start, not to the field position', edits().length === 1 && +after.slice(20, 22) > 2 && +after.slice(20, 22) < 19);
  check('the panel shows no length for a WSU field', !doc.querySelector('[data-sfgr-key="length"]'));
  dom.window.close();
  process.exit(process.exitCode || 0);
}, 300);
