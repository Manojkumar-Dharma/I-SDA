/**
 * E13c - the WSU S specification (SC21-7905-2 chapter 16): parser, diagnostics, writer, hover and format panel.
 */
'use strict';
const { check } = require('./helpers/harness');
const { newWebviewDom, webviewHtml } = require('./helpers/common');
const Parser = require('../sfgrParser.js');
const Model = require('../sfgrModel.js');
const Writer = require('../sfgrWriter.js');
const Diagnostics = require('../sfgrDiagnostics.js');
const Hover = require('../sfgrHover.js');

const at = (...parts) => parts.reduce((l, p) => l.padEnd(p[0] - 1) + p[1], '');
const s = (name, o) => at([6, 'S'], [7, name], [15, o.id || ''], [23, o.reset || ''], [27, o.fk || ''], [28, o.ck || ''], [41, o.seq || ''], [46, o.pri || ''],
  [48, o.review || ''], [54, o.insert || ''], [64, o.mask || '']);
const d = at([6, 'D'], [7, 'F1'], [19, ' 3'], [21, ' 2'], [26, 'Y']);
const SOURCE = [s('ENTRY', { id: 'A1', reset: 'Y', fk: 'Y', ck: 'Y', seq: 'YNNY', pri: '3', review: '0102', insert: '02', mask: 'G23' }), d, s('MORE', { id: 'A2' }), d, ''].join('\n');
const spec = (o) => Parser.parse([s('ENTRY', o), d].join('\n')).problems.filter((p) => p.code === 'wsuSpec');

console.log('parser');
const parsed = Parser.parse(SOURCE);
check('the S specification alone marks the member as WSU', parsed.dialect === 'wsu');
const v = parsed.formats[0].s.values;
check('its entries are read', v.formatId === 'A1' && v.resetKeyboard === 'Y' && v.start === 'Y' && v.repeat === 'Y' && v.priority === '3' && v.reviewIndicators === '0102' && v.insertIndicators === '02');
check('no problems', parsed.problems.length === 0);
check('no diagnostics', Diagnostics.analyze(SOURCE).diagnostics.length === 0);
check('an SFGR S specification is unchanged', Parser.parse(at([6, 'S'], [7, 'A'], [39, 'Y'])).formats[0].s.values.columns132 === 'Y');

console.log('\nrules');
const two = Parser.parse([s('A', { id: 'A1', reset: 'Y' }), d, s('B', { id: 'A1' }), d].join('\n'));
check('a format ID used twice', two.problems.some((p) => p.line === 3 && /Two displays/.test(p.message)));
check('ES is not a format ID', spec({ id: 'ES', reset: 'Y' }).length === 1);
check('IJ with a sequence', spec({ id: 'IJ', reset: 'Y', seq: 'Y' }).some((p) => p.column === 41));
check('reset keyboard N with a format ID', spec({ id: 'A1', reset: 'N' }).some((p) => p.column === 15));
check('an insert indicator that is not a review indicator', spec({ reset: 'Y', review: '01', insert: '02' }).some((p) => p.column === 54));
check('indicator 90', spec({ reset: 'Y', review: '90' }).some((p) => p.column === 48));
check('priority 7 is a warning', spec({ reset: 'Y', pri: '7' }).some((p) => p.severity === 'warning' && p.column === 46));
check('function key 1 in the mask', spec({ reset: 'Y', fk: 'Y', mask: '1' }).some((p) => p.column === 64));

console.log('\nwriter, model, hover');
const set = Writer.setValue(SOURCE, { line: 1 }, 'formatId', 'B7');
check('the format ID is written in columns 15 - 16', set.ok && set.text.split('\n')[0].slice(14, 16) === 'B7');
check('a WSU display has no 132-column entry', Writer.setValue(SOURCE, { line: 1 }, 'columns132', 'Y').ok === false);
check('the model says the format is WSU', Model.buildModel(SOURCE).records[0].sfgr.dialect === 'wsu');
const hover = (c) => JSON.stringify(Hover.hoverAt(SOURCE, 0, c) || '');
check('hover explains the WSU columns', /Format ID/.test(hover(14)) && /Priority/.test(hover(45)) && /Not used/.test(hover(38)));

setTimeout(async () => {
  console.log('\nformat panel');
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const posted = [];
  const html = webviewHtml('vscode-webview://fake', 'e13c', SOURCE, 'T.DSPF36', 'modern', 'green', 'sfgr');
  const dom = newWebviewDom(html, { beforeParse(window) {
    window.acquireVsCodeApi = () => ({ getState: () => null, setState: () => {}, postMessage: (m) => posted.push(m) });
  } });
  const w = dom.window, doc = w.document;
  await tick();
  const q = (k) => doc.querySelector('.sfgr-format-panel [data-sfgr-key="' + k + '"]');
  check('the panel shows the WSU entries', !!q('formatId') && !!q('priority') && !!q('reviewIndicators'));
  check('  and not the SFGR-only ones', !q('columns132') && !q('eraseInput'));
  if (q('priority')) { q('priority').value = '1'; q('priority').dispatchEvent(new w.Event('change', { bubbles: true })); await tick(); }
  const edit = posted.filter((m) => m.type === 'applyEdit').pop();
  check('changing one writes its column', !!edit && edit.text.replace(/\r\n/g, '\n').split('\n')[0].charAt(45) === '1');
  dom.window.close();
  process.exit(process.exitCode || 0);
}, 300);
