/**
 * E13e - lengths of ordinary WSU fields from C specifications and from the I specifications of the file definition
 * members the T and M specifications name (SC21-7905-2 chapters 12, 15 and 17).
 */
'use strict';
const { check } = require('./helpers/harness');
const { newWebviewDom, webviewHtml } = require('./helpers/common');
const Parser = require('../sfgrParser.js');
const Model = require('../sfgrModel.js');
const Writer = require('../sfgrWriter.js');
const WsuFiles = require('../sfgrWsuFiles.js');

const at = (...parts) => parts.reduce((l, p) => l.padEnd(p[0] - 1) + p[1], '');
const d = (name, line, o) => at([6, 'D'], [7, name], [19, String(line).padStart(2)], [21, ' 2'], [23, (o && o.out) || ''], [25, (o && o.edit) || ''], [26, o && o.out ? '' : 'Y']);
const SOURCE = [
  at([6, 'T'], [7, 'ORDERS'], [23, 'ORDDEF']),
  at([6, 'M'], [7, 'CUSTMAS'], [15, 'MYLIB'], [23, 'CUSDEF']),
  at([6, 'S'], [7, 'ENTRY'], [23, 'Y']),
  d('ORDNO', 2), d('CNAME', 3), d('TOTAL', 4, { out: 'Y', edit: 'J' }), d('UDATE', 5, { out: 'Y' }), d('OTHER', 6),
  at([6, 'C'], [28, 'Z-ADD0'], [43, 'TOTAL'], [49, '  7'], [52, '2']),
  ''
].join('\n');
const ORDDEF = [at([6, 'F'], [7, 'ORDERS'], [15, 'U']), at([6, 'I'], [7, 'ORDERS'], [19, '01']),
  at([6, 'I'], [43, 'P'], [44, '   1'], [48, '   4'], [52, '0'], [53, 'ORDNO'])].join('\n');
const CUSDEF = at([6, 'I'], [44, '  10'], [48, '  34'], [53, 'CNAME']);
const field = (model, name) => model.records[0].fields.find((f) => f.name === name);

console.log('parser');
const parsed = Parser.parse(SOURCE);
check('the T and M specifications name the members', parsed.definitionMembers.join() === 'ORDDEF,CUSDEF');
check('the members are files of that name beside the program', WsuFiles.matching(['ORDDEF', 'CUSDEF'], ['orddef.txt', 'CUSDEF', 'PROG.wsu', 'X.rpg'], 'PROG.wsu').join() === 'CUSDEF,orddef.txt');
check('an SFGR member asks for nothing', WsuFiles.members(at([6, 'S'], [7, 'A'])).length === 0);

console.log('\nmodel');
const alone = Model.buildModel(SOURCE);
check('a C specification gives length and decimals', field(alone, 'TOTAL').length === 7 && field(alone, 'TOTAL').decimalPositions === 2 && field(alone, 'TOTAL').dataType === 'S');
check('  and an output field is edited', field(alone, 'TOTAL').keywords.some((k) => k.name === 'EDTCDE'));
check('UDATE is 6 digits', field(alone, 'UDATE').length === 6);
check('with no definitions an input field has no length', field(alone, 'ORDNO').length === null);
const full = Model.buildModel(SOURCE, { definitions: [ORDDEF, CUSDEF] });
check('a packed I field: 4 bytes are 7 digits', field(full, 'ORDNO').length === 7 && field(full, 'ORDNO').dataType === 'S');
check('an alphameric I field: from 10 to 34', field(full, 'CNAME').length === 25 && field(full, 'CNAME').decimalPositions === null);
check('a field nothing defines stays unknown', field(full, 'OTHER').length === null);
check('there is still no length to type in', Writer.setValue(SOURCE, { line: 4 }, 'length', '5').ok === false);
const given = SOURCE.replace(d('OTHER', 6), d('OTHER', 6).slice(0, 14) + '  12' + d('OTHER', 6).slice(18));
check('a length written on the D specification is read and can be changed', field(Model.buildModel(given), 'OTHER').length === 12 && Writer.setValue(given, { line: 8 }, 'length', '9').ok);

setTimeout(async () => {
  console.log('\ndesigner');
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const posted = [];
  const html = webviewHtml('vscode-webview://fake', 'e13e', SOURCE, 'PROG.wsu', 'modern', 'green', 'sfgr');
  const dom = newWebviewDom(html, { beforeParse(window) {
    window.acquireVsCodeApi = () => ({ getState: () => null, setState: () => {}, postMessage: (m) => posted.push(m) });
  } });
  const w = dom.window, doc = w.document;
  const elAt = (line) => Array.from(doc.querySelectorAll('.dspf-field')).find((el) => +el.getAttribute('data-render-line') === line);
  const note = () => { elAt(3).dispatchEvent(new w.MouseEvent('click', { bubbles: true })); return (doc.querySelector('#sfgrWsuLength') || {}).textContent || ''; };
  await tick();
  check('before the members arrive the length is not known', /not known/.test(note()));
  w.dispatchEvent(new w.MessageEvent('message', { data: { type: 'wsuDefinitions', files: [{ name: 'CUSDEF', text: CUSDEF }] } }));
  await tick();
  check('after they arrive it is, and says where from', /Length 25, from an I specification/.test(note()));
  check('  and the field is drawn that wide', elAt(3).textContent.length === 25);
  dom.window.close();
  process.exit(process.exitCode || 0);
}, 300);
