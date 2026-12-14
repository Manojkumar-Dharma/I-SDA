const fs = require('fs');
const path = require('path');

const engineJs = fs.readFileSync(path.join(__dirname, 'dspfEngine.js'), 'utf8');
// KeywordSpec must load before dspfWriter.js - see
// buildWebviewTemplate.js's own matching comment.
const keywordSpecJs = fs.readFileSync(path.join(__dirname, 'keywordSpec.js'), 'utf8');
const writerJs = fs.readFileSync(path.join(__dirname, 'dspfWriter.js'), 'utf8');
const mnuCmdEngineJs = fs.readFileSync(path.join(__dirname, 'mnuCmdEngine.js'), 'utf8');
// IndicatorSim (E3, used here by E3g) reads DspfEngine, so it loads right after it.
const indicatorSimJs = fs.readFileSync(path.join(__dirname, 'indicatorSim.js'), 'utf8');
// E5e: the screen preview export, same load order as buildWebviewTemplate.js.
const screenExportJs = fs.readFileSync(path.join(__dirname, 'screenExport.js'), 'utf8');
const screenPngJs = fs.readFileSync(path.join(__dirname, 'screenPng.js'), 'utf8');
const screenTextJs = fs.readFileSync(path.join(__dirname, 'screenText.js'), 'utf8');
const screenExportUiJs = fs.readFileSync(path.join(__dirname, 'screenExportUi.js'), 'utf8');
const ScreenExportUiNode = require('./screenExportUi.js');
const clientHelpersJs = fs.readFileSync(path.join(__dirname, 'webviewClientHelpers.js'), 'utf8');
const parserBundleJs = fs.readFileSync(path.join(__dirname, '../dist/dspfParser.browser.js'), 'utf8');

// Same JSON-string-constant + token-substitution approach as buildWebviewTemplate.js,
// and for the same reason: the embedded JS source files contain literal backticks in
// their JSDoc comments, which would prematurely terminate a TS template literal.
const NONCE_TOKEN = '%%MNU_NONCE%%';
const CSP_TOKEN = '%%MNU_CSP_SOURCE%%';
const FILENAME_TOKEN = '%%MNU_FILENAME%%';
const INITIAL_SOURCE_JSON_TOKEN = '%%MNU_INITIAL_SOURCE_JSON%%';
const INITIAL_COMMAND_JSON_TOKEN = '%%MNU_INITIAL_COMMAND_JSON%%';
const COMMAND_STATUS_JSON_TOKEN = '%%MNU_COMMAND_STATUS_JSON%%';
const COMMAND_FILENAME_JSON_TOKEN = '%%MNU_COMMAND_FILENAME_JSON%%';
// Same 'modern'/'classic' toggle as the DSPF designer (buildWebviewTemplate.js) -
// shares the same extension-globalState key, so switching styles in either
// designer applies to both. See that file's UI_STYLE_TOKEN comment for why
// this is baked into the initial HTML rather than only set client-side.
const UI_STYLE_TOKEN = '%%MNU_UI_STYLE%%';
// Same 'green'/'amber'/'cyan'/'violet'/'white' accent color as the DSPF
// designer (Task L56 added 'white' and made it theme BOTH UI styles, not
// modern-only), shared via the same extension-globalState key - see that
// file's UI_THEME_TOKEN comment for the full explanation.
const UI_THEME_TOKEN = '%%MNU_UI_THEME%%';

const htmlTemplate = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src ${CSP_TOKEN} 'unsafe-inline'; script-src 'nonce-${NONCE_TOKEN}';" />
<title>Menu Design</title>
<style>
  :root {
    --bg: #0b0f0d; --panel: #111815; --panel-border: #23312b; --ink: #cfe8d8; --ink-dim: #6f8c7d;
    --accent: #33ff66; --accent-rgb: 51, 255, 102; --warn: #ff8a5c;
    --mono: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
    --ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);
    /* Task L56: see buildWebviewTemplate.js's copy of this comment - both
       --accent (the MNUDDS screen preview's own default text color,
       classic UI included) and --chrome-accent (panel chrome) are now
       themed together, no longer split. */
    --chrome-accent: var(--accent);
    --chrome-accent-rgb: var(--accent-rgb);
  }
  * { box-sizing: border-box; }
  /* Bug fix: body used to be "min-height: 100vh" (unbounded) with the three
     grid columns (aside / main / .options-panel) each individually marked
     "overflow-y: auto"/"overflow: auto" - but that overflow rule is INERT
     unless a column's own height is actually CONSTRAINED to something
     smaller than its content. Since nothing here bounded it, a menu with
     enough options to overflow the viewport (the Options panel's
     .options-list grows one row per option - common for a real menu) just
     made the whole BODY grow taller than the viewport instead, so the
     browser's own page-level scrollbar took over and scrolled ALL THREE
     columns together as one unit - scrolling to see more options dragged
     the screen preview in main up and out of view right along with it,
     even though nothing about the preview itself needed to move. Pinning
     body to the actual viewport height (not just a minimum) and clipping
     it is what makes each column's own "overflow-y: auto" actually take
     effect - now every column scrolls independently within its own space,
     and the screen preview stays put while the options list scrolls. */
  html, body { height: 100vh; overflow: hidden; }
  body { margin: 0; background: var(--bg); color: var(--ink); font-family: var(--mono); display: grid; grid-template-columns: 200px 1fr 340px; }
  aside, .options-panel { background: var(--panel); border-right: 1px solid var(--panel-border); padding: 16px; overflow-y: auto; min-height: 0; }
  .options-panel { border-right: none; border-left: 1px solid var(--panel-border); }
  h1 { font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ink-dim); margin: 0 0 4px; }
  h2 { font-size: 16px; margin: 0 0 14px; color: var(--chrome-accent); font-weight: 600; }
  select { width: 100%; background: #0d1310; color: var(--ink); border: 1px solid var(--panel-border); border-radius: 4px; padding: 6px 8px; font-family: var(--mono); font-size: 13px; }
  main { padding: 30px; display: flex; flex-direction: column; align-items: center; gap: 14px; overflow: auto; min-height: 0; }
  .screen-frame { background: #050705; border: 1px solid #1c2a22; border-radius: 4px; padding: 20px; box-shadow: inset 0 0 40px rgba(0,0,0,0.6); }
  .dspf-screen { display: grid; font-family: var(--mono); font-size: 14px; line-height: 1.4em; position: relative; }
  /* COLOR keywords (and DSPATR RI reverse) are applied by renderFieldDiv
     (dspfEngine.js) as --dspf-fg on the element's inline style. Both
     .dspf-field and .dspf-constant must read that custom property so a
     COLOR(BLU) etc. on a menu option constant is actually visible in the
     canvas preview. .dspf-reverse must read --dspf-fg rather than
     currentColor for the same reason fixed in the DSPF designer: currentColor
     resolves against the final cascaded color (forced to #050705 by
     !important), so background and text would both be near-black. */
  .dspf-field { white-space: pre; color: var(--dspf-fg, var(--accent)); user-select: none; border: 1px solid transparent; position: relative; z-index: 1; }
  .dspf-constant { color: var(--dspf-fg, #b7c9bf); }
  .dspf-hi { filter: brightness(1.6); font-weight: 600; }
  .dspf-reverse { background: var(--dspf-fg, var(--accent)); color: #050705 !important; }
  .dspf-underline { text-decoration: underline; }
  .dspf-blink { animation: dspf-blink 1s steps(1) infinite; }
  .dspf-protect { opacity: 0.65; }
  /* Field usage — mirrors the DSPF designer's own rules (see buildWebviewTemplate.js).
     Input (I) / Both (B): underlined. Output (O): no underline. */
  .dspf-field.dspf-usage-i,
  .dspf-field.dspf-usage-b { text-decoration: underline; text-underline-offset: 3px; }
  @keyframes dspf-blink { 50% { opacity: 0; } }
  .dspf-subfile-row { background: rgba(var(--accent-rgb),0.04); }
  .dspf-field.dspf-cntfld { display: flex; flex-direction: column; white-space: normal; z-index: 1; }
  .dspf-cntfld-line { line-height: 1.4em; }
  .dspf-window-msgline {
    white-space: pre; color: var(--warn); background: rgba(255,138,92,0.1);
    pointer-events: none; z-index: 1; overflow: hidden;
  }
  .dspf-window-border {
    position: relative; border: 2px solid #3a5a45; background: #0a0f0c; border-radius: 2px;
    box-shadow: 3px 3px 0 rgba(0,0,0,0.5); pointer-events: none; z-index: 0;
  }
  .dspf-window-title {
    position: absolute; top: -1px; left: 8px; transform: translateY(-50%);
    background: #0a0f0c; padding: 0 6px; font-size: 11px; color: var(--ink-dim);
  }
  .status { color: var(--ink-dim); font-size: 11px; }
  .cmd-status-link { cursor: pointer; text-decoration: underline dotted; }
  .cmd-status-link:hover { color: var(--chrome-accent); }
  .warn { color: var(--warn); font-size: 12px; margin-top: 8px; }
  /* Task L18 - "IBM i: Connected/Not connected/Not installed" badge, ported
     verbatim (styling and reasoning) from the DSPF designer's own
     buildWebviewTemplate.js - Compile Menu (CRTMNU) is this designer's own
     Code-for-i-dependent action, same "find out upfront, not after a
     failed click" motivation. */
  .codefori-badge {
    display: block; font-size: 11px; padding: 5px 8px; margin-bottom: 10px;
    border-radius: 4px; border: 1px solid var(--panel-border); color: var(--ink-dim);
  }
  .codefori-badge.connected { color: var(--chrome-accent); border-color: var(--chrome-accent); background: #142018; }
  .codefori-badge.disconnected { color: var(--warn); border-color: var(--warn); }
  .codefori-badge.unknown { color: var(--ink-dim); border-color: var(--panel-border); }
  /* Task M3 - confirmation dialog for a menu option delete with likely
     references elsewhere (findLikelyNameReferences scan), same shape and
     class names as the DSPF designer's own commitDelete confirmation
     dialog - ported verbatim rather than reinvented, since both webviews
     are otherwise styled from the same design language. */
  .confirm-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.55); display: flex; align-items: center; justify-content: center; z-index: 1000; }
  .confirm-dialog { background: var(--panel); border: 1px solid var(--warn); border-radius: 6px; padding: 18px; max-width: 380px; font-family: var(--mono); }
  .confirm-dialog-title { color: var(--warn); font-size: 13px; font-weight: 600; margin-bottom: 8px; }
  .confirm-dialog-body { font-size: 12px; color: var(--ink); line-height: 1.5; margin-bottom: 14px; }
  .confirm-dialog-actions { display: flex; gap: 8px; justify-content: flex-end; }
  .confirm-dialog-actions button.danger { color: var(--warn); border-color: var(--warn); }
  .empty-state { color: var(--ink-dim); font-size: 13px; line-height: 1.5; }
  .section-label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--ink-dim); margin: 0 0 10px; }

  /* Options panel */
  .options-panel { display: flex; flex-direction: column; padding: 16px 14px; }
  .options-panel-header { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 6px; }
  .options-panel-header h2 { margin: 0; }
  /* Left/right panel hide/minimize - same fix and same reasoning as the
     DSPF designer's own .panel-toggle-btn/.panel-collapsed pair (see
     buildWebviewTemplate.js): a 27x132 *DS4 menu is wider than either
     side panel really needs to be permanently docked at, so collapsing
     either one frees up room for the screen preview. */
  .panel-toggle-btn {
    position: sticky; top: 0; display: block; width: 100%; background: var(--panel); color: var(--ink-dim);
    border: none; border-bottom: 1px solid var(--panel-border); cursor: pointer; padding: 6px 0;
    font-family: var(--mono); font-size: 12px; z-index: 2; margin-bottom: 10px;
  }
  .panel-toggle-btn:hover { color: var(--chrome-accent); }
  aside.panel-collapsed, .options-panel.panel-collapsed { padding: 0; overflow: hidden; }
  .panel-collapsed .panel-body { display: none; }
  .panel-collapsed .panel-toggle-btn { margin-bottom: 0; writing-mode: vertical-rl; height: 100%; padding: 10px 0; }
  .option-count { font-size: 10px; color: var(--ink-dim); background: #0d1310; border: 1px solid var(--panel-border); border-radius: 10px; padding: 2px 9px; white-space: nowrap; }
  /* Task M8 - same "Track modifications" checkbox + tag box the DSPF
     designer's own props panel has (Task L38, buildWebviewTemplate.js) -
     identical markup/behavior, ported into commitMenuSourceChange's own
     single choke point (see that function's own doc comment) instead of
     the DSPF designer's commitSourceChange. .compare-toggle isn't defined
     anywhere else in THIS file (it's a DSPF-designer-only class there),
     so both rules are copied here rather than assuming a shared stylesheet. */
  .mod-tracking-row { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
  .mod-tracking-row .compare-toggle { margin-top: 0; white-space: nowrap; }
  .mod-tracking-row input[type="text"] { flex: 1; min-width: 0; }
  .mod-tracking-row input[type="text"]:disabled { opacity: 0.5; }
  .mod-tracking-seq-row { margin: -4px 0 12px; }
  .mod-tracking-seq-row.hidden { display: none; }
  .compare-toggle { display: flex; align-items: center; gap: 8px; font-size: 12px; cursor: pointer; margin-top: 4px; color: var(--ink-dim); }
  .compare-toggle input { accent-color: var(--warn); }
  .options-hint { font-size: 11px; color: var(--ink-dim); line-height: 1.5; margin-bottom: 14px; }
  .options-list { display: flex; flex-direction: column; gap: 8px; margin-bottom: 16px; }

  .option-row {
    display: flex; align-items: flex-start; gap: 8px;
    background: #0d1310; border: 1px solid var(--panel-border); border-radius: 6px;
    padding: 9px 10px 9px 6px; cursor: grab;
    transition: border-color 0.12s ease, background-color 0.12s ease;
  }
  .option-row:hover { border-color: #33553f; }
  .option-row.drag-over { border-color: var(--chrome-accent); background: rgba(var(--chrome-accent-rgb), 0.07); }
  .option-row.dragging { opacity: 0.4; }
  .option-drag-handle { flex: 0 0 12px; color: var(--ink-dim); font-size: 12px; line-height: 1.6; padding-top: 5px; user-select: none; text-align: center; letter-spacing: -1px; }
  .option-num-badge {
    flex: 0 0 26px; height: 26px; border-radius: 50%; background: #142018; border: 1px solid #2c4335;
    color: var(--chrome-accent); font-weight: 700; font-size: 11px; display: flex; align-items: center; justify-content: center;
  }
  .option-fields { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
  .option-field-label { font-size: 9px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--ink-dim); }
  .option-delete-btn { flex: 0 0 auto; align-self: flex-start; background: #1a1010; color: var(--warn); border: 1px solid var(--panel-border); padding: 4px 8px; font-family: var(--mono); font-size: 13px; cursor: pointer; line-height: 1; }
  .option-delete-btn:hover { border-color: var(--warn); }
  .option-copy-btn { flex: 0 0 auto; align-self: flex-start; background: #142018; color: var(--ink); border: 1px solid var(--panel-border); padding: 4px 8px; font-family: var(--mono); font-size: 13px; cursor: pointer; line-height: 1; }
  .option-copy-btn:hover { border-color: var(--chrome-accent); }
  .option-label-input {
    width: 100%; background: #050705; color: var(--ink); border: 1px solid var(--panel-border); border-radius: 3px;
    padding: 5px 7px; font-family: var(--mono); font-size: 12px;
  }
  .option-label-input:focus { border-color: var(--chrome-accent); outline: none; }
  .option-cmd-row { display: flex; align-items: center; gap: 6px; }
  .option-msg-line { font-size: 10px; margin-top: 3px; color: var(--ink-dim); }
  .option-msg-differs, .option-msg-orphan { color: var(--warn); }
  .option-msg-line button { font-size: 10px; padding: 1px 6px; margin-left: 6px; }
  .option-cmd-prompt { color: var(--ink-dim); font-size: 10px; flex: 0 0 auto; letter-spacing: 0.03em; }
  .option-cmd {
    flex: 1; min-width: 0; background: #050705; color: var(--chrome-accent); border: 1px solid var(--panel-border); border-radius: 3px;
    padding: 5px 7px; font-family: var(--mono); font-size: 12px;
  }
  .option-cmd:focus { border-color: var(--chrome-accent); outline: none; }
  .option-cmd::placeholder { color: #3d5346; }

  .add-option { border: 1px dashed var(--panel-border); border-radius: 6px; padding: 12px; }
  .add-option-header { font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--ink-dim); margin-bottom: 10px; }
  .add-option-row { display: flex; gap: 6px; margin-bottom: 8px; }
  .add-option-num { flex: 0 0 46px; background: #0d1310; color: var(--ink); border: 1px solid var(--panel-border); border-radius: 4px; padding: 6px 6px; font-family: var(--mono); font-size: 12px; }
  .add-option-label { flex: 1; min-width: 0; background: #0d1310; color: var(--ink); border: 1px solid var(--panel-border); border-radius: 4px; padding: 6px 8px; font-family: var(--mono); font-size: 12px; }
  .add-option-pos { flex: 1; min-width: 0; background: #0d1310; color: var(--ink-dim); border: 1px solid var(--panel-border); border-radius: 4px; padding: 6px 8px; font-family: var(--mono); font-size: 12px; }
  .add-option-pos:focus { color: var(--ink); border-color: var(--chrome-accent); outline: none; }
  .add-option-btn { width: 100%; background: #142018; color: var(--chrome-accent); border: 1px solid var(--panel-border); border-radius: 4px; padding: 7px 8px; font-family: var(--mono); font-size: 12px; cursor: pointer; }
  .add-option-btn:hover { border-color: var(--chrome-accent); }
  .add-option-btn:disabled { opacity: 0.5; cursor: default; }
  .add-option-error { color: var(--warn); font-size: 11px; margin-top: 6px; min-height: 1.3em; }
  .compile-btn { width: 100%; background: #142018; color: var(--chrome-accent); border: 1px solid var(--chrome-accent); border-radius: 4px; padding: 9px 8px; font-family: var(--mono); font-size: 12px; cursor: pointer; }
  .export-group { display: flex; gap: 6px; margin: 0 0 10px; }
  .export-group .export-btn { flex: 1 1 auto; }
  .export-group .export-more { flex: 0 0 96px; min-width: 0; }
  .save-btn { background: #142018; color: var(--chrome-accent); border: 1px solid var(--chrome-accent); border-radius: 4px; padding: 9px 8px; font-family: var(--mono); font-size: 12px; cursor: pointer; font-weight: 600; }
  .save-btn-dirty { background: #2a2410; color: var(--warn); border-color: var(--warn); animation: isda-save-pulse 1.8s ease-in-out infinite; }
  @keyframes isda-save-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.7; } }
  .compile-btn:hover { background: #1b2c22; }
  .rename-row { display: flex; gap: 6px; margin-top: 8px; }
  .rename-input { flex: 1; min-width: 0; background: #0d1310; color: var(--ink); border: 1px solid var(--panel-border); border-radius: 4px; padding: 6px 8px; font-family: var(--mono); font-size: 12px; }
  .rename-btn { background: #142018; color: var(--chrome-accent); border: 1px solid var(--panel-border); border-radius: 4px; padding: 6px 8px; font-family: var(--mono); font-size: 11px; cursor: pointer; }
  .rename-btn:hover { border-color: var(--chrome-accent); }
  .keyword-chip { display: inline-flex; align-items: center; gap: 6px; background: #0d1310; border: 1px solid var(--panel-border); padding: 3px 6px; border-radius: 3px; font-size: 11px; margin: 2px 4px 2px 0; }
  .keyword-chip button { padding: 0 4px; font-size: 11px; border: none; background: transparent; color: var(--warn); }
  .two-col { display: flex; gap: 6px; }
  .two-col > * { flex: 1; min-width: 0; }
  button.secondary { background: #142018; color: var(--ink); border: 1px solid var(--panel-border); padding: 6px 8px; font-family: var(--mono); font-size: 11px; cursor: pointer; border-radius: 3px; }
  button.secondary:hover { border-color: var(--chrome-accent); }
  .cond-group { border: 1px solid var(--panel-border); border-radius: 3px; padding: 6px 8px; margin-bottom: 6px; }
  .cond-group-label { font-size: 10px; color: var(--ink-dim); margin-bottom: 4px; }
  .cond-add-row { display: flex; align-items: center; gap: 4px; margin-top: 4px; }
  .cond-add-row label { font-size: 11px; display: flex; align-items: center; gap: 2px; }
  .cond-add-row input.cond-ind-num { width: 36px; background: #0d1310; color: var(--ink); border: 1px solid var(--panel-border); padding: 3px 4px; font-family: var(--mono); font-size: 11px; }
  .cond-group > button.cond-group-remove { display: block; margin-top: 6px; font-size: 11px; }
  .option-cond-toggle, .option-style-toggle { font-size: 10px; color: var(--ink-dim); cursor: pointer; user-select: none; margin-top: 6px; margin-right: 4px; padding: 4px 6px; border: 1px solid var(--panel-border); border-radius: 3px; text-transform: uppercase; letter-spacing: 0.05em; display: inline-block; }
  .option-cond-toggle:hover, .option-style-toggle:hover { color: var(--chrome-accent); border-color: var(--chrome-accent); }
  .option-cond-body, .option-style-body { margin-top: 6px; padding: 8px; border: 1px solid var(--panel-border); border-top: none; border-radius: 0 0 3px 3px; }
  .hidden { display: none; }
  .kw-row { margin-bottom: 4px; }
  .kw-row-main { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
  .kw-cond-toggle { font-size: 10px; color: var(--ink-dim); cursor: pointer; user-select: none; }
  .kw-cond-toggle:hover { color: var(--chrome-accent); }
  .kw-cond-body { margin: 4px 0 8px 0; padding-left: 8px; border-left: 2px solid var(--panel-border); }
  .file-attrs-toggle { font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--ink-dim); cursor: pointer; user-select: none; margin-top: 20px; padding: 6px 8px; border: 1px solid var(--panel-border); border-radius: 3px; }
  .file-attrs-toggle:hover { color: var(--chrome-accent); border-color: var(--chrome-accent); }
  .hint-small { font-size: 10px; color: var(--warn); margin-top: 4px; min-height: 0; }
  .hint-small:empty { display: none; }
  .file-attrs-body { margin-top: 0; padding: 8px; border: 1px solid var(--panel-border); border-top: none; border-radius: 0 0 3px 3px; }

  /* ---------------------------------------------------------------------
   * "Modern" UI style layer - see buildWebviewTemplate.js for the full
   * explanation; identical mechanism, mirrored here for the menu designer's
   * own class names. .dspf-* grid-emulation classes are untouched in both
   * styles, same as the DSPF designer.
   * --------------------------------------------------------------------- */
  .ui-style-toggle {
    width: 100%; background: var(--panel); color: var(--ink-dim); border: 1px solid var(--panel-border);
    border-radius: 3px; padding: 5px 9px; font-family: var(--mono); font-size: 11px; cursor: pointer;
  }
  .ui-style-toggle:hover { color: var(--chrome-accent); border-color: var(--chrome-accent); }

  body[data-ui-style="modern"] button,
  body[data-ui-style="modern"] .rename-btn,
  body[data-ui-style="modern"] .option-delete-btn,
  body[data-ui-style="modern"] .option-copy-btn,
  body[data-ui-style="modern"] .add-option-btn,
  body[data-ui-style="modern"] .compile-btn,
  body[data-ui-style="modern"] button.secondary {
    transition: transform 160ms var(--ease-out), background-color 160ms var(--ease-out),
      border-color 160ms var(--ease-out), color 160ms var(--ease-out);
  }
  body[data-ui-style="modern"] button:active:not(:disabled) { transform: scale(0.97); }

  body[data-ui-style="modern"] select,
  body[data-ui-style="modern"] .rename-input,
  body[data-ui-style="modern"] .option-label-input,
  body[data-ui-style="modern"] .option-cmd,
  body[data-ui-style="modern"] .add-option-num,
  body[data-ui-style="modern"] .add-option-label,
  body[data-ui-style="modern"] .add-option-pos,
  body[data-ui-style="modern"] .cond-add-row input.cond-ind-num {
    transition: border-color 150ms var(--ease-out), color 150ms var(--ease-out);
  }

  body[data-ui-style="modern"] button:focus-visible,
  body[data-ui-style="modern"] select:focus-visible,
  body[data-ui-style="modern"] input:focus-visible {
    outline: 2px solid var(--chrome-accent); outline-offset: 1px;
  }

  body[data-ui-style="modern"] .option-row,
  body[data-ui-style="modern"] .keyword-chip,
  body[data-ui-style="modern"] .cond-group,
  body[data-ui-style="modern"] .option-cond-toggle,
  body[data-ui-style="modern"] .option-style-toggle,
  body[data-ui-style="modern"] .kw-cond-toggle,
  body[data-ui-style="modern"] .file-attrs-toggle {
    transition: border-color 150ms var(--ease-out), color 150ms var(--ease-out), background-color 150ms var(--ease-out);
  }
  body[data-ui-style="modern"] .option-cond-body:not(.hidden),
  body[data-ui-style="modern"] .option-style-body:not(.hidden),
  body[data-ui-style="modern"] .file-attrs-body:not(.hidden) {
    animation: isda-fade-in 150ms var(--ease-out);
  }
  @keyframes isda-fade-in { from { opacity: 0; } to { opacity: 1; } }

  /* Static (non-interaction) differences - see buildWebviewTemplate.js's
     copy of this comment for why these exist alongside the transition
     rules above. */
  body[data-ui-style="modern"] .keyword-chip {
    border-radius: 10px;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
  }
  body[data-ui-style="modern"] .section-label {
    border-left: 2px solid var(--chrome-accent);
    padding-left: 6px;
  }
  body[data-ui-style="modern"] button:not(.ui-style-toggle) {
    box-shadow: 0 1px 0 rgba(0, 0, 0, 0.3);
  }
  body[data-ui-style="modern"] .option-row {
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
  }
  body[data-ui-style="modern"] aside {
    box-shadow: 0 0 12px rgba(0, 0, 0, 0.25);
  }

  /* Task L56: Accent color themes - BOTH UI styles now. See
     buildWebviewTemplate.js's copy of this comment for the full
     explanation; identical mechanism here. Both controls live in the
     aside's "UI Settings" section (see below) rather than floating over
     the page, and the row is no longer hidden in classic mode - see the
     :root comment above for why classic now cares about this too. */
  .ui-theme-select { width: 100%; }
  body[data-ui-theme="amber"] { --accent: #ffb347; --accent-rgb: 255, 179, 71; --chrome-accent: #ffb347; --chrome-accent-rgb: 255, 179, 71; }
  body[data-ui-theme="cyan"] { --accent: #33d9ff; --accent-rgb: 51, 217, 255; --chrome-accent: #33d9ff; --chrome-accent-rgb: 51, 217, 255; }
  body[data-ui-theme="violet"] { --accent: #b366ff; --accent-rgb: 179, 102, 255; --chrome-accent: #b366ff; --chrome-accent-rgb: 179, 102, 255; }
  body[data-ui-theme="white"] { --accent: #f2f6f4; --accent-rgb: 242, 246, 244; --chrome-accent: #f2f6f4; --chrome-accent-rgb: 242, 246, 244; }
</style>
</head>
<body data-ui-style="${UI_STYLE_TOKEN}" data-ui-theme="${UI_THEME_TOKEN}">
<aside>
  <button class="panel-toggle-btn" id="leftPanelToggle" title="Hide this panel">&#9664; Hide panel</button>
  <div class="panel-body" id="leftPanelBody">
  <h1>IBM i · MNUDDS</h1>
  <h2>Menu Design</h2>
  <div class="codefori-badge unknown" id="codeForIBadge" title="Whether the Code for IBM i extension is installed and connected. Compile Menu (CRTMNU) needs a live connection.">IBM i: checking…</div>
  <button id="saveDocBtn" class="save-btn" style="width:100%;margin-bottom:10px;" title="Save this file to disk (Ctrl+S/Cmd+S works too - this button exists because a webview panel doesn't show VS Code's own dirty-tab dot)">&#128190; Save</button>
  ${ScreenExportUiNode.controlsHtml('')}
  <div class="section-label">Record</div>
  <select id="recordSelect"></select>
  <div class="rename-row">
    <input type="text" class="rename-input" id="recordNameInput" />
    <button class="rename-btn" id="recordRenameBtn">Rename</button>
  </div>
  <div class="add-option-error" id="recordRenameError"></div>
  <button id="recordCopyBtn" class="secondary" style="width:100%;margin-top:8px;">Copy record</button>
  <button id="recordDeleteBtn" class="secondary" style="width:100%;margin-top:6px;color:var(--warn);">Delete record</button>
  <div class="rename-row" style="margin-top:12px;">
    <input type="text" class="rename-input" id="newRecordName" placeholder="New record name" maxlength="10" />
    <button class="rename-btn" id="newRecordBtn">+ Add record</button>
  </div>
  <div class="add-option-error" id="newRecordError"></div>
  <div class="file-attrs-toggle" id="indicatorSimToggle">Indicator simulator &#x25b4;</div>
  <div class="file-attrs-body" id="indicatorList"></div>
  <div class="file-attrs-toggle" id="fileAttrsToggle">File attributes &#x25be;</div>
  <div class="file-attrs-body hidden" id="fileAttrsBody"></div>
  <div class="status" id="cmdStatus" style="margin-top:20px;"></div>
  <button class="compile-btn" id="compileBtn" style="margin-top:20px;">Compile Menu (CRTMNU)</button>
  <div class="status" style="margin-top:6px;">Runs CRTDSPF, rebuilds the message file, then CRTMNU on your connected IBM i. Requires Code for i.</div>
  <details style="margin-top:20px;border:1px solid var(--panel-border);border-radius:3px;">
    <summary style="cursor:pointer;padding:6px 8px;font-size:10px;text-transform:uppercase;letter-spacing:0.05em;color:var(--ink-dim);">&#9881; UI Settings</summary>
    <div style="padding:8px;">
      <div style="margin-bottom:10px;">
        <label style="display:block;font-size:10px;color:var(--ink-dim);text-transform:uppercase;letter-spacing:0.05em;margin-bottom:4px;">Style</label>
        <button class="ui-style-toggle" id="uiStyleToggle" title="Switch UI style"></button>
      </div>
      <div id="uiThemeRow">
        <label style="display:block;font-size:10px;color:var(--ink-dim);text-transform:uppercase;letter-spacing:0.05em;margin-bottom:4px;">Accent color</label>
        <select class="ui-theme-select" id="uiThemeSelect" title="Accent color (Task L56 - screen default color in classic UI, panel chrome in New UI)">
          <option value="green">Green</option>
          <option value="amber">Amber</option>
          <option value="cyan">Cyan</option>
          <option value="violet">Violet</option>
          <option value="white">White</option>
        </select>
      </div>
    </div>
  </details>
  </div>
</aside>
<main>
  <div class="screen-frame"><div id="screenOutput"></div></div>
  <div class="status">This is the menu layout as it will appear on the 5250 screen. Edit which command each numbered option runs in the panel on the right.</div>
</main>
<div class="options-panel" id="optionsPanel">
  <button class="panel-toggle-btn" id="rightPanelToggle" title="Hide this panel">Hide panel &#9654;</button>
  <div class="panel-body" id="rightPanelBody">
  <div class="options-panel-header">
    <h2 style="font-size:13px;">Options</h2>
    <span class="option-count" id="optionCount"></span>
  </div>
  <div class="mod-tracking-row">
    <label class="compare-toggle"><input type="checkbox" id="modTrackingToggle" /> Track modifications</label>
    <input type="text" id="modTrackingTagInput" placeholder="Tag (10 chars)" maxlength="10" autocomplete="off" title="Written to columns 81-90 of every new/changed source line while tracking is on - past what the DDS compiler reads (or to columns 1-5, max 5 characters, when the columns 1-5 toggle below is on). Session-only; doesn't change the isda.modificationTag setting." />
  </div>
  <div class="mod-tracking-seq-row hidden" id="modTrackingSeqRow">
    <label class="compare-toggle"><input type="checkbox" id="modTrackingSeqToggle" /> Tag in columns 1-5</label>
  </div>
  <div class="options-hint">Each option's number, text, and command. Drag ⣿ to swap two options.</div>
  <div class="options-hint hidden" id="menuMessageSummary"></div>
  <div class="options-list" id="optionsBody"></div>
  <div class="add-option">
    <div class="add-option-header">+ Add a new option</div>
    <div class="add-option-row">
      <input type="text" class="add-option-num" id="addOptionNum" placeholder="#" inputmode="numeric" />
      <input type="text" class="add-option-label" id="addOptionLabel" placeholder="Option text, e.g. Sign off" />
    </div>
    <div class="add-option-row">
      <input type="text" class="add-option-pos" id="addOptionRow" placeholder="Row" inputmode="numeric" title="Screen row - pre-filled with a suggested spot, edit to choose your own" />
      <input type="text" class="add-option-pos" id="addOptionCol" placeholder="Col" inputmode="numeric" title="Screen column - pre-filled with a suggested spot, edit to choose your own" />
    </div>
    <button class="add-option-btn" id="addOptionBtn">+ Add option</button>
    <div class="add-option-error" id="addOptionError"></div>
  </div>
  </div>
</div>

<script nonce="${NONCE_TOKEN}">${parserBundleJs}</script>
<script nonce="${NONCE_TOKEN}">${keywordSpecJs}</script>
<script nonce="${NONCE_TOKEN}">${engineJs}</script>
<script nonce="${NONCE_TOKEN}">${indicatorSimJs}</script>
<script nonce="${NONCE_TOKEN}">${screenExportJs}</script>
<script nonce="${NONCE_TOKEN}">${screenPngJs}</script>
<script nonce="${NONCE_TOKEN}">${screenTextJs}</script>
<script nonce="${NONCE_TOKEN}">${screenExportUiJs}</script>
<script nonce="${NONCE_TOKEN}">${writerJs}</script>
<script nonce="${NONCE_TOKEN}">${mnuCmdEngineJs}</script>
<script nonce="${NONCE_TOKEN}">${clientHelpersJs}</script>
<script nonce="${NONCE_TOKEN}">
  const vscode = acquireVsCodeApi();

  // UI style toggle - identical mechanism to the DSPF designer (see that
  // file's own copy of this block for the full explanation). Shares the
  // same extension-globalState key, so this stays in sync with the DSPF
  // designer's toggle across both editors.
  (function () {
    const toggleBtn = document.getElementById('uiStyleToggle');
    function labelFor(style) {
      return style === 'modern' ? 'Classic UI' : 'New UI \u2728';
    }
    let uiStyle = (vscode.getState() && vscode.getState().uiStyle) || document.body.dataset.uiStyle || 'modern';
    document.body.dataset.uiStyle = uiStyle;
    toggleBtn.textContent = labelFor(uiStyle);
    toggleBtn.title = uiStyle === 'modern'
      ? 'Switch back to the classic (no-animation) look'
      : 'Try the new animated look';
    toggleBtn.addEventListener('click', () => {
      uiStyle = uiStyle === 'modern' ? 'classic' : 'modern';
      document.body.dataset.uiStyle = uiStyle;
      toggleBtn.textContent = labelFor(uiStyle);
      toggleBtn.title = uiStyle === 'modern'
        ? 'Switch back to the classic (no-animation) look'
        : 'Try the new animated look';
      vscode.setState(Object.assign({}, vscode.getState(), { uiStyle }));
      vscode.postMessage({ type: 'setUiStyle', value: uiStyle });
    });
  })();

  (function () {
    const select = document.getElementById('uiThemeSelect');
    let uiTheme = (vscode.getState() && vscode.getState().uiTheme) || document.body.dataset.uiTheme || 'green';
    document.body.dataset.uiTheme = uiTheme;
    select.value = uiTheme;
    select.addEventListener('change', () => {
      uiTheme = select.value;
      document.body.dataset.uiTheme = uiTheme;
      vscode.setState(Object.assign({}, vscode.getState(), { uiTheme }));
      vscode.postMessage({ type: 'setUiTheme', value: uiTheme });
    });
  })();

  let sourceText = ${INITIAL_SOURCE_JSON_TOKEN};
  let commandText = ${INITIAL_COMMAND_JSON_TOKEN};
  const commandStatus = ${COMMAND_STATUS_JSON_TOKEN};
  const commandFileName = ${COMMAND_FILENAME_JSON_TOKEN};
  let model = DspfParser.parseDspf(sourceText);
  let cmdModel = MnuCmdEngine.parseMnuCmd(commandText);

  // Task M8 - same session-only modification-tracking state the DSPF
  // designer's own props panel keeps (Task L38, buildWebviewTemplate.js's
  // own copy of these three variables) - starts off/blank until the
  // 'modTrackingConfig' message (sent by MenuDesignerEditorProvider on
  // 'ready', mirroring DspfDesignerEditorProvider's own sendModTrackingConfig
  // in extension.ts) supplies the isda.trackSourceModifications/
  // isda.modificationTag settings' current values as a STARTING point only -
  // never written back to the settings themselves.
  let modTrackingEnabled = false;
  let modTrackingTag = '';
  // 'end' = columns 81-90 (up to 10 characters); 'sequence' = columns 1-5 (up to 5).
  let modTrackingPosition = 'end';
  // True once the person has touched either control directly - after that,
  // a later 'modTrackingConfig' push (e.g. a live settings.json edit) no
  // longer overwrites their in-session choice. Same convention as the DSPF
  // designer's own modTrackingSessionTouched.
  let modTrackingSessionTouched = false;

  // Left/right side-panel hide controls - same fix and same reasoning as
  // the DSPF designer's own copy of this block (buildWebviewTemplate.js):
  // collapsing either panel frees up horizontal space for the screen
  // preview on wide-but-short layouts (a 27x132 *DS4 menu is wider than
  // either panel needs to be permanently docked at). Session-only (not
  // persisted across reopens); collapsing just shrinks the grid column to
  // the toggle button's own width and hides everything else in that panel
  // via .panel-body.
  const leftPanelToggle = document.getElementById('leftPanelToggle');
  const rightPanelToggle = document.getElementById('rightPanelToggle');
  const asideEl = document.querySelector('aside');
  const optionsPanelEl = document.getElementById('optionsPanel');
  let leftPanelCollapsed = false;
  let rightPanelCollapsed = false;
  function applyPanelCollapse() {
    asideEl.classList.toggle('panel-collapsed', leftPanelCollapsed);
    optionsPanelEl.classList.toggle('panel-collapsed', rightPanelCollapsed);
    document.body.style.gridTemplateColumns =
      (leftPanelCollapsed ? '28px' : '200px') + ' 1fr ' + (rightPanelCollapsed ? '28px' : '340px');
    leftPanelToggle.textContent = leftPanelCollapsed ? '\u25B6' : '\u25C0 Hide panel';
    leftPanelToggle.title = leftPanelCollapsed ? 'Show record/option panel' : 'Hide this panel';
    rightPanelToggle.textContent = rightPanelCollapsed ? '\u25C0' : 'Hide panel \u25B6';
    rightPanelToggle.title = rightPanelCollapsed ? 'Show options panel' : 'Hide this panel';
  }
  leftPanelToggle.addEventListener('click', () => {
    leftPanelCollapsed = !leftPanelCollapsed;
    applyPanelCollapse();
  });
  rightPanelToggle.addEventListener('click', () => {
    rightPanelCollapsed = !rightPanelCollapsed;
    applyPanelCollapse();
  });
  applyPanelCollapse();

  const recordSelect = document.getElementById('recordSelect');
  // Task E5e - the screen drawn last (what Export screen builds its file from); null until the first render, and
  // set to null again when there is no record to draw, so an export never offers a stale picture.
  let lastScreen = null;
  const screenOutput = document.getElementById('screenOutput');
  const optionsBody = document.getElementById('optionsBody');
  const optionCountEl = document.getElementById('optionCount');
  const modTrackingToggle = document.getElementById('modTrackingToggle');
  const modTrackingTagInput = document.getElementById('modTrackingTagInput');
  const modTrackingSeqToggle = document.getElementById('modTrackingSeqToggle');
  // The tag box's own limit follows the position: 10 characters at the end of the line, 5 in the
  // sequence-number columns. Switching to columns 1-5 shortens a longer tag to fit.
  // The isda.keepRemovedLines setting (host-pushed): lines an edit removes stay as comments. Off
  // while tracking with a tag is on, because tracking already comments out what it replaces.
  let keepRemovedLinesSetting = false;
  function syncKeepRemovedLines() {
    DspfWriter.setKeepRemovedLines(keepRemovedLinesSetting && !(modTrackingEnabled && modTrackingTag));
  }
  // I-208 - the columns 1-5 toggle sits on its own line and shows only while tracking is on. Its
  // checked state is kept while hidden, so switching tracking back on restores the position.
  function syncModTrackingSeqRow() {
    document.getElementById('modTrackingSeqRow').classList.toggle('hidden', !modTrackingEnabled);
  }
  function applyModTrackingPositionUi() {
    const max = DspfWriter.modTagMaxLength(modTrackingPosition);
    modTrackingTag = DspfWriter.buildModTag(modTrackingTag, modTrackingPosition);
    modTrackingTagInput.maxLength = max;
    modTrackingTagInput.placeholder = 'Tag (' + max + ' chars)';
    modTrackingTagInput.value = modTrackingTag;
    syncModTrackingSeqRow();
  }
  const cmdStatusEl = document.getElementById('cmdStatus');
  const addOptionNumInput = document.getElementById('addOptionNum');
  const addOptionLabelInput = document.getElementById('addOptionLabel');
  const addOptionRowInput = document.getElementById('addOptionRow');
  const addOptionColInput = document.getElementById('addOptionCol');
  const addOptionBtn = document.getElementById('addOptionBtn');
  const addOptionError = document.getElementById('addOptionError');
  const recordNameInput = document.getElementById('recordNameInput');
  const recordRenameBtn = document.getElementById('recordRenameBtn');
  const recordRenameError = document.getElementById('recordRenameError');
  const recordCopyBtn = document.getElementById('recordCopyBtn');
  const recordDeleteBtn = document.getElementById('recordDeleteBtn');
  const newRecordName = document.getElementById('newRecordName');
  const newRecordBtn = document.getElementById('newRecordBtn');
  const newRecordError = document.getElementById('newRecordError');
  const fileAttrsToggle = document.getElementById('fileAttrsToggle');
  const fileAttrsBody = document.getElementById('fileAttrsBody');
  let fileAttrsExpanded = false; // survives renderAll() rebuilding everything else, same convention as expandedOptionConditioning below
  // Task E3g - the indicator simulator's view state, the menu designer's copy of the DSPF designer's E3b / E3c / E3f
  // state. Scenarios and stored run-time values are kept by the extension host in workspaceState, one entry per file
  // (the same entry the DSPF designer uses for this member), and arrive in a simulatorState message; every change
  // posts saveSimulatorState. Neither is ever written to the DDS source.
  const indicatorList = document.getElementById('indicatorList');
  const indicatorSimToggle = document.getElementById('indicatorSimToggle');
  let indicatorSimExpanded = true;
  const active = new Set();
  let indicatorScope = 'screen';
  let indicatorShowAll = false;
  let scenarios = [];
  let selectedScenarioName = '';
  let fieldValues = IndicatorSim.emptyValues();
  let simulatorMessage = '';
  const expandedKeywordConditioning = new Set(); // "ownerKey:idx" strings whose per-keyword Conditioning panel is expanded, shared with the DSPF designer's own convention
  const expandedOptionConditioning = new Set(); // numberValues whose "Conditioning" panel is expanded - survives renderOptions() rebuilding all rows
  const expandedOptionStyle = new Set(); // numberValues whose "Style (keywords)" panel is expanded - Task M1, same survives-rerender convention as expandedOptionConditioning above
  // Bug fix (L66, DSPF designer's own buildWebviewTemplate.js) -
  // WebviewClientHelpers.colorAttrStatesHtml() wraps its own output in a
  // collapsible <details class="props-accordion"> (see that function's own
  // doc comment); without an openState to remember what the person had
  // open, it re-collapses on every re-render exactly like the DSPF
  // designer's own accordions did before L66 - renderOptions() rebuilds
  // every option row (and this "Style" panel's own colorAttrStatesHtml
  // call) on every commit, same as that designer's props panel does. Same
  // fix here: a persistent per-accordion Map plus one delegated capturing
  // 'toggle' listener, wired once below.
  const accordionOpenState = new Map();
  document.addEventListener('toggle', (e) => {
    const details = e.target;
    if (!details || typeof details.matches !== 'function' || !details.matches('details.props-accordion[data-accordion-key]')) return;
    accordionOpenState.set(details.getAttribute('data-accordion-key'), details.open);
  }, true);

  // Task M8 - session-only, same "toggling here never writes back to the
  // isda.* settings" relationship the DSPF designer's own copy of this
  // block documents (buildWebviewTemplate.js); only the 'modTrackingConfig'
  // message (sent by the extension host on 'ready', see
  // sendModTrackingConfig in MenuDesignerEditorProvider) ever sets the
  // STARTING values these two controls show.
  modTrackingToggle.addEventListener('change', () => {
    modTrackingEnabled = modTrackingToggle.checked;
    modTrackingSessionTouched = true;
    syncKeepRemovedLines();
    syncModTrackingSeqRow();
  });
  modTrackingTagInput.addEventListener('input', () => {
    modTrackingTag = DspfWriter.buildModTag(modTrackingTagInput.value, modTrackingPosition);
    modTrackingSessionTouched = true;
    syncKeepRemovedLines();
  });
  modTrackingSeqToggle.addEventListener('change', () => {
    modTrackingPosition = modTrackingSeqToggle.checked ? 'sequence' : 'end';
    applyModTrackingPositionUi();
    modTrackingSessionTouched = true;
  });

  // A menu option is any DDS constant shaped like "1. Do a thing" or "12) Do a thing" -
  // that's the one thing that distinguishes menu-option text from any other constant
  // A menu option's NUMBER is a constant shaped like "1." or "12)" - by
  // itself when the number and label are two separate DDS constants (SDA
  // commonly lays out menus this way, e.g. one constant at col 7 for "1."
  // and a second one at col 10 for the label text, for consistent column
  // alignment across every option), or with the label text right on the
  // same constant ("1. Do a thing") when it isn't. NUMBER_ONLY_RE detects
  // the split form's number marker; COMBINED_RE detects the single-constant
  // form. Earlier versions of this file only recognized the combined form -
  // a split-form option's number marker matched COMBINED_RE too (with an
  // empty captured label), so its real label text sitting in a SEPARATE
  // constant was invisible to the options panel, and editing it overwrote
  // the number marker instead of the actual label. Fixed by detecting both
  // forms and pairing a number-only marker with the next constant to its
  // right on the same source line.
  const NUMBER_ONLY_RE = /^\\s*(\\d{1,2})[.\\)]\\s*$/;
  const COMBINED_RE = /^\\s*(\\d{1,2})[.\\)]\\s*(\\S.*)$/;
  const OPTION_RE = COMBINED_RE; // kept as an alias - existing add/rename code only ever needs the combined shape

  /**
   * Scans every CONSTANT field in the model for menu options in either
   * form. Returns one entry per option number with enough to both render
   * and edit correctly regardless of which form it's in:
   *   - numberField: the constant holding "N." or "N. label"
   *   - labelFields: the constant(s) holding the label text, left to
   *     right - [numberField] for the combined form, one or more SEPARATE
   *     constants for the split form (real DDS sources commonly break a
   *     multi-word option label into several constants at different
   *     columns on the same line - e.g. "11.", "Back", "to", "Main",
   *     "Menu" as five separate constants - rather than one long quoted
   *     literal), or [] if a number marker has no paired text at all (a
   *     bare "1." with nothing else on that line to its right)
   *   - labelField: labelFields[0], kept for any reader that only cares
   *     about "a" label field rather than every fragment (e.g. which
   *     field's keywords the Style picker shows as this option's current
   *     state - see renderOptions)
   *   - label: the resolved label text, every fragment's own text joined
   *     left to right with the same number of spaces its own column gap
   *     from the previous fragment implies (so "Back"+"to"+"Main"+"Menu"
   *     at columns 10/15/18/23 reads "Back to Main Menu", not
   *     "BacktoMainMenu")
   *
   * Bug fix: previously only paired a number-only marker with the SINGLE
   * next constant on its line - a label split across 3+ constants (common
   * for multi-word options, see above) silently lost every fragment past
   * the first: the Options panel showed only "Back" instead of "Back to
   * Main Menu", and editing conditioning/style/etc only ever touched that
   * one fragment, leaving the rest of the visible text unstyled/
   * unconditioned - reported directly with screenshots of both symptoms.
   */
  // recordName is optional - omit it for the few call sites that
  // genuinely need every option in the file regardless of which record it
  // belongs to (addNewOption's duplicate-number check below: MNUCMD's own
  // command mapping has no per-record concept, it's just optionNumber ->
  // command for the whole menu, so two records both claiming option "1"
  // would be forced to share one command anyway - blocking that globally
  // is correct, not a bug).
  //
  // Every OTHER call site should pass it. Without it, two DIFFERENT
  // records that happen to both declare option "1" collide in the dedup
  // pass below and one of them is silently DROPPED from the result -
  // invisible in the Options panel and unreachable via findOption(), not
  // just mis-attributed to the wrong record. This never surfaced while the
  // menu designer only supported one record format; it's a real risk now
  // that insertRecord/copyRecord let a file have several.
  function extractMenuOptions(m, recordName) {
    const options = [];
    const records = recordName != null ? m.records.filter((r) => r.name === recordName) : m.records;
    records.forEach((record) => {
      // Group this record's constants by source line, sorted left-to-right,
      // so a number-only marker can look for "the next constant(s) on this
      // line" without a second pass over the whole record.
      const byLine = new Map();
      record.fields.forEach((f) => {
        if (f.nameType !== 'CONSTANT' || f.constantValue == null) return;
        if (!f.location || f.location.line == null) return;
        if (!byLine.has(f.location.line)) byLine.set(f.location.line, []);
        byLine.get(f.location.line).push(f);
      });
      byLine.forEach((lineFields) => lineFields.sort((a, b) => (a.location.column || 0) - (b.location.column || 0)));

      record.fields.forEach((f) => {
        if (f.nameType !== 'CONSTANT' || f.constantValue == null) return;
        const combined = COMBINED_RE.exec(f.constantValue);
        if (combined) {
          options.push({
            numberValue: parseInt(combined[1], 10),
            optionNumber: MnuCmdEngine.padOptionNumber(combined[1]),
            label: combined[2].trim(),
            recordName: record.name,
            line: f.location.line,
            column: f.location.column,
            numberField: f,
            labelFields: [f],
            labelField: f,
          });
          return;
        }
        const numberOnly = NUMBER_ONLY_RE.exec(f.constantValue);
        if (numberOnly) {
          const siblings = byLine.get(f.location.line) || [];
          const myCol = f.location.column || 0;
          // Every constant to the right of the number marker, UP TO (not
          // including) whichever one starts the NEXT option - i.e. is
          // itself a number-only or combined marker - or the end of the
          // line, whichever comes first. Two options sharing one physical
          // line is unusual but not impossible (a very tight menu layout),
          // so this stops there rather than assuming everything rightward
          // belongs to THIS option.
          const labelFields = [];
          for (const s of siblings) {
            if ((s.location.column || 0) <= myCol) continue;
            if (NUMBER_ONLY_RE.test(s.constantValue) || COMBINED_RE.test(s.constantValue)) break;
            labelFields.push(s);
          }
          let label = '';
          labelFields.forEach((lf, idx) => {
            const text = lf.constantValue;
            if (idx === 0) { label = text; return; }
            const prev = labelFields[idx - 1];
            const prevEnd = (prev.location.column || 0) + prev.constantValue.length;
            const gap = Math.max(1, (lf.location.column || 0) - prevEnd);
            label += repeatChar(' ', gap) + text;
          });
          options.push({
            numberValue: parseInt(numberOnly[1], 10),
            optionNumber: MnuCmdEngine.padOptionNumber(numberOnly[1]),
            label: label.trim(),
            recordName: record.name,
            line: f.location.line,
            column: f.location.column,
            numberField: f,
            labelFields: labelFields,
            labelField: labelFields[0] || null,
          });
        }
      });
    });
    options.sort((a, b) => a.numberValue - b.numberValue);
    const seen = new Set();
    return options.filter((o) => {
      if (seen.has(o.numberValue)) return false;
      seen.add(o.numberValue);
      return true;
    });
  }

  function repeatChar(ch, n) {
    return n > 0 ? new Array(n + 1).join(ch) : '';
  }

  function commandFor(numberValue) {
    const found = cmdModel.options.find((o) => o.numberValue === numberValue);
    return found ? found.command : '';
  }

  // Fresh lookup by option number (not a name - CONSTANT fields don't have
  // one) against a given model, rather than reusing a field reference from
  // before an edit - the same "re-fetch after each edit, don't trust a
  // stale reference" discipline the screen designer's group-drag uses,
  // since editing one field can shift source line numbers for others.
  function findOption(m, recordName, numberValue) {
    return extractMenuOptions(m, recordName).find((o) => o.numberValue === numberValue) || null;
  }

  /**
   * Writes a new label for an option, in whichever form it's actually in -
   * combined ("N. label", rewrite the one constant with the number prefix
   * kept), split with exactly one existing label constant (rewrite just
   * that constant, verbatim, no number prefix - the number lives in its
   * own constant untouched), split with NO label constant yet (insert a
   * new one right after the number marker on the same line, rather than
   * silently doing nothing), or split across SEVERAL constants (a
   * multi-word label written as "Back"/"to"/"Main"/"Menu" as separate
   * fields at different columns - see extractMenuOptions). That last case
   * is collapsed back down to a single constant: the new full text
   * replaces the FIRST fragment and every fragment after it is deleted,
   * rather than trying to guess how to redistribute arbitrary new text
   * back across however many fragments there used to be. A multi-fragment
   * label typed by hand originally is a layout choice a person made on
   * purpose; this doesn't try to preserve that shape through an edit that
   * changes the wording, only through edits that don't touch the label at
   * all (conditioning/style - see updateOptionConditions/
   * updateOptionKeywords, which DO keep every fragment in sync).
   */
  function writeOptionLabel(currentLines, currentModel, option, newLabel) {
    const label = newLabel.trim();
    // Blank out silently ignored across every form, rather than leaving a
    // dangling "N. " (combined form) or an empty-string constant (split
    // form) - editing a label isn't how you clear one.
    if (!label) return currentLines;
    if (option.labelField === option.numberField) {
      return DspfWriter.applyFieldUpdate(option.numberField, currentLines, { constantValue: String(option.numberValue) + '. ' + label });
    }
    const labelFields = option.labelFields || (option.labelField ? [option.labelField] : []);
    if (labelFields.length > 1) {
      let lines = DspfWriter.deleteFields(labelFields.slice(1), currentLines);
      const freshModel = DspfParser.parseDspf(lines.join('\\n'));
      const freshOption = findOption(freshModel, option.recordName, option.numberValue);
      const target = (freshOption && freshOption.labelFields && freshOption.labelFields[0]) || null;
      if (!target) return currentLines;
      return DspfWriter.applyFieldUpdate(target, lines, { constantValue: label });
    }
    if (labelFields.length === 1) {
      return DspfWriter.applyFieldUpdate(labelFields[0], currentLines, { constantValue: label });
    }
    const numberField = option.numberField;
    const gapColumn = (numberField.location.column || 1) + numberField.constantValue.length + 2;
    return DspfWriter.insertField(
      recordOfOption(currentModel, option),
      currentLines,
      { nameType: 'CONSTANT', constantValue: label, location: { line: option.line, column: gapColumn } }
    );
  }

  function recordOfOption(currentModel, option) {
    return currentModel.records.find((r) => r.name === option.recordName);
  }

  // DspfEngine.escapeHtml already escapes quotes as well as &/</>, so it
  // covers both text-node and attribute-value contexts - escapeAttr is kept
  // as a name (existing call sites use it) but no longer needs its own regex.
  function escapeHtml(s) { return DspfEngine.escapeHtml(s); }
  function escapeAttr(s) { return DspfEngine.escapeHtml(s); }

  function rebuildRecordSelect() {
    const value = WebviewClientHelpers.rebuildRecordSelect(recordSelect, model.records);
    if (recordNameInput) recordNameInput.value = value;
  }

  function renderScreen() {
    rebuildRecordSelect();
    const recordName = recordSelect.value || (model.records[0] && model.records[0].name);
    if (!recordName) {
      lastScreen = null;
      screenOutput.innerHTML = '<div class="empty-state">No record formats found.</div>';
      recordCopyBtn.disabled = true;
      recordDeleteBtn.disabled = true;
      renderSimulatorPanel(null);
      return;
    }
    recordSelect.value = recordName;
    const currentRecord = model.records.find((r) => r.name === recordName);
    const recordEditable = DspfWriter.isEditable(currentRecord);
    recordCopyBtn.disabled = !recordEditable;
    recordCopyBtn.title = recordEditable ? '' : 'Multi-group or >3-indicator conditioning - copying this record is disabled to avoid corrupting it.';
    recordDeleteBtn.disabled = false;
    // Task E3g - the screen is drawn under the indicators switched on in the simulator panel (none, until one is).
    model.choicePreviewStates = IndicatorSim.namespaceValues(fieldValues, 'choiceControl');
    renderSimulatorPanel(recordName);
    const screen = DspfEngine.resolveScreen(model, recordName, active, null);
    lastScreen = screen;
    if (screen.error) { screenOutput.innerHTML = '<div class="warn">' + escapeHtml(screen.error) + '</div>'; return; }
    screenOutput.innerHTML = DspfEngine.renderScreenHtml(screen);
  }

  // File attributes (fileKeywords - DSPSIZ, REF, PRINT, etc.): a collapsible
  // section rather than the DSPF designer's own dedicated properties-panel
  // view, since this sidebar doesn't have a "click something, panel swaps
  // to its properties" mechanism the way the DSPF designer's field/record
  // click-to-select does - a toggle matches this file's own established UI
  // language (see .option-cond-toggle) better than inventing a new pattern.
  // Reuses the SAME keywordEditorHtml/wireKeywordEditor primitives the DSPF
  // designer's file/record/field panels use, including their per-keyword
  // Conditioning toggle - nothing menu-specific about DSPSIZ/REF/etc.
  function renderFileAttrs() {
    fileAttrsToggle.textContent = 'File attributes ' + (fileAttrsExpanded ? '\\u25b4' : '\\u25be');
    if (!fileAttrsExpanded) {
      fileAttrsBody.classList.add('hidden');
      fileAttrsBody.innerHTML = '';
      return;
    }
    fileAttrsBody.classList.remove('hidden');
    fileAttrsBody.innerHTML = WebviewClientHelpers.keywordEditorHtml(model.fileKeywords, 'file', expandedKeywordConditioning);
    WebviewClientHelpers.wireKeywordEditor(model.fileKeywords, (newKeywords) => {
      commitMenuSourceChange((lines) => DspfWriter.applyFileKeywordsUpdate(model, lines, newKeywords));
    }, 'file', expandedKeywordConditioning, renderFileAttrs);
  }

  fileAttrsToggle.addEventListener('click', () => {
    fileAttrsExpanded = !fileAttrsExpanded;
    renderFileAttrs();
  });

  // Tasks E3g (E3b / E3c / E3f for the menu designer) - the indicator simulator panel: the scope / show-all controls,
  // the indicator checkboxes (labelled from INDTXT), the scenario row and the stored-values editor. A menu's option
  // rows are DDS constants and carry option indicators like any other field, so the preview is drawn under the
  // indicators switched on here. Every control changes the shared state and redraws the screen; nothing is written
  // to the DDS source. This is the menu designer's copy of the panel in the DSPF designer (buildWebviewTemplate.js).
  function escapeSimHtml(text) {
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function persistSimulatorState() {
    vscode.postMessage({ type: 'saveSimulatorState', scenarios: scenarios, values: fieldValues });
  }

  function setFieldValue(namespace, key, value) {
    const result = IndicatorSim.setValue(fieldValues, namespace, key, value);
    if (result.ok) {
      fieldValues = result.values;
      simulatorMessage = '';
      persistSimulatorState();
    } else {
      simulatorMessage = result.error;
    }
    renderScreen();
  }

  function renderSimulatorPanel(recordName) {
    indicatorSimToggle.textContent = 'Indicator simulator ' + (indicatorSimExpanded ? '\\u25b4' : '\\u25be');
    indicatorList.classList.toggle('hidden', !indicatorSimExpanded);
    indicatorList.innerHTML = '';
    if (!indicatorSimExpanded) return;

    const entries = recordName ? IndicatorSim.indicatorEntries(model, recordName, {
      scope: indicatorScope,
      showAll: indicatorShowAll,
      active: active,
      activePulldownRecord: null
    }) : [];

    const controls = document.createElement('div');
    controls.className = 'sim-controls';
    controls.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:4px;font-size:11px;';
    controls.innerHTML =
      '<select class="sim-scope" title="Which indicators to list"><option value="screen">This screen</option><option value="file">Whole file</option></select>' +
      '<label class="compare-toggle" style="margin:0;"><input type="checkbox" class="sim-showall" /> Show all 99</label>';
    controls.querySelector('.sim-scope').value = indicatorScope;
    controls.querySelector('.sim-showall').checked = indicatorShowAll;
    controls.querySelector('.sim-scope').addEventListener('change', (e) => { indicatorScope = e.target.value === 'file' ? 'file' : 'screen'; renderScreen(); });
    controls.querySelector('.sim-showall').addEventListener('change', (e) => { indicatorShowAll = !!e.target.checked; renderScreen(); });
    indicatorList.appendChild(controls);

    const list = document.createElement('div');
    list.className = 'sim-ind-list';
    if (indicatorShowAll) list.style.cssText = 'max-height:220px;overflow-y:auto;';
    if (entries.length === 0) {
      list.innerHTML = '<div class="empty-state" style="font-size:11px;">' + (indicatorScope === 'file' ? 'None used in this file' : 'None used on this screen') + '</div>';
    }
    entries.forEach((entry) => {
      const label = document.createElement('label');
      label.style.cssText = 'display:flex;align-items:center;gap:8px;padding:3px 0;cursor:pointer;font-size:12px;' + (entry.used ? '' : 'opacity:0.55;');
      label.title = entry.used ? '' : 'Not used ' + (indicatorScope === 'file' ? 'in this file' : 'on this screen');
      label.innerHTML = '<input type="checkbox" ' + (entry.on ? 'checked' : '') + ' /> <span>Ind ' + entry.number + '</span>' +
        (entry.label ? ' <span class="ind-text" style="opacity:0.8;">' + escapeSimHtml(entry.label) + '</span>' : '');
      label.querySelector('input').addEventListener('change', (e) => {
        if (e.target.checked) active.add(entry.number); else active.delete(entry.number);
        renderScreen();
      });
      list.appendChild(label);
    });
    indicatorList.appendChild(list);

    indicatorList.appendChild(buildScenarioRow());
    const valuesEditor = buildStoredValuesEditor();
    if (valuesEditor) indicatorList.appendChild(valuesEditor);
  }

  // Choosing a scenario turns exactly its indicators ON (every other OFF); Save stores the indicators that are ON now
  // under the typed name (an existing name is overwritten); Rename and Delete act on the chosen one.
  function buildScenarioRow() {
    const row = document.createElement('div');
    row.className = 'sim-scenarios';
    row.style.cssText = 'margin-top:8px;font-size:11px;';
    const options = ['<option value="">Scenario...</option>'].concat(scenarios.map((s) =>
      '<option value="' + escapeSimHtml(s.name) + '">' + escapeSimHtml(s.name) + ' (' + s.indicators.length + ')</option>'));
    row.innerHTML =
      '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">' +
        '<select class="sim-scn-select" title="Apply a saved indicator scenario">' + options.join('') + '</select>' +
        '<input type="text" class="sim-scn-name" maxlength="' + IndicatorSim.MAX_SCENARIO_NAME + '" placeholder="Scenario name" style="flex:1;min-width:90px;" />' +
      '</div>' +
      '<div style="display:flex;gap:6px;margin-top:4px;">' +
        '<button class="secondary sim-scn-save" title="Save the indicators that are ON now under this name">Save</button>' +
        '<button class="secondary sim-scn-rename" title="Rename the chosen scenario to this name">Rename</button>' +
        '<button class="secondary sim-scn-delete" title="Delete the chosen scenario">Delete</button>' +
      '</div>' +
      '<div class="hint-small sim-scn-msg"></div>';
    const select = row.querySelector('.sim-scn-select');
    const nameInput = row.querySelector('.sim-scn-name');
    select.value = IndicatorSim.findScenario(scenarios, selectedScenarioName) ? selectedScenarioName : '';
    nameInput.value = select.value;
    row.querySelector('.sim-scn-msg').textContent = simulatorMessage;
    row.querySelector('.sim-scn-rename').disabled = !select.value;
    row.querySelector('.sim-scn-delete').disabled = !select.value;

    select.addEventListener('change', () => {
      const scenario = IndicatorSim.findScenario(scenarios, select.value);
      selectedScenarioName = scenario ? scenario.name : '';
      simulatorMessage = '';
      if (scenario) {
        active.clear();
        scenario.indicators.forEach((n) => active.add(n));
      }
      renderScreen();
    });
    row.querySelector('.sim-scn-save').addEventListener('click', () => {
      const name = nameInput.value || select.value;
      const result = IndicatorSim.saveScenario(scenarios, name, Array.from(active));
      if (!result.ok) { simulatorMessage = result.error; renderScreen(); return; }
      scenarios = result.scenarios;
      selectedScenarioName = IndicatorSim.findScenario(scenarios, name).name;
      simulatorMessage = '';
      persistSimulatorState();
      renderScreen();
    });
    row.querySelector('.sim-scn-rename').addEventListener('click', () => {
      const result = IndicatorSim.renameScenario(scenarios, select.value, nameInput.value);
      if (!result.ok) { simulatorMessage = result.error; renderScreen(); return; }
      scenarios = result.scenarios;
      selectedScenarioName = IndicatorSim.findScenario(scenarios, nameInput.value).name;
      simulatorMessage = '';
      persistSimulatorState();
      renderScreen();
    });
    row.querySelector('.sim-scn-delete').addEventListener('click', () => {
      const name = select.value;
      showConfirmDialog('Delete scenario "' + name + '"?', 'The saved indicator set is removed for this file. The DDS source is not affected.', 'Delete', () => {
        const result = IndicatorSim.deleteScenario(scenarios, name);
        if (result.ok) { scenarios = result.scenarios; selectedScenarioName = ''; persistSimulatorState(); }
        simulatorMessage = result.ok ? '' : result.error;
        renderScreen();
      });
    });
    return row;
  }

  // The values the program sets at run time, as stored for this file (shared with the DSPF designer, which writes
  // them): one row per value with a remove button, and a "Clear all". Shown only when something is stored.
  function buildStoredValuesEditor() {
    const rows = IndicatorSim.valueRows(fieldValues);
    if (rows.length === 0) return null;
    const box = document.createElement('div');
    box.className = 'sim-values';
    box.style.cssText = 'margin-top:8px;font-size:11px;';
    box.innerHTML = '<div class="section-label">Stored run-time values</div>';
    rows.forEach((r) => {
      const line = document.createElement('div');
      line.className = 'sim-value-row';
      line.style.cssText = 'display:flex;align-items:center;gap:6px;padding:2px 0;';
      line.title = r.label;
      line.innerHTML = '<span style="flex:1;">' + escapeSimHtml(IndicatorSim.describeValueKey(r.namespace, r.key)) + ' = <strong>' + escapeSimHtml(r.value) + '</strong></span>' +
        '<button class="secondary sim-value-remove" title="Remove this stored value" style="padding:0 6px;">&times;</button>';
      line.querySelector('.sim-value-remove').addEventListener('click', () => setFieldValue(r.namespace, r.key, null));
      box.appendChild(line);
    });
    const clear = document.createElement('button');
    clear.className = 'secondary sim-values-clear';
    clear.textContent = 'Clear all stored values';
    clear.style.cssText = 'margin-top:4px;';
    clear.addEventListener('click', () => {
      fieldValues = IndicatorSim.clearValues(fieldValues);
      simulatorMessage = '';
      persistSimulatorState();
      renderScreen();
    });
    box.appendChild(clear);
    return box;
  }

  indicatorSimToggle.addEventListener('click', () => {
    indicatorSimExpanded = !indicatorSimExpanded;
    renderSimulatorPanel((recordSelect.value || (model.records[0] && model.records[0].name)) || null);
  });

  function updateOptionLabel(recordName, numberValue, newLabel) {
    const option = findOption(model, recordName, numberValue);
    if (!option) return;
    commitMenuSourceChange((lines) => writeOptionLabel(lines, model, option, newLabel));
  }

  // A menu option is one or more DDS CONSTANTs (see extractMenuOptions) - conditioning
  // "the option" means conditioning ALL of them identically, so the number marker and
  // every fragment of its label text always show/hide together rather than one lagging
  // the others. Applied to numberField first, then each of labelFields in turn - each
  // one re-fetched from the freshly-reparsed model right before it's touched, since
  // every edit shifts source line numbers for everything after it, and a multi-fragment
  // label can have several fragments still waiting their turn.
  function updateOptionConditions(recordName, numberValue, newConditions) {
    const option = findOption(model, recordName, numberValue);
    if (!option) return;
    commitMenuSourceChange((lines) => {
      lines = DspfWriter.applyFieldUpdate(option.numberField, lines, { conditions: newConditions });
      let currentModel = DspfParser.parseDspf(lines.join('\\n'));
      const labelFields = option.labelFields || (option.labelField ? [option.labelField] : []);
      labelFields.forEach((lf) => {
        if (lf === option.numberField) return;
        const fresh = findOption(currentModel, recordName, numberValue);
        const freshField = fresh && (fresh.labelFields || []).find((f) => f.location.column === lf.location.column);
        if (freshField) {
          lines = DspfWriter.applyFieldUpdate(freshField, lines, { conditions: newConditions });
          currentModel = DspfParser.parseDspf(lines.join('\\n'));
        }
      });
      return lines;
    });
  }

  // Task M1 - a menu option is just a DDS CONSTANT (see extractMenuOptions'
  // own comment above), so it takes COLOR/DSPATR/etc the same as any other
  // constant. Synced across numberField AND every labelFields fragment the
  // same way updateOptionConditions syncs conditions above, so the number
  // marker and every piece of its label text always carry the SAME styling
  // rather than some fragments lagging the others - the split-constant form
  // (a separate number + one-or-more label fields) would otherwise let them
  // drift apart, which real SDA's own "the option" framing never allows
  // since it edits the whole thing as one screen.
  //
  // Bug fix: this used to only sync numberField and a SINGLE labelField -
  // for a label split across 3+ constants (see extractMenuOptions' own bug
  // fix note), every fragment past the first silently kept its OLD styling
  // (usually none), so applying e.g. COLOR(BLU) to an option like "Back to
  // Main Menu" colored only "11." and "Back", leaving "to Main Menu" in the
  // default color - easy to read as "the color isn't applying at all" since
  // most of the visible text stayed unchanged. Reported directly with a
  // screenshot.
  function updateOptionKeywords(recordName, numberValue, newKeywords) {
    const option = findOption(model, recordName, numberValue);
    if (!option) return;
    commitMenuSourceChange((lines) => {
      lines = DspfWriter.applyFieldUpdate(option.numberField, lines, { keywords: newKeywords });
      let currentModel = DspfParser.parseDspf(lines.join('\\n'));
      const labelFields = option.labelFields || (option.labelField ? [option.labelField] : []);
      labelFields.forEach((lf) => {
        if (lf === option.numberField) return;
        const fresh = findOption(currentModel, recordName, numberValue);
        const freshField = fresh && (fresh.labelFields || []).find((f) => f.location.column === lf.location.column);
        if (freshField) {
          lines = DspfWriter.applyFieldUpdate(freshField, lines, { keywords: newKeywords });
          currentModel = DspfParser.parseDspf(lines.join('\\n'));
        }
      });
      return lines;
    });
  }

  // Task M3 (docs/sda-reference/LIMITATIONS-PLAN.md) - ported verbatim from
  // the DSPF designer's own commitDelete/showConfirmDialog (see that file's
  // own doc comment for the full "blocking confirmation instead of a
  // passive post-hoc warning" reasoning). Same markup/class names, same
  // Cancel-or-click-outside-dismisses-without-calling-onConfirm contract.
  // was copy-pasted verbatim from the DSPF designer's own
  // commitDelete/showConfirmDialog - now the one shared implementation
  // lives in WebviewClientHelpers.showConfirmDialog (bare global, same
  // load-order idiom as DspfEngine/DspfWriter elsewhere in this template).
  function showConfirmDialog(title, bodyText, confirmLabel, onConfirm) {
    return WebviewClientHelpers.showConfirmDialog(title, bodyText, confirmLabel, onConfirm);
  }

  // Task M3 - a numbered menu option has no DDS-identifier "name" the way
  // a field or record does (extractMenuOptions only ever builds these from
  // bare, unnamed CONSTANT fields), so WebviewClientHelpers.
  // findLikelyNameReferences itself - built around word-boundary matching
  // an IDENTIFIER-shaped name - has nothing to search FOR here; there's no
  // DDS keyword that references a menu option's constant by name the way
  // REFFLD/SFLCTL/WINDOW reference a named field or record. The one
  // genuinely real, DDS-structural risk this domain has instead: real SDA
  // menus commonly define the SAME menu twice, as separate record formats
  // for different display sizes (e.g. a 24x80 and a 27x132 twin, each
  // independently listing the same numbered options - see the file-level
  // Display Sizes picker (*DS3/*DS4)). Deleting option N from ONE record
  // while a SIBLING record in the same file still independently defines
  // its OWN option N is exactly the kind of easy-to-miss duplication L2's
  // reference scan protects against for fields, just with "another record
  // defines the same option number" standing in for "another keyword
  // references this name" - so that's what this scans for instead.
  // Advisory only, same as L2's own scan: a coincidental match (two
  // unrelated menus in one file both happening to have an "option 1") is
  // possible and not itself a bug, so this never blocks outright, only
  // asks for confirmation.
  function findOtherOptionsWithSameNumber(currentModel, option) {
    const hits = [];
    currentModel.records.forEach((record) => {
      if (record.name === option.recordName) return;
      // extractMenuOptions(m) with NO recordName dedupes GLOBALLY by
      // number (see its own comment - built for addNewOption's "next
      // available number, file-wide" use case), so calling it once
      // across the whole model would only ever surface the FIRST
      // record's own option N and silently hide every other record that
      // also has one - the opposite of what this scan needs. Scoping the
      // call to ONE other record at a time (its own supported,
      // documented per-record mode) sidesteps that entirely.
      const match = extractMenuOptions(currentModel, record.name).find((o) => o.numberValue === option.numberValue);
      if (match) hits.push({ recordName: record.name, line: match.line });
    });
    return hits;
  }

  // Task M3 - blocks the actual delete on an actionable confirmation FIRST
  // when a sibling record format looks like it independently defines the
  // same option number (see findOtherOptionsWithSameNumber's own doc
  // comment above for why that's this domain's analog of L2's field-
  // reference scan), naming exactly which record(s)/line(s) look
  // affected - same "the common case (no match) deletes immediately,
  // this doesn't add a click to the common path" stance commitDelete
  // takes for a field. Confirming still only deletes THIS record's
  // option/command mapping - the sibling record's own matching option is
  // left untouched either way, same as L2 leaves a field's other
  // references dangling rather than attempting an auto-fix.
  function commitDeleteOption(recordName, numberValue) {
    const option = findOption(model, recordName, numberValue);
    if (!option) return;
    const others = findOtherOptionsWithSameNumber(model, option);
    if (others.length > 0) {
      const lines = others.map((o) => 'record "' + o.recordName + '", line ' + o.line).join('; ');
      showConfirmDialog(
        'Delete option ' + numberValue + '?',
        'Option ' + numberValue + ' is also independently defined in ' + lines +
          ' - a common pattern for the same menu laid out at two different display sizes. Deleting it here will not ' +
          'touch that one, so the menu may show option ' + numberValue + ' at one size but not the other. Delete anyway?',
        'Delete anyway',
        () => performDeleteOption(recordName, numberValue)
      );
      return;
    }
    performDeleteOption(recordName, numberValue);
  }

  // Deletes an option entirely: both its DDS constant(s) (the number-marker
  // and, for the split-constant form, every separate label fragment too -
  // see extractMenuOptions) AND its MNUCMD command mapping if one exists. No
  // renumbering of other options - deleting is a normal WorkspaceEdit like
  // every other change here, so Ctrl+Z undoes it the same way. Called
  // directly for the common case (see commitDeleteOption above), or as the
  // confirmed action when a sibling record looks like it also defines this
  // same option number.
  function performDeleteOption(recordName, numberValue) {
    const option = findOption(model, recordName, numberValue);
    if (!option) return;

    const labelFields = option.labelFields || (option.labelField ? [option.labelField] : []);
    const fields = [option.numberField].concat(labelFields.filter((f) => f !== option.numberField));
    commitMenuSourceChange((lines) => DspfWriter.deleteFields(fields, lines), () => {
      if (commandStatus !== 'unsupported' && commandFor(numberValue)) {
        vscode.postMessage({ type: 'applyMenuCmdOptionEdit', edits: [{ numberValue: numberValue, command: '' }] });
      }
    });
  }

  // Duplicates an option's underlying constant(s) via DspfWriter.copyField -
  // the same primitive the DSPF designer's own field/constant Copy button
  // uses (see CHANGELOG "Copy field/constant") - reused here rather than a
  // second implementation, since an option's number-marker/label are plain
  // DDS constants underneath. The one thing it can't do generically is pick
  // a fresh OPTION NUMBER (two options can't share one, unlike two
  // arbitrary constants which can be identical), so this rewrites just the
  // copy's number afterward via applyFieldUpdate - next-available is simply
  // the current max + 1, same "append past the end" convention addNewOption's
  // own placement guess uses elsewhere in this file.
  //
  // Bug fix: this used to accept copyField's own generic default placement
  // (one row below the original, same column) unmodified - a reasonable
  // default for the DSPF designer's own Copy button (arbitrary layouts,
  // "drag it into place afterward" is the expected next step - see its own
  // commitCopy comment), but wrong here: a real menu's options are almost
  // always stacked on CONSECUTIVE rows, so "row+1, same column" collides
  // with whatever option already sits directly below the one being copied.
  // dspfEngine.js's overlap resolution (position-sequence: first field to
  // claim a screen cell wins, later overlapping fields are dropped
  // entirely, not partially) then silently DROPS the new copy from the
  // screen preview - it's really in the DDS source and the Options list,
  // just invisible on screen - and clicking that grid cell selects the
  // pre-existing neighbor option instead, so the right panel shows THAT
  // option's text, not the copy's. Reusing findSafeOptionRow (the same
  // collision-avoiding search "+ Add option" already relies on) instead of
  // a blind offset fixes both symptoms at once - the copy always lands on
  // a genuinely free row, so it renders and selects correctly.
  function copyOption(recordName, numberValue) {
    const option = findOption(model, recordName, numberValue);
    if (!option) return;
    const record = model.records.find((r) => r.name === option.recordName);
    if (!record) return;

    // Deliberately NOT scoped to recordName - a new option number must be
    // unique across the WHOLE file (MNUCMD's command mapping has no
    // per-record concept, see extractMenuOptions' own comment), so "next
    // available" has to look at every record, not just this one.
    const existing = extractMenuOptions(model);
    const nextNum = Math.max.apply(null, existing.map((o) => o.numberValue)) + 1;
    if (nextNum > 9999) {
      vscode.postMessage({ type: 'error', message: 'iSDA: no option numbers left under 9999 to copy "' + numberValue + '" into.' });
      return;
    }
    const punctuation = /\\)\\s*$/.test(option.numberField.constantValue.trim()) ? ')' : '.';

    const safeRow = findSafeOptionRow(model, record, option.numberField.location.line + 1);
    if (safeRow == null) {
      vscode.postMessage({ type: 'error', message: 'iSDA: no room left on this screen to copy option ' + numberValue + ' - reposition something first, or add it manually via the screen designer.' });
      return;
    }

    commitMenuSourceChange((lines) => {
      lines = DspfWriter.copyField(record, lines, option.numberField, {
        location: { line: safeRow, column: option.numberField.location.column },
      });
      let currentModel = DspfParser.parseDspf(lines.join('\\n'));
      let freshRec = currentModel.records.find((r) => r.name === option.recordName);
      const newNumberField = freshRec && freshRec.fields[freshRec.fields.length - 1];
      if (!newNumberField) return null;

      const isCombined = !option.labelField || option.labelField === option.numberField;
      const newNumberValue = isCombined ? nextNum + punctuation + ' ' + option.label : String(nextNum) + punctuation;
      lines = DspfWriter.applyFieldUpdate(newNumberField, lines, { constantValue: newNumberValue });

      if (!isCombined) {
        // Split form: the label lives in one or more SEPARATE constants (see
        // extractMenuOptions' own note on multi-fragment labels) - copy each
        // one, placed on the SAME row the number copy just landed on (the
        // collision-checked safeRow above, not copyField's own "one row
        // below ITS original" default), same column each original fragment
        // used, so the whole option - however many pieces it's actually
        // made of - stays aligned as one visual line like the source did.
        const origColumns = (option.labelFields || [option.labelField]).map((f) => f.location.column);
        origColumns.forEach((col) => {
          currentModel = DspfParser.parseDspf(lines.join('\\n'));
          freshRec = currentModel.records.find((r) => r.name === option.recordName);
          const origFragmentFresh = freshRec.fields.find(
            (f) => f.location && f.location.line === option.line && f.location.column === col && f !== newNumberField
          );
          if (origFragmentFresh) {
            lines = DspfWriter.copyField(freshRec, lines, origFragmentFresh, {
              location: { line: safeRow, column: origFragmentFresh.location.column },
            });
          }
        });
      }

      return lines;
    }, () => expandedOptionConditioning.delete(nextNum));
  }

  // Swaps what's shown at two option NUMBERS - label text AND command -
  // while each number stays at its own screen position. This is what
  // actually reorders visibly in the options panel (which always lists by
  // number): dragging option 1 onto option 10 makes option 1's row show
  // what option 10 used to show, and vice versa. The alternative - swapping
  // which screen position holds which number - would leave the panel
  // looking identical (still sorted 1, 2, 10 either way) with the only
  // visible change buried in the screen preview, which isn't what dragging
  // items in a list is expected to do.
  //
  // Each side keeps its OWN form (combined vs. split constants) - only the
  // label text moves between them, via writeOptionLabel(), which already
  // knows how to write into either shape correctly.
  function swapOptions(recordName, numberA, numberB) {
    if (numberA === numberB) return;
    const optionA = findOption(model, recordName, numberA);
    const optionB = findOption(model, recordName, numberB);
    if (!optionA || !optionB) return;
    const labelA = optionA.label;
    const labelB = optionB.label;

    if (commandStatus === 'unsupported') {
      vscode.postMessage({ type: 'error', message: 'This document has no known companion-file convention (not a local .mnudds file or an IBM i member via Code for i), so there is nowhere to save the swapped commands.' });
      return;
    }

    // Later-in-file edit first, same reasoning as elsewhere (commitGroupEdit
    // in the screen designer, addNewOption above): editing the earlier
    // field first would shift source line numbers out from under the
    // second lookup.
    const aIsLater = (optionA.line || 0) >= (optionB.line || 0);
    const firstNum = aIsLater ? numberA : numberB;
    const firstNewLabel = aIsLater ? labelB : labelA;
    const secondNum = aIsLater ? numberB : numberA;
    const secondNewLabel = aIsLater ? labelA : labelB;

    commitMenuSourceChange((lines) => {
      let currentModel = model;

      let opt = findOption(currentModel, recordName, firstNum);
      lines = writeOptionLabel(lines, currentModel, opt, firstNewLabel);
      currentModel = DspfParser.parseDspf(lines.join('\\n'));

      opt = findOption(currentModel, recordName, secondNum);
      lines = writeOptionLabel(lines, currentModel, opt, secondNewLabel);

      return lines;
    }, () => {
      const commandA = commandFor(numberA);
      const commandB = commandFor(numberB);
      if (commandStatus !== 'unsupported' && (commandA || commandB)) {
        vscode.postMessage({ type: 'applyMenuCmdOptionEdit', edits: [{ numberValue: numberA, command: commandB }, { numberValue: numberB, command: commandA }] });
      }
    });
  }

  // Task E4e - what Compile Menu wrote: the message USRnnnn (in the message file named like this menu) holds each
  // option's command. The host looks the messages up; msgf is null for a document that is not an IBM i member.
  let menuMessageFile; // undefined = not answered yet, null = no message file to look at
  const menuMessages = {};
  const menuMessagesAsked = new Set();
  let menuConnected = false;
  const menuMessageSummary = document.getElementById('menuMessageSummary');

  function requestMenuMessages(options) {
    const fresh = options.map((o) => MnuCmdEngine.messageIdForOption(o.numberValue)).filter((id) => !menuMessagesAsked.has(id));
    if (fresh.length === 0 || !vscode || typeof vscode.postMessage !== 'function') return;
    fresh.forEach((id) => menuMessagesAsked.add(id));
    vscode.postMessage({ type: 'requestMenuMessages', ids: fresh });
  }

  function optionMessageLineHtml(optionNumber, command) {
    if (!menuMessageFile) return '';
    const id = MnuCmdEngine.messageIdForOption(optionNumber);
    const st = MnuCmdEngine.optionMessageState(command, menuMessages[id]);
    if (st.state === 'loading' || st.state === 'none') return '';
    const where = id + ' in ' + menuMessageFile;
    const use = '<button type="button" class="secondary option-msg-use">Use message text</button>';
    let text;
    if (st.state === 'match') text = 'Message ' + where + ' matches the command.';
    else if (st.state === 'differs') text = 'Message ' + where + ' says: ' + escapeAttr(st.text) + use;
    else if (st.state === 'orphan') text = 'Message ' + where + ' exists (' + escapeAttr(st.text) + ') but no command is mapped.' + use;
    else if (st.state === 'missing') text = 'Message ' + where + ' not created yet - Compile Menu creates it.';
    else if (st.reason === 'not connected') text = escapeAttr(MnuCmdEngine.NOT_CONNECTED_NOTE);
    else text = 'Message ' + id + ': text unavailable (' + escapeAttr(st.reason) + ').';
    return '<div class="option-msg-line option-msg-' + st.state + '">' + text + '</div>';
  }

  function renderMenuMessageSummary(options) {
    if (!menuMessageSummary) return;
    const counts = {};
    options.forEach((o) => {
      const st = MnuCmdEngine.optionMessageState(commandFor(o.numberValue), menuMessages[MnuCmdEngine.messageIdForOption(o.numberValue)]).state;
      counts[st] = (counts[st] || 0) + 1;
    });
    const parts = [];
    if (counts.match) parts.push(counts.match + ' match');
    if (counts.differs) parts.push(counts.differs + ' differ');
    if (counts.missing) parts.push(counts.missing + ' not created yet');
    if (counts.orphan) parts.push(counts.orphan + ' without a command');
    if (counts.unavailable && !menuConnected) parts.push('text unavailable (not connected)');
    if (!menuMessageFile || parts.length === 0) { menuMessageSummary.classList.add('hidden'); return; }
    menuMessageSummary.textContent = 'Messages in ' + menuMessageFile + ': ' + parts.join(', ') + '.';
    menuMessageSummary.classList.remove('hidden');
  }

  function renderOptions() {
    const currentRecordName = recordSelect.value || (model.records[0] && model.records[0].name);
    const options = extractMenuOptions(model, currentRecordName);
    optionsBody.innerHTML = '';
    if (optionCountEl) optionCountEl.textContent = options.length === 1 ? '1 option' : options.length + ' options';
    refreshAddOptionDefaults();
    requestMenuMessages(options);
    renderMenuMessageSummary(options);
    if (options.length === 0) {
      optionsBody.innerHTML = '<div class="empty-state">No numbered options found on this screen yet. iSDA looks for constants shaped like "1. Do a thing" to build this list - add one in the DDS source, then reopen this designer.</div>';
      return;
    }
    options.forEach((opt) => {
      const row = document.createElement('div');
      row.className = 'option-row';
      row.draggable = true;
      const command = commandFor(opt.numberValue);
      const numLabel = String(opt.numberValue);
      const isExpanded = expandedOptionConditioning.has(opt.numberValue);
      const conditions = (opt.numberField && opt.numberField.conditions) || [];
      const condSummary = conditions.length > 0 ? ' (' + conditions.length + ')' : '';
      // Task M1 - the field whose keywords carry this option's visual
      // styling. Prefer labelField (the visible "option text" constant);
      // fall back to numberField for the combined "1. Do a thing" form,
      // which only has the one field to begin with (see extractMenuOptions).
      const styleField = opt.labelField || opt.numberField;
      const styleExpanded = expandedOptionStyle.has(opt.numberValue);
      const styleKeywordCount = (styleField && styleField.keywords ? styleField.keywords.length : 0);
      const styleSummary = styleKeywordCount > 0 ? ' (' + styleKeywordCount + ')' : '';
      row.innerHTML =
        '<div class="option-drag-handle" title="Drag onto another option to swap them">\u28FF</div>' +
        '<div class="option-num-badge">' + numLabel + '</div>' +
        '<div class="option-fields">' +
        '<div class="option-field-label">Option text</div>' +
        '<input type="text" class="option-label-input" value="' + escapeAttr(opt.label) + '" title="' + escapeAttr(opt.label) + '" placeholder="Option text" />' +
        '<div class="option-cmd-row">' +
        '<span class="option-cmd-prompt">CMD&gt;</span>' +
        '<input type="text" class="option-cmd" value="' + escapeAttr(command) + '" placeholder="Command to run, e.g. CALL PGM1" />' +
        '</div>' +
        optionMessageLineHtml(opt.numberValue, command) +
        '<div class="option-cond-toggle" data-num="' + numLabel + '">Conditioning' + condSummary + (isExpanded ? ' \u25b4' : ' \u25be') + '</div>' +
        '<div class="option-cond-body' + (isExpanded ? '' : ' hidden') + '" id="opt-cond-body-' + numLabel + '"></div>' +
        '<div class="option-style-toggle" data-num="' + numLabel + '">Style' + styleSummary + (styleExpanded ? ' \u25b4' : ' \u25be') + '</div>' +
        '<div class="option-style-body' + (styleExpanded ? '' : ' hidden') + '" id="opt-style-body-' + numLabel + '"></div>' +
        '</div>' +
        '<button type="button" class="option-copy-btn" title="Copy option ' + numLabel + ' as a new option">&#x2398;</button>' +
        '<button type="button" class="option-delete-btn" title="Delete option ' + numLabel + '">&times;</button>';

      // Appended to the document BEFORE any wiring below - WebviewClientHelpers'
      // conditions-editor wiring uses global document.querySelector (shared with
      // the DSPF designer's props panel, which is always already attached), so a
      // detached row element would leave its "+ OR condition"/remove buttons unwired.
      optionsBody.appendChild(row);

      const condToggle = row.querySelector('.option-cond-toggle');
      const condBody = row.querySelector('.option-cond-body');
      if (isExpanded) {
        condBody.innerHTML = WebviewClientHelpers.conditionsEditorHtml(conditions, 'opt' + numLabel, expandedOptionConditioning);
        WebviewClientHelpers.wireConditionsEditor('opt' + numLabel, conditions, (newConditions) => updateOptionConditions(opt.recordName, opt.numberValue, newConditions), expandedOptionConditioning, renderOptions);
      }
      condToggle.addEventListener('click', () => {
        if (expandedOptionConditioning.has(opt.numberValue)) expandedOptionConditioning.delete(opt.numberValue);
        else expandedOptionConditioning.add(opt.numberValue);
        renderOptions();
      });

      // Task M1 - dedicated Color & attributes picker (the same
      // WebviewClientHelpers.colorAttrStatesHtml/wireColorAttrStatesEditor
      // component the DSPF designer's own constant-field props panel uses,
      // per real SDA's "Set Field Attributes" screen - a menu option is
      // just a DDS CONSTANT under the hood, see extractMenuOptions' own
      // comment), plus the same generic raw keyword editor every other
      // dedicated picker in this codebase keeps available underneath for
      // anything the dedicated panel doesn't cover. Both read/write the
      // SAME styleField.keywords array and commit through the SAME
      // updateOptionKeywords, the identical "no caching, always re-derive
      // from the fresh model" safety Task L1d's dual-panel CHECK sharing
      // established - one panel's commit can't clobber the other's.
      const styleToggle = row.querySelector('.option-style-toggle');
      const styleBody = row.querySelector('.option-style-body');
      if (styleExpanded && styleField) {
        styleBody.innerHTML =
          WebviewClientHelpers.colorAttrStatesHtml(styleField.keywords, 'opt' + numLabel, expandedKeywordConditioning, accordionOpenState) +
          '<div class="section-label" style="margin-top:8px;">Other keywords</div>' +
          WebviewClientHelpers.keywordEditorHtml(styleField.keywords, 'opt' + numLabel, expandedKeywordConditioning);
        WebviewClientHelpers.wireColorAttrStatesEditor(styleField.keywords, (newKeywords) => updateOptionKeywords(opt.recordName, opt.numberValue, newKeywords), 'opt' + numLabel, expandedKeywordConditioning, renderOptions);
        WebviewClientHelpers.wireKeywordEditor(styleField.keywords, (newKeywords) => updateOptionKeywords(opt.recordName, opt.numberValue, newKeywords), 'opt' + numLabel, expandedKeywordConditioning, renderOptions);
      }
      styleToggle.addEventListener('click', () => {
        if (expandedOptionStyle.has(opt.numberValue)) expandedOptionStyle.delete(opt.numberValue);
        else expandedOptionStyle.add(opt.numberValue);
        renderOptions();
      });

      const deleteBtn = row.querySelector('.option-delete-btn');
      deleteBtn.addEventListener('click', () => commitDeleteOption(opt.recordName, opt.numberValue));

      const copyBtn = row.querySelector('.option-copy-btn');
      copyBtn.addEventListener('click', () => copyOption(opt.recordName, opt.numberValue));

      const labelInput = row.querySelector('.option-label-input');
      labelInput.addEventListener('change', () => updateOptionLabel(opt.recordName, opt.numberValue, labelInput.value));

      const useMessageBtn = row.querySelector('.option-msg-use');
      if (useMessageBtn) {
        useMessageBtn.addEventListener('click', () => {
          const entry = menuMessages[MnuCmdEngine.messageIdForOption(opt.numberValue)];
          if (commandStatus === 'unsupported' || !entry || !entry.ok) return;
          vscode.postMessage({ type: 'applyMenuCmdOptionEdit', edits: [{ numberValue: opt.numberValue, command: String(entry.text).trim() }] });
        });
      }

      const input = row.querySelector('.option-cmd');
      input.addEventListener('change', () => {
        if (commandStatus === 'unsupported') {
          vscode.postMessage({ type: 'error', message: 'This document has no known companion-file convention (not a local .mnudds file or an IBM i member via Code for i), so there is nowhere to save option-to-command mappings.' });
          input.value = command;
          return;
        }
        vscode.postMessage({ type: 'applyMenuCmdOptionEdit', edits: [{ numberValue: opt.numberValue, command: input.value }] });
      });

      // Drag-to-swap: drop this row onto another to swap their (number +
      // label) screen positions - see swapOptions() above. Dragging starts
      // from anywhere on the row EXCEPT the two text inputs, so selecting
      // text to edit it doesn't accidentally start a drag. Both sides of a
      // swap always share opt.recordName - the options panel only ever
      // lists one record's options at a time (see currentRecordName above),
      // so a drag's source and target are guaranteed to be the same record.
      row.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/plain', String(opt.numberValue));
        row.classList.add('dragging');
      });
      row.addEventListener('dragend', () => row.classList.remove('dragging'));
      row.addEventListener('dragover', (e) => { e.preventDefault(); row.classList.add('drag-over'); });
      row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('drag-over');
        const draggedNumber = parseInt(e.dataTransfer.getData('text/plain'), 10);
        if (!isNaN(draggedNumber)) swapOptions(opt.recordName, draggedNumber, opt.numberValue);
      });
    });
  }

  function renderAll() {
    renderScreen();
    renderOptions();
    renderFileAttrs();
  }

  // Task M8 - the single choke point nearly every menu-designer edit now
  // funnels through, matching the DSPF designer's own commitSourceChange
  // (buildWebviewTemplate.js) both in shape and in purpose: transform()
  // receives the CURRENT source split into lines and returns the new
  // lines array (transform() returning null/undefined is "nothing to do" -
  // no message posted, no re-render, same convention as the DSPF side).
  // Once transform() returns, applyModificationTracking wraps the
  // (before, after) pair exactly the way it already does there - a plain
  // prefix/suffix trim is enough since every DspfWriter apply/insert/delete
  // primitive replaces one contiguous range and leaves the rest of the
  // array byte-for-byte alone (see applyModificationTracking's own doc
  // comment in dspfWriter.js). afterReparse, if given, runs AFTER model
  // has been reparsed against the (possibly tracking-augmented) new source
  // but BEFORE renderAll() - for the handful of callers that need the
  // freshly-parsed model to do more work (an advisory reference scan, a
  // conditioning-panel Set cleanup) before the screen/options/file-attrs
  // panels actually redraw. A caller that needs to select something in the
  // just-rebuilt DOM (recordSelect.value = newName, which only "sticks" to
  // an <option> that already exists) still has to do that itself AFTER
  // calling this - same two-step gotcha the DSPF designer's own record
  // selection already documents - since that DOM only exists once this
  // function's own renderAll() call has already run.
  function commitMenuSourceChange(transform, afterReparse) {
    try {
      const lines = sourceText.split(/\\r\\n|\\r|\\n/);
      let newLines = transform(lines);
      if (!newLines) return;
      newLines = DspfWriter.applyModificationTracking(lines, newLines, { enabled: modTrackingEnabled, tag: modTrackingTag, position: modTrackingPosition });
      sourceText = newLines.join('\\n');
      model = DspfParser.parseDspf(sourceText);
      vscode.postMessage({ type: 'applyEdit', text: sourceText });
      if (afterReparse) afterReparse();
      renderAll();
    } catch (err) {
      vscode.postMessage({ type: 'error', message: err.message });
    }
  }

  // Placement for a brand-new option: one row below the last existing option
  // in the target record (same column) - the common case for a stacked menu
  // list. With no existing options in that record yet to anchor on, this is
  // a guess (row 6, col 5); reposition it afterwards with the screen
  // designer (dspfDesigner.editor) if it doesn't fit your layout - see
  // README "Known limitations".
  // Delegates to DspfEngine.screenLinesForRecord for the actual DSPSIZ
  // parsing/precedence (record-level overrides file-level, falls back to
  // 24) - shared with the DSPF designer's own screen-size resolution rather
  // than this file keeping a second, separate DSPSIZ parser.
  function getScreenRowLimit(currentModel, record) {
    return DspfEngine.screenLinesForRecord(currentModel, record);
  }

  // The record's own DSPSIZ bound is a hard ceiling, but a real menu's
  // interactive area effectively ends well above that: the numbered
  // options are always followed by a "Selection or command" prompt (and
  // its input field) as the LAST interactive element, with the remaining
  // rows down to the bottom of the screen typically left blank for visual
  // framing. Those blank rows are technically free and within DSPSIZ, but
  // placing a new option there would put it below the prompt a user
  // actually types into - invisible in practice even though nothing
  // occupies that space. DDS has no keyword that specifically marks "the
  // command line prompt", so this uses the same structural signal a real
  // menu always has instead of matching on prompt text (fragile, and
  // wouldn't generalize past English): the record's own lowest
  // INPUT-CAPABLE field (usage I or B) - in a real menu that's virtually
  // always the command-line input itself, since nothing interactive
  // legitimately sits below it. A record with no input-capable field at
  // all (unusual for a menu, but not impossible) falls back to the plain
  // DSPSIZ bound, unchanged from before.
  function effectiveRowLimit(currentModel, record) {
    const dspsizLimit = getScreenRowLimit(currentModel, record);
    const inputRows = (record.fields || [])
      .filter((f) => (f.usage === 'I' || f.usage === 'B') && f.location && f.location.line != null)
      .map((f) => f.location.line);
    if (inputRows.length === 0) return dspsizLimit;
    return Math.min(dspsizLimit, Math.min.apply(null, inputRows) - 1);
  }

  // Finds the first row at or after startRow that isn't already occupied by
  // ANY field in the record (function-key text, a "Selection or command"
  // prompt, another option, etc.) and doesn't run past the effective row
  // limit (see effectiveRowLimit above). Returns null if there's no room,
  // so the caller can tell the user rather than silently placing a new
  // option off-screen, on top of something that's already there, or below
  // the command-line prompt - the symptoms this was written to fix (see
  // CHANGELOG).
  function findSafeOptionRow(currentModel, record, startRow) {
    const maxRows = effectiveRowLimit(currentModel, record);
    const occupiedRows = new Set();
    (record.fields || []).forEach((f) => {
      if (f.location && f.location.line != null) occupiedRows.add(f.location.line);
    });
    for (let row = startRow; row <= maxRows; row++) {
      if (!occupiedRows.has(row)) return row;
    }
    return null;
  }

  // The starting point for "+ Add option" - one row below the last existing
  // option in this record, same column (or row 6/col 5 as a guess with no
  // options yet to anchor on). Shared between the pre-filled Row/Col inputs
  // and validating whatever the user actually submits, so both always agree
  // on what "the suggested spot" means.
  function computeDefaultPlacement(recordName) {
    const record = model.records.find((r) => r.name === recordName);
    if (!record) return null;
    const existing = extractMenuOptions(model, recordName).filter((o) => o.line != null);
    let startRow = 6;
    let column = 5;
    if (existing.length > 0) {
      const last = existing.reduce((a, b) => (b.line > a.line ? b : a));
      startRow = last.line + 1;
      column = last.column != null ? last.column : 5;
    } else {
      // No options in this record yet - start right after whatever content
      // it already has (a title, header lines, a divider, etc.) instead of
      // a fixed guess that might land on top of that content or leave an
      // unnecessarily large gap below it. findSafeOptionRow() below still
      // searches forward from here regardless, so this can't make things
      // worse than the old fixed guess - it just makes the STARTING guess a
      // much better one for the common case (a menu record already has a
      // title before its first option is ever added).
      const occupiedLines = (record.fields || [])
        .map((f) => (f.location ? f.location.line : null))
        .filter((n) => n != null);
      if (occupiedLines.length > 0) startRow = Math.max.apply(null, occupiedLines) + 1;
    }
    return { line: findSafeOptionRow(model, record, startRow), column: column, startRow: startRow };
  }

  // Pre-fills the Row/Col inputs with the suggested spot - but only while
  // they're empty, so this never clobbers a value the user already typed in
  // (e.g. after a mid-form edit elsewhere triggers a re-render).
  function refreshAddOptionDefaults() {
    const recordName = recordSelect.value || (model.records[0] && model.records[0].name);
    if (!recordName) return;
    const placement = computeDefaultPlacement(recordName);
    if (!placement) return;
    if (!addOptionRowInput.value && placement.line != null) addOptionRowInput.value = String(placement.line);
    if (!addOptionColInput.value) addOptionColInput.value = String(placement.column);
  }

  function isRowAvailable(currentModel, record, row) {
    const maxRows = effectiveRowLimit(currentModel, record);
    if (!Number.isInteger(row) || row < 1 || row > maxRows) return false;
    return !(record.fields || []).some((f) => f.location && f.location.line === row);
  }

  function addNewOption() {
    addOptionError.textContent = '';
    const numRaw = addOptionNumInput.value.trim();
    const label = addOptionLabelInput.value.trim();
    if (!/^[0-9]{1,4}$/.test(numRaw)) {
      addOptionError.textContent = 'Enter an option number (1-9999).';
      return;
    }
    if (!label) {
      addOptionError.textContent = 'Enter the option text.';
      return;
    }
    const numberValue = parseInt(numRaw, 10);
    const existing = extractMenuOptions(model);
    if (existing.some((o) => o.numberValue === numberValue)) {
      addOptionError.textContent = 'Option ' + numberValue + ' already exists - edit its command above, or its text via the screen designer.';
      return;
    }

    const recordName = recordSelect.value || (model.records[0] && model.records[0].name);
    const record = model.records.find((r) => r.name === recordName);
    if (!record) {
      addOptionError.textContent = 'No record format selected.';
      return;
    }

    const placement = computeDefaultPlacement(recordName);
    const rowRaw = addOptionRowInput.value.trim();
    const colRaw = addOptionColInput.value.trim();
    const column = colRaw ? parseInt(colRaw, 10) : placement ? placement.column : 5;
    if (!Number.isInteger(column) || column < 1) {
      addOptionError.textContent = 'Enter a valid column number.';
      return;
    }

    let line;
    if (rowRaw) {
      // A row the user typed in themselves (whether they edited the
      // pre-filled suggestion or left it as-is) - validate it specifically,
      // naming the exact reason it doesn't work rather than silently
      // searching for a different spot instead of the one they asked for.
      line = parseInt(rowRaw, 10);
      if (!Number.isInteger(line) || line < 1) {
        addOptionError.textContent = 'Enter a valid row number.';
        return;
      }
      if (!isRowAvailable(model, record, line)) {
        const maxRows = effectiveRowLimit(model, record);
        addOptionError.textContent =
          line > maxRows
            ? 'Row ' + line + ' is past this screen\\'s usable area (row ' + maxRows + ' or above only - past that is either the screen size limit or the Selection-or-command prompt). Choose a smaller row, or add it manually via the screen designer.'
            : 'Row ' + line + ' is already used by another field on this screen. Choose a different row.';
        return;
      }
    } else {
      // Fields were cleared (or never pre-filled, e.g. no record selected
      // yet at the time) - fall back to the same auto-search as before.
      line = findSafeOptionRow(model, record, placement ? placement.startRow : 6);
      if (line == null) {
        addOptionError.textContent =
          'No room left on this screen for a new option - reposition something first, or add it manually via the screen designer.';
        return;
      }
    }

    commitMenuSourceChange((lines) => DspfWriter.insertField(record, lines, {
      nameType: 'CONSTANT',
      constantValue: numberValue + '. ' + label,
      location: { line: line, column: column },
    }), () => {
      addOptionNumInput.value = '';
      addOptionLabelInput.value = '';
      addOptionRowInput.value = '';
      addOptionColInput.value = '';
    });
  }

  addOptionBtn.addEventListener('click', addNewOption);

  recordRenameBtn.addEventListener('click', () => {
    recordRenameError.textContent = '';
    const oldName = recordSelect.value;
    const newName = (recordNameInput.value || '').trim().toUpperCase();
    if (!oldName) return;
    if (!newName) {
      recordRenameError.textContent = 'Enter a record format name.';
      return;
    }
    if (newName === oldName) return;
    if (!WebviewClientHelpers.isValidDdsName(newName)) {
      recordRenameError.textContent = 'Not a valid DDS name (1-10 chars, starts with a letter or $#@).';
      return;
    }
    if (model.records.some((r) => r.name === newName)) {
      recordRenameError.textContent = 'A record format named ' + newName + ' already exists.';
      return;
    }

    const record = model.records.find((r) => r.name === oldName);
    if (!record) return;

    commitMenuSourceChange((lines) => {
      lines = DspfWriter.renameRecordReferences(model, lines, oldName, newName);
      lines = DspfWriter.renameRecordFormat(record, lines, newName);
      return lines;
    }, () => {
      // Re-scan AFTER both rewrites: anything findLikelyNameReferences still
      // finds genuinely couldn't be auto-fixed (not one of the SFLCTL/WINDOW/
      // MNUBARCHC shapes renameRecordReferences recognizes, or a reference
      // sitting inside a comment) and needs a manual look.
      const renamed = model.records.find((r) => r.name === newName);
      const ownRange = renamed ? DspfWriter.getRecordLineRange(renamed) : null;
      const remaining = WebviewClientHelpers.findLikelyNameReferences(sourceText, oldName, ownRange);
      if (remaining.length > 0) {
        vscode.postMessage({
          type: 'error',
          message:
            'iSDA: line(s) ' + remaining.join(', ') + ' in this source still look like they might reference "' + oldName +
            '" - not one of the SFLCTL/WINDOW/MNUBARCHC shapes this can auto-fix. Review those manually.',
        });
      }
    });
  });

  // Creates a brand-new, empty record format via DspfWriter.insertRecord
  // and immediately selects it - same pattern the DSPF designer's own
  // "+ Add record" uses. A name is required and must not collide with an
  // existing record in the file, checked client-side against the current
  // model first.
  newRecordBtn.addEventListener('click', () => {
    const name = (newRecordName.value || '').trim().toUpperCase();
    newRecordError.textContent = '';
    if (!name) { newRecordError.textContent = 'Enter a name for the new record format.'; return; }
    if (!WebviewClientHelpers.isValidDdsName(name)) { newRecordError.textContent = 'Not a valid DDS name (1-10 chars, starts with a letter or $#@).'; return; }
    if (model.records.some((r) => r.name === name)) { newRecordError.textContent = 'A record format named "' + name + '" already exists in this file.'; return; }

    commitMenuSourceChange((lines) => DspfWriter.insertRecord(model, lines, { name: name }), () => {
      newRecordName.value = '';
    });

    // Setting recordSelect.value to a name with no matching <option> yet is
    // a silent no-op (rebuildRecordSelect only "sticks" a value that's
    // already an existing <option>), so this has to happen AFTER
    // commitMenuSourceChange's own renderAll() call above has already run
    // once - same two-step fix the DSPF designer's own record-selection
    // bug required.
    if (model.records.some((r) => r.name === name)) {
      recordSelect.value = name;
      renderAll();
    }
  });

  // Duplicates the whole record via DspfWriter.copyRecord (own conditions/
  // keywords + every field/constant/help entry it owns, verbatim, under a
  // fresh auto-generated name) and immediately selects the new record -
  // same primitive and "land on the copy, let the user pick it up from
  // there" spirit as the DSPF designer's own Copy record button. Disabled
  // (via renderScreen's own recordCopyBtn.disabled) when the record's own
  // conditioning is too complex to safely reserialize.
  recordCopyBtn.addEventListener('click', () => {
    if (recordCopyBtn.disabled) return;
    const recordName = recordSelect.value;
    const rec = model.records.find((r) => r.name === recordName);
    if (!rec) return;

    const copiedName = DspfWriter.nextAvailableRecordName(model, rec.name);
    commitMenuSourceChange((lines) => DspfWriter.copyRecord(model, lines, rec, { name: copiedName }));

    // Same "select only after the new <option> genuinely exists" gotcha as
    // "+ Add record" above.
    if (model.records.some((r) => r.name === copiedName)) {
      recordSelect.value = copiedName;
      renderAll();
    }
  });

  // No confirmation prompt - same "it's a normal WorkspaceEdit, Ctrl+Z
  // undoes it" stance every other delete action in iSDA takes. Doesn't
  // auto-fix other keywords elsewhere in the file that might reference this
  // record by name (SFLCTL/WINDOW/MNUBARCHC) - only warns, using the same
  // advisory findLikelyNameReferences scan Rename already relies on above.
  // After deletion, falls back to whichever record rebuildRecordSelect's
  // own default picks (or the empty-file state if it was the last one).
  recordDeleteBtn.addEventListener('click', () => {
    const recordName = recordSelect.value;
    const rec = model.records.find((r) => r.name === recordName);
    if (!rec) return;

    const references = WebviewClientHelpers.findLikelyNameReferences(sourceText, rec.name, DspfWriter.getFullRecordLineRange(rec));
    commitMenuSourceChange((lines) => DspfWriter.deleteRecord(rec, lines), () => {
      if (references.length > 0) {
        vscode.postMessage({
          type: 'error',
          message:
            'iSDA: line(s) ' + references.join(', ') + ' in this source look like they might still reference "' + rec.name +
            '" (e.g. SFLCTL, WINDOW, MNUBARCHC) - deleting a record never rewrites other keywords that reference it. Review those manually.',
        });
      }
    });
  });

  const compileBtn = document.getElementById('compileBtn');
  compileBtn.addEventListener('click', () => {
    vscode.postMessage({ type: 'compileMenu' });
  });

  // Task L18 - "IBM i: Connected/Not connected/Not installed" badge, same
  // display-only logic as the DSPF designer's own copy in
  // buildWebviewTemplate.js - the extension host owns the actual check
  // (extension.ts's getCodeForIStatus) and pushes it via 'codeForIStatus'.
  const codeForIBadge = document.getElementById('codeForIBadge');
  function updateCodeForIBadge(installed, connected) {
    if (!codeForIBadge) return;
    codeForIBadge.classList.remove('connected', 'disconnected', 'unknown');
    if (!installed) {
      codeForIBadge.classList.add('unknown');
      codeForIBadge.textContent = 'IBM i: not installed';
      codeForIBadge.title = 'Code for IBM i extension not found - Compile Menu (CRTMNU) will not work until it is installed.';
    } else if (!connected) {
      codeForIBadge.classList.add('disconnected');
      codeForIBadge.textContent = 'IBM i: not connected';
      codeForIBadge.title = 'Code for IBM i is installed but not connected to a system - Compile Menu (CRTMNU) will not work until you connect.';
    } else {
      codeForIBadge.classList.add('connected');
      codeForIBadge.textContent = 'IBM i: connected';
      codeForIBadge.title = 'Code for IBM i is connected - Compile Menu (CRTMNU) is available.';
    }
    // Bug-fix follow-up (screenshot report): hide Compile Menu outright
    // when there's no live connection, rather than leaving it clickable and
    // doomed to fail - same "not connected" state the badge already
    // reports, just acted on instead of only displayed. Reappears the
    // moment 'codeForIStatus' next reports connected: true.
    if (compileBtn) compileBtn.classList.toggle('hidden', !connected);
  }

  // "Save" - same reasoning as the DSPF designer's own Save button
  // (buildWebviewTemplate.js): every edit already lands in the document's
  // live buffer via applyEdit, marking it dirty, but nothing writes it to
  // disk until VS Code's own Ctrl+S/Auto Save fires - not obvious from
  // inside a webview panel. handleSaveDocument in extension.ts does the
  // actual document.save() host-side.
  const saveDocBtn = document.getElementById('saveDocBtn');
  saveDocBtn.addEventListener('click', () => {
    vscode.postMessage({ type: 'saveDocument' });
  });

  // Suggestion C - dirty-state indicator, same as the DSPF designer's own
  // (buildWebviewTemplate.js's updateSaveButtonDirtyState) - the extension
  // host's postDirtyState covers BOTH the MNUDDS document and its MNUCMD
  // companion for this designer (see handleSaveDocument's own doc comment
  // in extension.ts), so this single indicator reflects either one being
  // dirty, matching what the Save button's own click actually saves.
  function updateSaveButtonDirtyState(isDirty) {
    saveDocBtn.classList.toggle('save-btn-dirty', !!isDirty);
    saveDocBtn.textContent = isDirty ? '\u{1F4BE} Save (unsaved changes)' : '\u{1F4BE} Save';
  }

  // Bug fix (direct request) - the MNUCMD source name shown here was
  // read-only text; clicking it now opens that companion source member,
  // resolved by extension.ts's getMenuCommandMemberUri() from THIS
  // document's own uri - same source file/library as the open MNUDDS
  // member (or the local sibling-file convention for a file:/streamfile:
  // document - see that function's own doc comment), never something
  // separately configured. Only wired as clickable for 'loaded'/'missing'
  // (both have a real - or soon-to-exist - companion location);
  // 'unsupported' has none, so it stays plain, unclickable text.
  if (cmdStatusEl) {
    if (commandStatus === 'loaded') cmdStatusEl.textContent = 'Commands: ' + commandFileName;
    else if (commandStatus === 'missing') cmdStatusEl.textContent = 'Commands: ' + commandFileName + ' (will be created on first edit)';
    else cmdStatusEl.textContent = 'Commands: unsupported for this document type - open a local .mnudds file or an IBM i member (Code for i) to edit options';

    if (commandStatus === 'loaded' || commandStatus === 'missing') {
      cmdStatusEl.classList.add('cmd-status-link');
      cmdStatusEl.title = 'Open ' + commandFileName;
      cmdStatusEl.addEventListener('click', () => {
        vscode.postMessage({ type: 'openCommandSource' });
      });
    }
  }

  recordSelect.addEventListener('change', renderAll);

  // Task E5e - Export screen: the menu's own screen, built by the same serialisers as the DSPF designer's. The file name base
  // (the menu member's name) is added host-side; the page only knows the record.
  const exportController = ScreenExportUi.createController({
    document: document,
    window: window,
    postMessage: (m) => vscode.postMessage(m),
    getScreen: () => lastScreen,
    getName: () => (lastScreen && lastScreen.recordName) || recordSelect.value || 'screen',
  });
  exportController.attach('');

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg.type === ScreenExportUi.SETTINGS_TYPE) {
      // Task E5e - the isda.export.* settings.
      exportController.applySettings(msg);
    } else if (msg.type === ScreenExportUi.REQUEST_TYPE) {
      // Task E5e - the iSDA: Export Screen Preview command, asking this (the active) designer for its current screen.
      void exportController.handleRequest(msg);
    } else if (msg.type === 'externalUpdate') {
      sourceText = msg.text;
      model = DspfParser.parseDspf(sourceText);
      renderAll();
    } else if (msg.type === 'externalCommandUpdate') {
      // The companion MNUCMD member changed outside this designer (its own
      // editor tab, another tool) - re-render just the options panel against
      // the new mapping. The screen itself is untouched by this.
      commandText = msg.text;
      cmdModel = MnuCmdEngine.parseMnuCmd(commandText);
      renderOptions();
    } else if (msg.type === 'menuCmdSaved') {
      // Task M4 - confirmation of OUR OWN applyMenuCmdOptionEdit, echoing
      // back the merged text the extension host actually wrote (computed
      // from a fresh read at write time, not from this webview's own
      // possibly-stale commandText - see the handler's own comment in
      // extension.ts). Adopting it here keeps this webview's local state
      // from drifting stale after its own edit; externalCommandUpdate above
      // doesn't fire for our own write (applyingCommandFromWebview
      // suppresses that echo on the open-document path, and the plain
      // workspace.fs.writeFile path has no change listener at all), so this
      // is the only place that local state gets refreshed after a save.
      commandText = msg.text;
      cmdModel = MnuCmdEngine.parseMnuCmd(commandText);
      renderOptions();
    } else if (msg.type === 'menuMessages') {
      // Task E4e - the host's answer (see requestMenuMessages).
      menuMessageFile = msg.msgf === undefined ? null : msg.msgf;
      (msg.entries || []).forEach((entry) => { if (entry && typeof entry.id === 'string') menuMessages[entry.id] = entry; });
      renderOptions();
    } else if (msg.type === 'menuMessagesStale') {
      // Task E4e - Compile Menu just rewrote the messages: forget what was read and ask again.
      Object.keys(menuMessages).forEach((id) => { delete menuMessages[id]; });
      menuMessagesAsked.clear();
      renderOptions();
    } else if (msg.type === 'codeForIStatus') {
      updateCodeForIBadge(msg.installed, msg.connected);
      if (msg.connected && !menuConnected) {
        // Connecting is the moment messages that could not be read ('not connected') are asked again.
        Object.keys(menuMessages).forEach((id) => {
          if (menuMessages[id] && menuMessages[id].ok === false && menuMessages[id].code === 'not-connected') { delete menuMessages[id]; menuMessagesAsked.delete(id); }
        });
        renderOptions();
      }
      menuConnected = !!msg.connected;
    } else if (msg.type === 'modTrackingConfig') {
      // Task M8 - only ever the STARTING values (see this message's own
      // sendModTrackingConfig() doc comment in extension.ts, shared with the
      // DSPF designer's own handling of the same message type); if the
      // person has already toggled either control this session, a live
      // settings.json change while the panel is open is deliberately NOT
      // clobbering that in-progress override.
      keepRemovedLinesSetting = msg.keepRemoved === true;
      if (!modTrackingSessionTouched) {
        modTrackingEnabled = !!msg.enabled;
        modTrackingPosition = msg.position === 'sequence' ? 'sequence' : 'end';
        modTrackingTag = DspfWriter.buildModTag(msg.tag, modTrackingPosition);
        modTrackingToggle.checked = modTrackingEnabled;
        modTrackingSeqToggle.checked = modTrackingPosition === 'sequence';
        applyModTrackingPositionUi();
      }
      syncKeepRemovedLines();
    } else if (msg.type === 'dirtyState') {
      updateSaveButtonDirtyState(msg.isDirty);
    } else if (msg.type === 'simulatorState') {
      // Task E3g - this file's saved scenarios and stored run-time values, from the extension host's workspaceState.
      // Normalised again here so a hand-edited state can never reach the panel in a bad shape. Not posted back:
      // loading is not a change.
      const state = IndicatorSim.normalizeState(msg);
      scenarios = state.scenarios;
      fieldValues = state.values;
      if (!IndicatorSim.findScenario(scenarios, selectedScenarioName)) selectedScenarioName = '';
      renderScreen();
    }
  });

  renderAll();
  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;

/**
 * Bakes dspfEngine.js and mnuCmdEngine.js (both plain, dependency-free JS -
 * see their own file headers) and the browser-bundled parser into a
 * self-contained HTML string with placeholder tokens, emitted as a small TS
 * module (menuWebviewTemplate.ts) that just does token substitution at
 * runtime. Same rationale as buildWebviewTemplate.js: uses a nonce-scoped
 * CSP (VS Code webview requirement) and postMessage to talk back to the
 * extension host, since a webview has no direct access to the filesystem or
 * the `vscode` module.
 */
const output = `// GENERATED FILE - do not edit directly. Run \`npm run build:webview-assets\` to regenerate
// (source: buildMenuWebviewTemplate.js, dspfEngine.js, dspfWriter.js, mnuCmdEngine.js, dist/dspfParser.browser.js).
const MNU_TEMPLATE: string = ${JSON.stringify(htmlTemplate)};

export type MenuCommandSourceStatus = 'loaded' | 'missing' | 'unsupported';

export function getMenuWebviewHtml(
  cspSource: string,
  nonce: string,
  initialSource: string,
  initialCommandSource: string,
  fileName: string,
  commandFileName: string,
  commandSourceStatus: MenuCommandSourceStatus,
  uiStyle: string = 'modern',
  uiTheme: string = 'green'
): string {
  return MNU_TEMPLATE
    .split(${JSON.stringify(NONCE_TOKEN)}).join(nonce)
    .split(${JSON.stringify(CSP_TOKEN)}).join(cspSource)
    .split(${JSON.stringify(FILENAME_TOKEN)}).join(fileName)
    .split(${JSON.stringify(INITIAL_SOURCE_JSON_TOKEN)}).join(JSON.stringify(initialSource))
    .split(${JSON.stringify(INITIAL_COMMAND_JSON_TOKEN)}).join(JSON.stringify(initialCommandSource))
    .split(${JSON.stringify(COMMAND_STATUS_JSON_TOKEN)}).join(JSON.stringify(commandSourceStatus))
    .split(${JSON.stringify(COMMAND_FILENAME_JSON_TOKEN)}).join(JSON.stringify(commandFileName))
    .split(${JSON.stringify(UI_STYLE_TOKEN)}).join(uiStyle)
    .split(${JSON.stringify(UI_THEME_TOKEN)}).join(uiTheme);
}
`;

fs.writeFileSync(path.join(__dirname, 'menuWebviewTemplate.ts'), output);
console.log('Generated src/menuWebviewTemplate.ts');
