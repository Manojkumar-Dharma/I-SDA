/**
 * E12i - the webview's Content-Security-Policy must allow what the page itself loads. PNG export draws the screen's SVG
 * through an Image with a data: URL; `default-src 'none'` with no img-src blocked it in every real webview. The other
 * page tests remove the policy and jsdom does not enforce it, so this test reads the policy the designers ship.
 */
'use strict';
const path = require('path');
const { check, failureCount } = require('./helpers/harness');
const ScreenPng = require('../screenPng.js');
const { getWebviewHtml } = require(path.join(__dirname, '../../dist/webviewTemplate.js'));
const { getMenuWebviewHtml } = require(path.join(__dirname, '../../dist/menuWebviewTemplate.js'));

function policy(html) {
  const m = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html);
  const out = {};
  (m ? m[1] : '').split(';').map((d) => d.trim()).filter(Boolean).forEach((d) => { const [name, ...values] = d.split(/\s+/); out[name] = values; });
  return out;
}

const scheme = ScreenPng.svgToDataUrl('<svg/>').split(':')[0] + ':';
const pages = [
  ['DDS designer', getWebviewHtml('https://csp.test', 'N', '', 'A.DSPF', 'modern', 'green', 'dds')],
  ['DSPF36 designer', getWebviewHtml('https://csp.test', 'N', '', 'A.DSPF36', 'modern', 'green', 'sfgr')],
  ['menu designer', getMenuWebviewHtml('https://csp.test', 'N', '', '', 'A.MNUDDS', 'AQQ.MNUCMD', 'loaded', 'modern', 'green')],
];
for (const [label, html] of pages) {
  const p = policy(html);
  check(label + ': everything is still denied by default', (p['default-src'] || []).join(' ') === "'none'");
  check(label + ': the image PNG export loads is allowed', (p['img-src'] || []).indexOf(scheme) >= 0);
  check(label + ': no remote images are allowed', (p['img-src'] || []).join(' ') === scheme);
}

process.exit(failureCount() === 0 ? 0 : 1);
