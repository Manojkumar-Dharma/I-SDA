/**
 * E13a - the designer on a WSU display format member: array elements are drawn, and moving, aligning and adding
 * change the right specifications. jsdom on the DSPWSUAR sample.
 */
'use strict';
const path = require('path');
const fs = require('fs');
const { check } = require('./helpers/harness');
const { newWebviewDom, webviewHtml } = require('./helpers/common');
const Model = require('../sfgrModel.js');

const WSU = fs.readFileSync(path.join(__dirname, '../../docs/sda-reference/source/dspwsuar.dspf36'), 'utf8').replace(/\r\n/g, '\n');
const FORMAT = Model.buildModel(WSU).records[0].name;

setTimeout(async () => {
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const posted = [];
  const html = webviewHtml('vscode-webview://fake', 'e13a', WSU, 'T.DSPF36', 'modern', 'green', 'sfgr');
  const dom = newWebviewDom(html, { beforeParse(window) {
    window.acquireVsCodeApi = () => ({ getState: () => null, setState: () => {}, postMessage: (m) => posted.push(m) });
    window.Element.prototype.getBoundingClientRect = function () { return { width: 800, height: 480, left: 0, top: 0, right: 800, bottom: 480, x: 0, y: 0, toJSON() {} }; };
  } });
  const w = dom.window, doc = w.document;
  const $ = (s) => doc.querySelector(s);
  const edits = () => posted.filter((m) => m.type === 'applyEdit');
  const lastText = () => edits()[edits().length - 1].text.replace(/\r\n/g, '\n');
  const choose = () => { $('#recordSelect').value = FORMAT; $('#recordSelect').dispatchEvent(new w.Event('change', { bubbles: true })); };
  const reset = () => { if (edits().length) w.dispatchEvent(new w.MessageEvent('message', { data: { type: 'externalUpdate', text: edits()[edits().length - 1].text } })); w.dispatchEvent(new w.MessageEvent('message', { data: { type: 'externalUpdate', text: WSU } })); posted.length = 0; choose(); };
  const elAt = (line, col) => Array.from(doc.querySelectorAll('.dspf-field')).find((el) => +el.getAttribute('data-render-line') === line && +el.getAttribute('data-render-column') === col);
  const mouse = (target, type, x, y, extra) => target.dispatchEvent(new w.MouseEvent(type, Object.assign({ bubbles: true, clientX: x, clientY: y }, extra || {})));
  const drag = async (el, dx, dy) => { mouse(el, 'mousedown', 100, 100); mouse(w, 'mousemove', 100 + dx, 100 + dy); mouse(w, 'mouseup', 100 + dx, 100 + dy); await tick(); };
  const columnsOf = (t, name) => Model.buildModel(t).records[0].fields.filter((f) => String(f.name).indexOf(name + '(') === 0).map((f) => f.location.line + '/' + f.location.column);
  const changed = (t) => t.split('\n').filter((l, i) => l !== WSU.split('\n')[i]);

  choose();
  check('every element is on the screen', !!elAt(5, 6) && !!elAt(11, 28) && !!elAt(23, 15));

  console.log('drag an element');
  posted.length = 0;
  await drag(elAt(5, 17), 20, 0);
  check('dragging the second element is one edit', edits().length === 1);
  check('  that moves the whole array two columns', columnsOf(lastText(), 'ARRAYR')[0] === '5/8' && columnsOf(lastText(), 'ARRAYR')[1] === '5/19');
  check('  and changes only its D specification', changed(lastText()).length === 1 && /^.{5}D/.test(changed(lastText())[0]) && lastText().split('\n').length === WSU.split('\n').length);
  reset();

  console.log('\nalign');
  mouse(elAt(5, 17), 'click', 0, 0); mouse(elAt(14, 8), 'click', 0, 0, { shiftKey: true });
  posted.length = 0;
  const bottom = $('[data-sfgr-align="bottom"]');
  check('the align buttons show for two entries', !!bottom);
  if (bottom) bottom.click();
  check('align bottom is one edit', edits().length === 1);
  if (edits().length) {
    check('  the array moved as a whole: its start is now on the bottom line', columnsOf(lastText(), 'ARRAYR').slice(0, 4).join() === '14/6,14/17,14/28,16/6');
    check('  and only its D specification changed', changed(lastText()).length === 1 && /^.{5}DARRAYR/.test(changed(lastText())[0]));
  }
  reset();

  console.log('\nproperties');
  mouse(elAt(5, 17), 'click', 0, 0);
  check('a selected element has no resize handle', !elAt(5, 17).querySelector('.sfgr-resize-handle'));
  dom.window.close();
  process.exit(process.exitCode || 0);
}, 300);
