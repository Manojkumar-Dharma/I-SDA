/**
 * E13f - editing the array columns of a WSU D specification in the designer, and the isda.sfgr.dialect setting.
 */
'use strict';
const path = require('path');
const fs = require('fs');
const { check } = require('./helpers/harness');
const { newWebviewDom, webviewHtml } = require('./helpers/common');
const Parser = require('../sfgrParser.js');
const Model = require('../sfgrModel.js');
const pkg = require('../../package.json');

const WSU = fs.readFileSync(path.join(__dirname, '../../docs/sda-reference/source/dspwsuar.dspf36'), 'utf8').replace(/\r\n/g, '\n');
const PLAIN = '     SENTRY\n     DF1       10 2 2   Y\n';

console.log('setting');
const prop = pkg.contributes.configuration.properties['isda.sfgr.dialect'];
check('the setting is contributed, automatic by default', !!prop && prop.default === 'auto' && prop.enum.join() === 'auto,sfgr,wsu');
check('automatic: a source with nothing WSU-only is SFGR', Parser.detectDialect(PLAIN) === 'sfgr');
Parser.setForcedDialect('wsu');
check('forced to WSU', Parser.parse(PLAIN).dialect === 'wsu');
Parser.setForcedDialect('sfgr');
check('forced to SFGR', Parser.parse(WSU).dialect === 'sfgr');
Parser.setForcedDialect('auto');
check('back to automatic', Parser.detectDialect(WSU) === 'wsu');

setTimeout(async () => {
  console.log('\ndesigner');
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const posted = [];
  const format = Model.buildModel(WSU).records[0].name;
  const html = webviewHtml('vscode-webview://fake', 'e13f', WSU, 'T.DSPF36', 'modern', 'green', 'sfgr');
  const dom = newWebviewDom(html, { beforeParse(window) {
    window.acquireVsCodeApi = () => ({ getState: () => null, setState: () => {}, postMessage: (m) => posted.push(m) });
  } });
  const w = dom.window, doc = w.document;
  const elAt = (line, col) => Array.from(doc.querySelectorAll('.dspf-field')).find((el) => +el.getAttribute('data-render-line') === line && +el.getAttribute('data-render-column') === col);
  await tick();
  elAt(5, 6).dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  const input = (k) => doc.querySelector('[data-sfgr-key="' + k + '"]');
  check('an array element shows its array columns', ['elements', 'fill', 'skip', 'space'].every((k) => !!input(k)));
  if (input('elements')) { input('elements').value = '4'; input('elements').dispatchEvent(new w.Event('change', { bubbles: true })); }
  await tick();
  const edit = posted.filter((m) => m.type === 'applyEdit').pop();
  check('changing elements per row writes columns 13 - 14', !!edit && /DARRAYR04R102/.test(edit.text));
  check('  and the array is drawn four to a row', !!edit && Model.buildModel(edit.text).records.find((r) => r.name === format).fields.filter((f) => /^ARRAYR\(/.test(f.name) && f.location.line === 5).length === 4);
  w.dispatchEvent(new w.MessageEvent('message', { data: { type: 'sfgrDialect', value: 'sfgr' } }));
  await tick();
  check('the setting re-reads the source in the designer', !elAt(5, 17));
  dom.window.close();
  Parser.setForcedDialect('auto');
  process.exit(process.exitCode || 0);
}, 300);
