const fs = require('fs');
const path = require('path');

const engineJs = fs.readFileSync(path.join(__dirname, 'dspfEngine.js'), 'utf8');
// KeywordSpec must load before dspfWriter.js, same "engine before
// writer" ordering DspfEngine already needs (dspfWriter.js's own UMD
// factory now takes both as globals in the browser).
const keywordSpecJs = fs.readFileSync(path.join(__dirname, 'keywordSpec.js'), 'utf8');
const writerJs = fs.readFileSync(path.join(__dirname, 'dspfWriter.js'), 'utf8');
// IndicatorSim (E3) reads DspfEngine, so it loads right after it.
const indicatorSimJs = fs.readFileSync(path.join(__dirname, 'indicatorSim.js'), 'utf8');
// E5e: the screen preview export (E5b serialiser, E5c PNG, E5d text, then the UI that joins them). Load order matters.
const screenExportJs = fs.readFileSync(path.join(__dirname, 'screenExport.js'), 'utf8');
const screenPngJs = fs.readFileSync(path.join(__dirname, 'screenPng.js'), 'utf8');
const screenTextJs = fs.readFileSync(path.join(__dirname, 'screenText.js'), 'utf8');
const screenExportUiJs = fs.readFileSync(path.join(__dirname, 'screenExportUi.js'), 'utf8');
const ScreenExportUiNode = require('./screenExportUi.js');
const clientHelpersJs = fs.readFileSync(path.join(__dirname, 'webviewClientHelpers.js'), 'utf8');
const parserBundleJs = fs.readFileSync(path.join(__dirname, '../dist/dspfParser.browser.js'), 'utf8');
// E11g1: System/36 DSPF36 (SFGR) source. The parser loads first (the model and the writer read it as a global), then the
// model (SFGR text -> the same record and field model the DDS parser gives) and the writer (used by the panels, E11g2 on).
const sfgrParserJs = fs.readFileSync(path.join(__dirname, 'sfgrParser.js'), 'utf8');
const sfgrModelJs = fs.readFileSync(path.join(__dirname, 'sfgrModel.js'), 'utf8');
const sfgrWriterJs = fs.readFileSync(path.join(__dirname, 'sfgrWriter.js'), 'utf8');

// Build the full HTML at Node build time with plain-text placeholder tokens for the
// values only known at TS runtime (nonce, cspSource, fileName, initialSource).
//
// Deliberately NOT using TS template-literal syntax in the *generated* output: the
// embedded JS source files contain literal backtick characters in their JSDoc comments
// (e.g. `updates`), which would prematurely terminate a TS template literal if written
// out as raw backtick-delimited source. Instead the whole HTML is stored as one
// JSON.stringify'd string constant (backticks need no escaping inside a JSON string)
// and the placeholders are substituted at runtime with plain string .split/.join.
const NONCE_TOKEN = '%%DSPF_NONCE%%';
const CSP_TOKEN = '%%DSPF_CSP_SOURCE%%';
const FILENAME_TOKEN = '%%DSPF_FILENAME%%';
const INITIAL_SOURCE_JSON_TOKEN = '%%DSPF_INITIAL_SOURCE_JSON%%';
// 'modern' or 'classic' - persisted extension-host-side (see extension.ts) and
// shared with the menu designer, so switching styles in one designer is
// reflected in the other next time it's opened. Baked into the initial HTML
// (rather than only set client-side) to avoid a flash of the wrong style.
const UI_STYLE_TOKEN = '%%DSPF_UI_STYLE%%';
// 'green' (default, no CSS override needed) | 'amber' | 'cyan' | 'violet' |
// 'white'. Task L56: now affects BOTH --chrome-accent (panel chrome) AND
// --accent (the grid emulation's own screen-default color, classic UI
// included) - see the :root/body[data-ui-theme=...] comments in the
// <style> block. Same persistence/sharing story as UI_STYLE_TOKEN.
const UI_THEME_TOKEN = '%%DSPF_UI_THEME%%';
// E11g1: 'dds' (default) or 'sfgr' - what the source is. Baked into <body data-source-kind> so the CSS can hide the
// DDS-only controls before any script runs, and read by the page to choose its parser.
const SOURCE_KIND_TOKEN = '%%DSPF_SOURCE_KIND%%';

const htmlTemplate = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src ${CSP_TOKEN} 'unsafe-inline'; script-src 'nonce-${NONCE_TOKEN}';" />
<title>DDS Screen Design</title>
<style>
  :root {
    --bg: #0b0f0d; --panel: #111815; --panel-border: #23312b; --ink: #cfe8d8; --ink-dim: #6f8c7d;
    --accent: #33ff66; --accent-rgb: 51, 255, 102; --warn: #ff8a5c;
    --mono: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
    --ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);
    /* Task L56: Accent color picker for BOTH UI styles, not modern-only -
       matches real ACS 5250's own "Edit Colors" session setting, which
       lets a person retint their whole 5250 session away from the
       default green (a genuinely common ask - classic monochrome 5250
       terminals shipped in green/amber/white phosphor variants, same as
       the choices offered here). --accent is the screen's OWN default
       field/constant color (real DDS's "green-screen default" for
       anything with no explicit COLOR keyword); --chrome-accent is the
       panel-chrome color. Both are now driven off the SAME
       body[data-ui-theme=...] block further down regardless of
       data-ui-style, so picking e.g. "Amber" recolors the screen default
       in CLASSIC UI exactly the same way it already recolored modern's
       chrome - previously --chrome-accent alone was themeable and
       --accent stayed pinned to green no matter what. They default to
       the same value here so an unthemed screen (uiTheme="green") still
       looks identical in both styles. Either way, an explicit COLOR
       keyword on a field/constant always overrides both of these
       (applied as an inline style - see dspfEngine.js's renderFieldDiv),
       matching real DDS's own "explicit COLOR beats the green-screen
       default" behavior - unchanged by this task. */
    --chrome-accent: var(--accent);
    --chrome-accent-rgb: var(--accent-rgb);
  }
  * { box-sizing: border-box; }
  /* Bug fix: body used to be "min-height: 100vh" (unbounded) with the three
     grid columns (aside / main / .props-panel) each individually marked
     "overflow-y: auto"/"overflow: auto" - but that overflow rule is INERT
     unless a column's own height is actually CONSTRAINED to something
     smaller than its content. Since nothing here bounded it, a screen with
     enough fields/keywords to overflow the viewport (the Properties panel
     grows with each field's keyword list - common for a real DSPF) just
     made the whole BODY grow taller than the viewport instead, so the
     browser's own page-level scrollbar took over and scrolled ALL THREE
     columns together as one unit - scrolling to see more properties dragged
     the screen preview in main up and out of view right along with it,
     even though nothing about the preview itself needed to move. Pinning
     body to the actual viewport height (not just a minimum) and clipping
     it is what makes each column's own "overflow-y: auto" actually take
     effect - now every column scrolls independently within its own space,
     and the screen preview stays put while the properties list scrolls.
     Same fix as buildMenuWebviewTemplate.js's copy of this comment. */
  html, body { height: 100vh; overflow: hidden; }
  body { margin: 0; background: var(--bg); color: var(--ink); font-family: var(--mono); display: grid; grid-template-columns: 240px 1fr 300px; }
  aside, .props-panel { background: var(--panel); border-right: 1px solid var(--panel-border); padding: 16px; overflow-y: auto; min-height: 0; }
  .props-panel { border-right: none; border-left: 1px solid var(--panel-border); }
  h1 { font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ink-dim); margin: 0 0 4px; }
  h2 { font-size: 16px; margin: 0 0 14px; color: var(--chrome-accent); font-weight: 600; }
  select, input[type=text], input[type=number] { width: 100%; background: #0d1310; color: var(--ink); border: 1px solid var(--panel-border); padding: 6px 8px; font-family: var(--mono); font-size: 13px; }
  .field-row { margin-bottom: 10px; }
  /* Task P5d - Record/Screen-size selects DUPLICATED into the pinned
     toolbar (a horizontal strip, hidden entirely under classic - see
     .props-pinned-toolbar below) need a compact inline layout (label
     beside its select, no bottom margin eating into the toolbar's own
     row height) rather than the aside's own stacked block layout
     (label above select) that plain .field-row assumes. Scoped to
     .toolbar-field-row only, so every .field-row still living in the
     aside is untouched. */
  .toolbar-field-row { display: flex; align-items: center; gap: 6px; margin-bottom: 0; }
  .toolbar-field-row label { white-space: nowrap; }
  .field-row label { display: block; font-size: 10px; color: var(--ink-dim); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 4px; }
  .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  /* Task L76 - MNUBARDSP's 3 Name inputs (Menu-bar record/Choice field/
     Pull-down input field) need a 3-wide row; .two-col's fixed 2-column
     grid would wrap a 3rd child onto its own new row instead, so this is
     a flex variant (same shape as buildMenuWebviewTemplate.js's own
     .two-col) that stretches evenly across however many children it's
     given. */
  .three-col { display: flex; gap: 8px; }
  .three-col > * { flex: 1; min-width: 0; }
  .choice-row { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; }
  /* min-width:0 removes the default flex min-width floor so a genuinely
   * flexible field (style="flex:1" - the sibling CHOICE keyword editor's
   * text box, or MNUBARCHC's pulldown-record box, each the one field on
   * their row meant to use whatever space is left) can actually shrink
   * instead of overflowing its row. The only OTHER input on either of
   * these rows is the fixed-width id/# box, which still had the
   * browser's default flex-shrink:1, so once min-width:0 removed its
   * floor too, a narrow sidebar (see the properties panel) could
   * compress even that fixed box below its declared width (reported
   * bug: MNUBARCHC's id/# not fully visible in the picker).
   * flex-shrink:0 here stops that; the one field meant to flex sets
   * flex-shrink:1 itself via its inline "flex:1" shorthand,
   * which (inline style) always wins over this class rule for that field. */
  .choice-row input { min-width: 0; flex-shrink: 0; }
  .choice-row button { flex-shrink: 0; }
  main { padding: 30px; display: flex; flex-direction: column; align-items: center; gap: 14px; overflow: auto; min-height: 0; }
  .screen-frame { background: #050705; border: 1px solid #1c2a22; border-radius: 4px; padding: 20px; box-shadow: inset 0 0 40px rgba(0,0,0,0.6); }
  .ruler-wrap { display: grid; grid-template-columns: auto 1fr; grid-template-rows: auto 1fr; position: relative; }
  .ruler-corner, .ruler-cols, .ruler-rows { font-family: var(--mono); font-size: 14px; line-height: 1.4em; white-space: pre; color: var(--ink-dim); user-select: none; pointer-events: none; }
  .ruler-cols { letter-spacing: 0; }
  .ruler-rows { text-align: right; padding-right: 4px; }
  /* Crosshair (pairs with the ruler above - Task L11's own follow-up): two
     thin guide lines that track the mouse over the design canvas, anchored
     to .ruler-wrap (NOT .dspf-screen itself, which gets fully replaced on
     every render() - see updateCrosshairPosition's own comment) so they
     span the full ruler-wrap height/width, crossing through the column/row
     ruler labels too, not just the screen area - visually ties the cursor
     position back to the ruler's own numbers. */
  .crosshair-v, .crosshair-h { position: absolute; background: var(--accent); opacity: 0.35; pointer-events: none; z-index: 5; grid-column: 1 / -1; grid-row: 1 / -1; }
  .crosshair-v { width: 1px; top: 0; bottom: 0; }
  .crosshair-h { height: 1px; left: 0; right: 0; }
  .crosshair-readout { font-family: var(--mono); font-size: 12px; color: var(--ink-dim); margin-top: 4px; }
  #screenOutput { position: relative; }
  .dspf-screen { display: grid; font-family: var(--mono); font-size: 14px; line-height: 1.4em; position: relative; z-index: 1; }
  .dspf-screen-backdrop-layer { position: absolute; top: 0; left: 0; opacity: 0.32; filter: grayscale(0.5); pointer-events: none; z-index: 0; }
  .dspf-screen-backdrop-layer .dspf-screen { z-index: 0; }
  .dspf-field { white-space: pre; color: var(--dspf-fg, var(--accent)); cursor: grab; user-select: none; border: 1px solid transparent; position: relative; z-index: 1; }
  /* Task P14 - a stacked (multi-record) screen: every field paints the screen-frame
     background under its own cells, so a later record overwrites the earlier one
     instead of printing over it. :where() keeps this at zero specificity, so
     reverse-video (.dspf-reverse) and the selected highlight still win; the selected
     rule below re-adds the opaque base underneath its translucent tint. */
  :where(.dspf-screen.dspf-stacked .dspf-field) { background-color: var(--dspf-cell-bg, #050705); }
  .dspf-screen.dspf-stacked .dspf-field.selected { background: linear-gradient(rgba(var(--accent-rgb),0.08), rgba(var(--accent-rgb),0.08)), var(--dspf-cell-bg, #050705); }
  .compare-record-row[data-order]::after { content: '  \\2190 layer ' attr(data-order); color: var(--ink-dim); font-size: 11px; }
  .dspf-field:hover { border-color: rgba(var(--accent-rgb),0.4); }
  .dspf-field.selected { border-color: var(--accent); background: rgba(var(--accent-rgb),0.08); }
  /* Task L10: rubber-band drag-select rectangle - fixed-position (drawn in
     viewport coordinates, not the grid) since it tracks the raw mouse
     position across a canvas that may itself be scrolled. */
  .dspf-rubber-band { position: fixed; border: 1px dashed var(--accent); background: rgba(var(--accent-rgb),0.08); pointer-events: none; z-index: 50; }
  .dspf-field.dragging { cursor: grabbing; opacity: 0.7; }
  .dspf-field.locked { cursor: not-allowed; }
  .dspf-field.locked:hover { border-color: rgba(255,138,92,0.5); }
  /* No color override here on purpose: a constant/field with no COLOR
     keyword of its own inherits .dspf-field's default color (green in
     classic UI, the chosen theme accent in modern UI - see the
     body[data-ui-style="modern"] override below), matching real IBM i
     SDA where an unstyled constant is just as green as an unstyled named
     field. A COLOR keyword, when present, is applied as an inline style
     by renderFieldDiv (dspfEngine.js) and always wins over both of these
     class rules regardless of specificity. */
  .dspf-hi { filter: brightness(1.6); font-weight: 600; }
  /* Real IBM i SDA reverse image swaps the field's OWN foreground/background: the
     field's assigned color becomes the background, and the screen's background
     becomes the text color - it stays readable and keeps the field's color
     identity. This used to read "background: currentColor" while ALSO setting
     "color: #050705 !important" in the very same rule - currentColor resolves
     against the FINAL cascaded color for the element, which (because of the
     !important here) was always that same near-black, so background and text
     ended up identical near-black-on-near-black, indistinguishable from the
     #050705 screen-frame background behind it - the field visually vanished
     instead of reversing. Reading --dspf-fg (the field's original color, set as
     its own custom property - see renderFieldDiv in dspfEngine.js) instead of
     currentColor sidesteps that entirely: it's independent of whatever color
     ends up being on this element. */
  .dspf-reverse { background: var(--dspf-fg, var(--accent)); color: #050705 !important; }
  .dspf-underline { text-decoration: underline; }
  .dspf-blink { animation: dspf-blink 1s steps(1) infinite; }
  .dspf-protect { opacity: 0.65; }
  /* E11f - DSPATR(CS) column separators: a thin vertical line at the right edge of every character cell of the field. */
  .dspf-cs { background-image: repeating-linear-gradient(to right, transparent 0, transparent calc(1ch - 1px), rgba(var(--accent-rgb),0.55) calc(1ch - 1px), rgba(var(--accent-rgb),0.55) 1ch); }
  /* E11f - an input field that a later SFGR format has cleared the rows around: still there and still accepting input (B-2), so dimmed and dashed. */
  .dspf-covered { opacity: 0.45; outline: 1px dashed rgba(255,138,92,0.7); outline-offset: -1px; }
  /* E11f - the I / O / B tick in the top-right corner of an SFGR field (data-usage-mark carries the letter). */
  .dspf-usage-mark::after { content: attr(data-usage-mark); position: absolute; right: 0; top: -0.2em; font-size: 8px; line-height: 1; color: var(--ink-dim); pointer-events: none; }
  /* Field usage — only emitted for nameType=FIELD divs (never constants/help).
     Input (I) and Both (B): underlined, matching the 5250 terminal's own
     input-field indicator shown in IBM SDA Design Image.
     Output (O): no underline; display-only fields are already visually
     distinguished by the absence of the underline and the 'O' in the tooltip.
     dspf-dtype-char / dspf-dtype-num are emitted as rendering hooks — no
     color override here; the X / 9 placeholder text already distinguishes
     character from numeric, so a visual tint would be redundant. */
  .dspf-field.dspf-usage-i,
  .dspf-field.dspf-usage-b { text-decoration: underline; text-underline-offset: 3px; }
  /* DSPATR(PC) "position cursor" - real 5250 puts the cursor here on display; there's
     no text-attribute equivalent to render, so instead overlay a solid block at the
     field's first character that blinks like an actual terminal cursor. Only the one
     candidate resolveScreen's markFirstCursorField() picked (screen's first eligible
     PC field) gets this class, even if several fields in the DDS are marked PC. */
  /* E3k - the cursor CSRLOC places: the same blinking block as the DSPATR(PC) marker, on its own grid cell. */
  .dspf-csrloc-cursor { background: var(--accent); animation: dspf-blink 1s steps(1) infinite; pointer-events: none; z-index: 3; }
  .dspf-cursor-pos::before {
    content: '';
    position: absolute;
    left: 0; top: 0;
    width: 1ch; height: 100%;
    background: var(--dspf-fg, var(--accent));
    animation: dspf-blink 1s steps(1) infinite;
    pointer-events: none;
    z-index: 2;
  }
  @keyframes dspf-blink { 50% { opacity: 0; } }
  .dspf-subfile-preview {
    background: repeating-linear-gradient(45deg, rgba(255,138,92,0.06), rgba(255,138,92,0.06) 4px, transparent 4px, transparent 8px);
    border: 1px dashed rgba(255,138,92,0.35) !important;
    cursor: not-allowed !important; pointer-events: none;
  }
  .dspf-field[data-tag^="subfile-edit-row-"] { border-color: rgba(var(--accent-rgb),0.15); }
  .dspf-field[data-tag^="subfile-edit-row-"]:hover { border-color: var(--accent); background: rgba(var(--accent-rgb),0.06); }
  .dspf-window-border {
    position: relative; border: 2px solid #3a5a45; background: #0a0f0c; border-radius: 2px;
    box-shadow: 3px 3px 0 rgba(0,0,0,0.5); pointer-events: none; z-index: 0;
  }
  .dspf-window-border.dspf-window-default-position { border-style: dashed; border-color: var(--warn); }
  /* WDWBORDER's *DSPATR - only HI (bolder border) and BL (blinking, reusing
     the same dspf-blink keyframes text fields already use) have a
     meaningful CSS-border equivalent; RI/UL/ND/CS aren't rendered here.
     *COLOR itself is applied as an inline style (see renderScreenHtml),
     since it varies per-window and always overrides these defaults. */
  .dspf-window-border.dspf-window-border-hi { border-width: 3px; }
  .dspf-window-border.dspf-window-border-blink { animation: dspf-blink 1s steps(1) infinite; }
  /* WDWBORDER's *CHAR group - once any of the 8 border-position characters
     is set, the plain CSS box border above is suppressed entirely (no
     border/shadow) in favor of the actual character overlay rendered as
     .dspf-window-char cells (see dspfEngine.js's renderWindowBorderCharsHtml) -
     the two are alternative representations of the same keyword group, not
     meant to be layered together. */
  .dspf-window-border.dspf-window-border-charmode { border-color: transparent; box-shadow: none; }
  .dspf-window-char {
    white-space: pre; color: var(--ink-dim); pointer-events: none; user-select: none;
    position: relative; z-index: 1; text-align: center;
  }
  .dspf-window-title {
    position: absolute; top: -1px; left: 8px; transform: translateY(-50%);
    background: #0a0f0c; padding: 0 6px; font-size: 11px; color: var(--ink-dim);
    pointer-events: auto;
  }
  .dspf-window-title.dspf-window-title-editable { cursor: pointer; }
  .dspf-window-title.dspf-window-title-editable:hover { color: var(--accent); }
  .dspf-window-move-handle {
    position: absolute; top: 0; left: 0; right: 0; height: 14px; cursor: move; pointer-events: auto; z-index: 1;
  }
  .dspf-window-resize-handle {
    position: absolute; bottom: -4px; right: -4px; width: 12px; height: 12px;
    background: #3a5a45; border: 1px solid var(--panel-border); border-radius: 2px;
    cursor: nwse-resize; pointer-events: auto; z-index: 1;
  }
  .dspf-window-resize-handle:hover, .dspf-window-move-handle:hover { background: var(--accent); }
  .dspf-window-border.dspf-window-locked .dspf-window-move-handle,
  .dspf-window-border.dspf-window-locked .dspf-window-resize-handle { cursor: not-allowed; opacity: 0.4; }
  .dspf-field.dspf-widget-radio, .dspf-field.dspf-widget-checkbox {
    display: flex; flex-direction: column; justify-content: center; white-space: normal; z-index: 1;
  }
  .dspf-choice-row { display: flex; align-items: center; gap: 4px; line-height: 1.3em; }
  /* E10c - a choice drawn in the state its control value gives (CHCAVAIL / CHCUNAVAIL / CHCSLT colours). */
  .dspf-choice-colored { color: var(--dspf-fg); }
  .dspf-choice-colored .dspf-choice-glyph { color: inherit; }
  .dspf-choice-unavailable { opacity: 0.85; }
  .dspf-pshbtn.dspf-choice-colored { color: var(--dspf-fg); border-color: var(--dspf-fg); }
  .dspf-pshbtn.dspf-choice-unavailable { border-style: dashed; }
  .dspf-pshbtn.dspf-choice-selected { background: #2a4a38; }
  .dspf-choice-nd { visibility: hidden; }
  /* E10d - the radio button / check box a selection list draws before each item (*SLTIND), kept out of the layout. */
  .dspf-field[data-choice-marker] { position: relative; overflow: visible; }
  .dspf-field[data-choice-marker]::before { content: attr(data-choice-marker); position: absolute; right: 100%; margin-right: 1ch; color: var(--dspf-fg, inherit); white-space: pre; }
  .dspf-choice-glyph { color: var(--ink-dim); font-family: var(--mono); }
  .dspf-field.dspf-cntfld {
    display: flex; flex-direction: column; white-space: normal; z-index: 1;
  }
  .dspf-cntfld-line { line-height: 1.4em; }
  .dspf-window-msgline {
    white-space: pre; color: var(--warn); background: rgba(255,138,92,0.1);
    pointer-events: none; z-index: 1; overflow: hidden;
  }
  /* E4c: the text of an ERRMSGID / SFLMSGID is not known (not connected, not found): the ID is shown, dimmer. */
  .dspf-msgline-unresolved { font-style: italic; opacity: 0.8; }
  /* SFLEND(*SCRBAR) - a design-time-only reference strip along the
   * subfile's own reserved right-edge columns; matches the other
   * protected/reference layers (dashed-ish, muted) rather than a real
   * editable field. Never wired for click/drag - see resolveSubfilePreview's
   * own doc comment on why this is display-only. */
  .dspf-subfile-scrollbar {
    display: flex; flex-direction: column; align-items: center; justify-content: space-between;
    background: rgba(var(--accent-rgb),0.08); border-left: 1px dashed rgba(var(--accent-rgb),0.4);
    color: var(--chrome-accent); pointer-events: none; z-index: 1; overflow: hidden; font-size: 11px;
  }
  .dspf-scrollbar-arrow { line-height: 1; flex: 0 0 auto; opacity: 0.85; }
  .dspf-scrollbar-track {
    flex: 1 1 auto; width: 60%; margin: 2px 0; background: rgba(var(--accent-rgb),0.15);
    border-radius: 2px; display: flex; align-items: flex-start; min-height: 0;
  }
  .dspf-scrollbar-thumb {
    width: 100%; height: 35%; min-height: 4px; background: rgba(var(--accent-rgb),0.55); border-radius: 2px;
  }
  /* SFLEND(*MORE) - the reserved "More.../Bottom" line right below the
   * last rendered subfile row, right-aligned at the display's right edge
   * (task P8: positions 67-80 / 119-132 with the attribute characters at both
   * ends; inside a window, the subfile's own column span). Design-time-only, like the
   * scroll-bar strip above - not an editable field. */
  .dspf-subfile-more-line {
    white-space: pre; text-align: right; color: var(--chrome-accent); opacity: 0.85;
    font-style: italic; pointer-events: none; z-index: 1; overflow: hidden;
  }
  /* Task P7 - SFLEND end-of-subfile state. The scroll box sits one page above
   * the bottom button while the SFLEND indicator is off ("more"), and on top of
   * the bottom button when it is on ("bottom"). Unconditioned SFLEND (state
   * unknown) keeps the default top position. */
  .dspf-scrollbar-track { position: relative; }
  .dspf-scrollbar-thumb-more, .dspf-scrollbar-thumb-bottom { position: absolute; left: 0; }
  .dspf-scrollbar-thumb-more { bottom: 35%; }
  .dspf-scrollbar-thumb-bottom { bottom: 0; }
  /* Task P7 - SFLEND / SFLEND(*PLUS): the "+" on the subfile's last line. */
  .dspf-subfile-plus {
    color: var(--chrome-accent); opacity: 0.85; text-align: center; font-weight: bold;
    pointer-events: none; z-index: 1; overflow: hidden;
  }
  .dspf-field.dspf-widget-button { background: transparent; z-index: 1; }
  .dspf-widget-button {
    width: 100%; height: 100%; background: #14261c; color: var(--chrome-accent);
    border: 1px solid #3a5a45; border-radius: 3px; font-family: var(--mono);
    font-size: 12px; cursor: grab; padding: 2px 8px;
  }
  /*
   * PSHBTNFLD with PSHBTNCHC choices: a grid of buttons whose column
   * widths/gutter are set inline (in ch units) by widgetInnerHtml.
   */
  .dspf-field.dspf-widget-pshbtn { background: transparent; z-index: 1; }
  .dspf-pshbtn-grid { display: grid; height: 100%; align-items: stretch; }
  .dspf-pshbtn {
    background: #14261c; color: var(--chrome-accent); border: 1px solid #3a5a45;
    border-radius: 3px; font-family: var(--mono); font-size: 12px; cursor: grab;
    padding: 0 4px; white-space: nowrap; overflow: hidden; text-overflow: clip;
  }
  .dspf-pshbtn-gap { display: block; }
  .dspf-field.dspf-widget-menubar { display: flex; align-items: center; white-space: nowrap; background: #10231a; z-index: 1; }
  .dspf-menubar-sep { white-space: pre; overflow: hidden; pointer-events: none; line-height: 1.4em; }
  .dspf-menubar-choice {
    display: inline-block; padding: 0 4px; cursor: pointer; color: var(--ink);
    box-sizing: border-box;
  }
  .dspf-menubar-choice:hover, .dspf-menubar-choice.dspf-menubar-open { background: var(--accent); color: #0a0f0c; }
  .dspf-pulldown-border { z-index: 2; }
  /* .dspf-pulldown-field must out-rank EVERY widget-type z-index rule above
   * (.dspf-field.dspf-widget-radio/-checkbox/-button/-menubar, .dspf-field.dspf-cntfld)
   * so a PULLDOWN overlay's own fields always paint above .dspf-pulldown-border's
   * opaque background - that's the whole point of z-index:3 here. A bare
   * .dspf-pulldown-field (one class, specificity 0,1,0) LOSES that fight
   * against those widget rules (two classes each, specificity 0,2,0) no
   * matter where it sits in this file - CSS specificity always beats source
   * order. The result: any SNGCHCFLD/MLTCHCFLD (radio/checkbox), button,
   * CNTFLD, or (in principle) menu-bar field placed inside a PULLDOWN record
   * silently computed z-index:1, one below the border's z-index:2, so the
   * border's own background painted OVER the choice text - it was still
   * there in the DOM with correct color/content, just visually hidden
   * behind the border (reported bug: "choice pulldown/menu showing empty").
   * Matching .dspf-field.dspf-pulldown-field here (still two classes, same
   * 0,2,0 specificity as every rule above) makes source order the
   * tiebreaker again - and this rule already sits after all of them. */
  .dspf-field.dspf-pulldown-field { z-index: 3; }
  .dspf-field.dspf-pulldown-field.dspf-widget-radio, .dspf-field.dspf-pulldown-field.dspf-widget-checkbox { background: #0a0f0c; }
  .status { color: var(--ink-dim); font-size: 11px; }
  /* Bug fix - Save/Compile results now surface here (in the canvas, right
     below #mainHint), not ONLY as a VS Code toast notification easy to
     miss - see extension.ts's compileDspf/handleSaveDocument, which now
     postMessage a 'compileResult'/'saveResult' the webview renders into
     this element (window.addEventListener('message', ...) below), in
     ADDITION to (not instead of) the existing vscode.window.show*Message
     calls for anyone invoking Compile from outside this webview (e.g. the
     command palette on a member with no designer open). Auto-hides on the
     next successful render() so a stale success/failure message doesn't
     linger forever once the person's moved on. */
  .canvas-message { font-size: 12px; padding: 6px 10px; border-radius: 3px; border: 1px solid; white-space: pre-line; }
  .canvas-message.ok { color: var(--chrome-accent); border-color: var(--chrome-accent); background: rgba(var(--chrome-accent-rgb), 0.08); }
  .canvas-message.fail { color: var(--warn); border-color: var(--warn); background: rgba(255, 138, 92, 0.1); }
  /* Task E2e - the compile messages of the last failed compile: a dismissible panel under the canvas message, one row per
     message (click selects the record / field it is about), a count badge on the record list, the breadcrumb and the
     props panel, and a dashed outline on the canvas field. Not cleared by render(): it follows the host's messages. */
  .compile-panel { font-size: 12px; border: 1px solid var(--warn); border-radius: 3px; background: rgba(255, 138, 92, 0.06); }
  .compile-panel-head { display: flex; align-items: center; gap: 8px; padding: 4px 8px; color: var(--warn); }
  .compile-panel-head .compile-panel-title { flex: 1; }
  .compile-panel-close { background: none; border: none; color: inherit; cursor: pointer; font-size: 14px; line-height: 1; padding: 0 2px; }
  .compile-panel-list { max-height: 150px; overflow-y: auto; border-top: 1px solid var(--panel-border); }
  .compile-msg { display: flex; gap: 8px; align-items: baseline; width: 100%; text-align: left; padding: 3px 8px; background: none; border: none; border-bottom: 1px solid var(--panel-border); color: var(--ink, inherit); font: inherit; }
  .compile-msg:last-child { border-bottom: none; }
  .compile-msg.clickable { cursor: pointer; }
  .compile-msg.clickable:hover { background: rgba(255, 255, 255, 0.06); }
  .compile-msg-where { color: var(--ink-dim); min-width: 52px; white-space: nowrap; }
  .compile-msg-code { color: var(--ink-dim); white-space: nowrap; }
  .compile-msg-text { flex: 1; white-space: pre-wrap; }
  .compile-sev.error { color: #ff7b72; }
  .compile-sev.warning { color: var(--warn); }
  .compile-sev.information { color: var(--ink-dim); }
  .compile-badge { display: inline-block; min-width: 14px; padding: 0 4px; margin-left: 5px; border-radius: 8px; font-size: 10px; line-height: 14px; text-align: center; color: #101010; background: var(--warn); }
  .compile-badge.error { background: #ff7b72; }
  .compile-badge.information { background: var(--ink-dim); }
  .props-compile-msgs { margin: 4px 0 6px; border: 1px solid var(--warn); border-radius: 3px; font-size: 12px; }
  .dspf-field.compile-msg-error { outline: 1px dashed #ff7b72; outline-offset: 1px; }
  .dspf-field.compile-msg-warning { outline: 1px dashed var(--warn); outline-offset: 1px; }
  body[data-ui-style="modern"] .compile-panel,
  body[data-ui-style="modern"] .props-compile-msgs { border-radius: 8px; overflow: hidden; }
  body[data-ui-style="modern"] .compile-panel-head { background: rgba(255, 138, 92, 0.1); }
  body[data-ui-style="modern"] .compile-badge { border-radius: 9px; }
  .warn { color: var(--warn); font-size: 12px; margin-top: 8px; }
  /* Task L18 - "IBM i: Connected/Not connected/Not installed" badge. Chrome
     UI (aside panel), so this uses --chrome-accent/--warn/--ink-dim, never
     --accent (grid-only, see the --chrome-accent comment in :root above) -
     connected borrows the same chrome-accent styling save-btn/compile-btn
     already use for a "this works" affordance, not-connected reuses --warn
     (the same color the confirm-dialog/rename-error/size-bounds-warning
     already use for "needs attention"), unknown/not-installed is muted
     --ink-dim (a neutral "nothing to act on right now" state, not a warning -
     Compile/Resolve/Add-from-DB never being reachable without the extension
     installed isn't a per-session problem the badge should alarm about).
  */
  .codefori-badge {
    display: block; font-size: 11px; padding: 5px 8px; margin-bottom: 10px;
    border-radius: 4px; border: 1px solid var(--panel-border); color: var(--ink-dim);
  }
  .codefori-badge.connected { color: var(--chrome-accent); border-color: var(--chrome-accent); background: #142018; }
  .codefori-badge.disconnected { color: var(--warn); border-color: var(--warn); }
  .codefori-badge.unknown { color: var(--ink-dim); border-color: var(--panel-border); }
  #sizeBoundsWarning { white-space: pre-line; }
  #overlapWarning { white-space: pre-line; }
  .rename-row { display: flex; gap: 6px; margin-top: 8px; }
  .rename-input { flex: 1; min-width: 0; background: #0d1310; color: var(--ink); border: 1px solid var(--panel-border); padding: 6px 8px; font-family: var(--mono); font-size: 12px; }
  .rename-btn { background: #142018; color: var(--chrome-accent); border: 1px solid var(--panel-border); padding: 6px 8px; font-family: var(--mono); font-size: 11px; cursor: pointer; }
  .rename-btn:hover { border-color: var(--chrome-accent); }
  .rename-error { color: var(--warn); font-size: 11px; margin-top: 6px; min-height: 1.3em; }
  .delete-hint { color: var(--ink-dim); font-size: 11px; margin-top: 10px; }
  .confirm-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.55); display: flex; align-items: center; justify-content: center; z-index: 1000; }
  .confirm-dialog { background: var(--panel); border: 1px solid var(--warn); border-radius: 6px; padding: 18px; max-width: 380px; font-family: var(--mono); }
  .confirm-dialog-title { color: var(--warn); font-size: 13px; font-weight: 600; margin-bottom: 8px; }
  .confirm-dialog-body { font-size: 12px; color: var(--ink); line-height: 1.5; margin-bottom: 14px; }
  .confirm-dialog-actions { display: flex; gap: 8px; justify-content: flex-end; }
  .confirm-dialog-actions button.danger { color: var(--warn); border-color: var(--warn); }
  /* Task L14 - "Add fields from database file" picker. Reuses .confirm-overlay's
     own backdrop/centering, but its own wider/neutral dialog variant (not
     .confirm-dialog's warning-amber border/380px cap, which is specifically
     for destructive-action confirmations) since this is a neutral multi-step
     form, not a warning. */
  .dbfields-dialog { background: var(--panel); border: 1px solid var(--panel-border); border-radius: 6px; padding: 18px; width: 480px; max-width: 90vw; max-height: 80vh; overflow-y: auto; font-family: var(--mono); }
  .dbfields-dialog-title { color: var(--chrome-accent); font-size: 13px; font-weight: 600; margin-bottom: 10px; }
  .dbfields-row { display: flex; gap: 8px; margin-bottom: 8px; }
  .dbfields-row input[type="text"] { flex: 1; min-width: 0; background: #0d1310; color: var(--ink); border: 1px solid var(--panel-border); padding: 5px 6px; font-family: var(--mono); font-size: 12px; }
  .dbfields-row input#dbf-library { flex: 0 0 100px; }
  .dbfields-list { border: 1px solid var(--panel-border); border-radius: 4px; margin: 10px 0; max-height: 260px; overflow-y: auto; }
  .dbfields-list-row { display: flex; align-items: center; gap: 8px; padding: 5px 8px; font-size: 11px; border-bottom: 1px solid var(--panel-border); cursor: pointer; }
  .dbfields-list-row:last-child { border-bottom: none; }
  .dbfields-list-row:hover { background: rgba(var(--accent-rgb),0.06); }
  .dbfields-list-row .fname { color: var(--accent); width: 90px; flex-shrink: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dbfields-list-row .fattrs { color: var(--ink-dim); width: 64px; flex-shrink: 0; }
  .dbfields-list-row .ftext { color: var(--ink-dim); flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dbfields-status { color: var(--ink-dim); font-size: 11px; margin: 6px 0; }
  .dbfields-error { color: var(--warn); font-size: 11px; margin-top: 6px; }
  .msg-text-line { font-size: 11px; margin-top: 4px; color: var(--ink); }
  .msg-text-warn { color: var(--warn); }
  .msg-text-muted { color: var(--ink-dim); }
  button { background: #14261c; color: var(--chrome-accent); border: 1px solid #23482f; padding: 6px 10px; font-family: var(--mono); font-size: 12px; cursor: pointer; border-radius: 3px; }
  button:hover { background: #1b3324; }
  button.secondary { color: var(--ink); border-color: var(--panel-border); }
  .compile-btn { background: #142018; color: var(--chrome-accent); border: 1px solid var(--chrome-accent); }
  .export-group { display: flex; gap: 6px; margin-top: 8px; }
  .export-group .export-btn { flex: 1 1 auto; }
  .export-group .export-more { flex: 0 0 96px; min-width: 0; }
  .save-btn { background: #142018; color: var(--chrome-accent); border: 1px solid var(--chrome-accent); font-weight: 600; }
  .save-btn-dirty { background: #2a2410; color: var(--warn); border-color: var(--warn); animation: isda-save-pulse 1.8s ease-in-out infinite; }
  @keyframes isda-save-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.7; } }
  .compile-btn:hover { background: #1b2c22; }
  .keyword-chip { display: inline-flex; align-items: center; gap: 6px; background: #0d1310; border: 1px solid var(--panel-border); padding: 3px 6px; border-radius: 3px; font-size: 11px; margin: 2px 4px 2px 0; }
  .keyword-chip button { padding: 0 4px; font-size: 11px; border: none; background: transparent; color: var(--warn); }
  .attr-checks { display: flex; flex-wrap: wrap; gap: 4px 10px; margin: 4px 0 12px; }
  .attr-check { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: var(--ink-dim); }
  .hint-small { font-size: 10px; color: var(--ink-dim); margin: 2px 0 10px; }
  .kw-row { margin-bottom: 4px; }
  .kw-row-main { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
  .kw-cond-toggle { font-size: 10px; color: var(--ink-dim); cursor: pointer; user-select: none; }
  .kw-cond-toggle:hover { color: var(--chrome-accent); }
  .kw-cond-body { margin: 4px 0 8px 0; padding-left: 8px; border-left: 2px solid var(--panel-border); }
  .empty-state { color: var(--ink-dim); font-size: 13px; }
  .help-entry-row {
    background: #0d1310; border: 1px solid var(--panel-border); border-radius: 3px;
    padding: 6px 8px; margin-bottom: 6px; font-size: 12px; cursor: pointer;
  }
  .help-entry-row:hover { border-color: var(--chrome-accent); }
  .field-order-row {
    display: flex; align-items: center; gap: 6px; background: #0d1310;
    border: 1px solid var(--panel-border); border-radius: 3px;
    padding: 4px 6px; margin-bottom: 4px; font-size: 12px;
  }
  .field-order-label { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .field-order-row button {
    width: 22px; height: 22px; padding: 0; font-size: 12px; line-height: 1;
    border: 1px solid var(--panel-border); background: var(--panel); color: var(--ink);
    border-radius: 3px; cursor: pointer;
  }
  .field-order-row button:disabled { opacity: 0.35; cursor: default; }
  .field-order-row button:not(:disabled):hover { border-color: var(--chrome-accent); }
  /* Task L42 - the small "L{n}" source-line badge on each comment row
     (commentsListHtml), and the optional "insert at line #" row shown
     next to the Add-comment button on scopes that allow choosing where a
     new comment lands (file-level only for now). */
  .comment-line-badge {
    flex: 0 0 auto; font-size: 10px; color: var(--ink-dim); background: var(--panel);
    border: 1px solid var(--panel-border); border-radius: 3px; padding: 2px 5px;
    font-family: var(--mono);
  }
  /* Task L47 - the add-row (last child of commentsListHtml's list, no
     data-source-line) is now a plain .field-order-row like every comment
     row above it, so it inherits that row's exact height/padding/border
     for free. This line-number input just needs to occupy roughly the
     same column width the read-only "L{n}" badge above it does - it's
     the one piece commentsListHtml's editable rows still need their own
     rule for, since .field-order-row itself has no opinion on an
     input's own width.
     Follow-up (reported directly, screenshots of both scopes: "Line
     number box is too wide compared to existing line box, comment text
     box too small or too narrow") - this was originally a flat 46px/11px,
     visibly wider than the read-only .comment-line-badge column it's
     meant to line up under (that badge is auto-width off its own
     shorter "L{n}" text at 10px, padding 2px 5px), and every pixel this
     box claimed beyond the badge's own footprint came directly out of
     the sibling .comment-add-text-input's flex:1 share, since both boxes
     live in the same fixed-width row. Narrowed to a width/padding/font-size
     that sits in the badge's own column instead of overshooting it, so
     the text input regains the space it lost.
     Task L51 - L50's own narrowing never actually rendered: the generic
     "select, input[type=text], input[type=number]" rule (near the top of
     this stylesheet) has higher CSS specificity than a bare class
     selector (a type selector + an attribute selector outweighs one
     class, regardless of source order), so it won 100% width - AND every
     other property that rule sets (background, color, border, padding,
     font-family, font-size) - out from under .comment-add-line-input for
     every property they both touch. Combined with this input's own
     "flex: 0 0 auto" (flex-basis: auto, so the browser falls back to the
     width property to size it), the losing "width: 30px" meant the box
     actually rendered at the row's FULL width, squeezing the text input
     and the "+" button - exactly the mis-sized/cramped layout reported
     directly with screenshots. Scoped the selector to
     ".field-order-row .comment-add-line-input" (two classes) so it
     unconditionally outweighs the generic rule's type+attribute
     selector, independent of source order. */
  .field-order-row .comment-add-line-input {
    flex: 0 0 auto; width: 30px; text-align: center;
    background: #0d1310; color: var(--ink); border: 1px solid var(--panel-border);
    border-radius: 3px; padding: 2px 3px; font-family: var(--mono); font-size: 10px;
  }
  /* Task L55 - reported directly: the up/down spinner arrows a bare
     <input type="number"> gets by default aren't wanted here - this box
     is meant to read as a small line-number badge to type into, the same
     as its sibling .comment-line-badge (a plain <span>, which never had
     arrows to begin with), not as a stepper control nobody asked to
     increment/decrement by mistake. -moz-appearance: textfield removes
     Firefox's built-in spinner outright; Chrome/Edge/Safari (WebKit/
     Blink) don't respect that property and need their own pseudo-elements
     hidden instead, hence the second rule. Typing digits, and the field's
     own min="1" attribute, both still work identically - only the
     mouse-driven increment/decrement UI is gone. */
  .field-order-row .comment-add-line-input { -moz-appearance: textfield; }
  .field-order-row .comment-add-line-input::-webkit-outer-spin-button,
  .field-order-row .comment-add-line-input::-webkit-inner-spin-button {
    -webkit-appearance: none; margin: 0;
  }
  /* Task L19 - "Find field" search results dropdown, right under the search
     box in the aside. Deliberately its own floating panel (not inline in
     normal document flow) so it overlays whatever's below it (the Record
     select etc.) rather than shoving the rest of the aside down while
     someone's mid-search - same reasoning a browser's own address-bar
     autocomplete dropdown floats instead of reflowing the page. */
  .field-search-results {
    position: absolute; left: 0; right: 0; z-index: 50;
    max-height: 240px; overflow-y: auto; background: var(--panel);
    border: 1px solid var(--panel-border); border-radius: 4px;
    box-shadow: 0 4px 12px rgba(0,0,0,0.4);
  }
  .field-search-row {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 6px 8px; font-size: 12px; cursor: pointer; border-bottom: 1px solid var(--panel-border);
  }
  .field-search-row:last-child { border-bottom: none; }
  .field-search-row:hover, .field-search-row.active { background: rgba(var(--chrome-accent-rgb), 0.12); }
  .field-search-row .fsr-name { color: var(--ink); font-family: var(--mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .field-search-row .fsr-meta { color: var(--ink-dim); font-size: 10px; white-space: nowrap; flex-shrink: 0; }
  .field-search-empty { padding: 8px; font-size: 11px; color: var(--ink-dim); }
  /* Task L37 - "Find keyword" quick-nav in the properties panel: jumps to
     a keyword wherever it lives among the current General/Indicator/Print/
     etc. tabs (or the Advanced/raw keywords accordion) and briefly flashes
     it so it's easy to spot after the jump. */
  .keyword-finder-row { position: relative; margin-bottom: 10px; }
  .mod-tracking-row { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
  .mod-tracking-row .compare-toggle { margin-top: 0; white-space: nowrap; }
  .mod-tracking-row input[type="text"] { flex: 1; min-width: 0; }
  .mod-tracking-row input[type="text"]:disabled { opacity: 0.5; }
  .mod-tracking-seq-row { margin: -4px 0 10px; }
  .mod-tracking-seq-row.hidden { display: none; }
  .kw-jump-highlight { animation: kwJumpFlash 1.6s ease-out; }
  @keyframes kwJumpFlash {
    0% { background: rgba(var(--chrome-accent-rgb), 0.55); }
    100% { background: transparent; }
  }
  /* Task L13 - comment text input reuses .rename-input's own look (flex:1,
     same dark input styling) inside a .field-order-row so a comment row
     lines up visually with the Structure tab's other rows above it. */
  /*
   * The width note beside a comment input: empty within 80 columns, amber past column 80, red past
   * the source file's own limit.
   */
  .comment-width-note { flex: none; font-size: 10px; min-width: 0; white-space: nowrap; }
  .comment-width-warn { color: #e0a93a; }
  .comment-width-error { color: #e06c6c; }
  .comment-text-input, .comment-add-text-input { flex: 1; min-width: 0; background: #0d1310; color: var(--ink); border: 1px solid var(--panel-border); padding: 4px 6px; font-family: var(--mono); font-size: 12px; }
  .section-label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--ink-dim); margin: 16px 0 8px; }
  .compare-toggle { display: flex; align-items: center; gap: 8px; font-size: 12px; cursor: pointer; margin-top: 4px; color: var(--ink-dim); }
  .compare-toggle input { accent-color: var(--warn); }
  #compareRecordList { margin-top: 8px; }
  .hidden { display: none; }
  /* E11g1: System/36 DSPF36 (SFGR) source. The panels that write it come with E11g2 - E11g4; until then the page is a
     viewer, so the controls that edit DDS are hidden (the page never writes SFGR through the DDS writer). */
  .sfgr-note { display: none; font-size: 11px; line-height: 1.4; color: var(--ink-dim); border: 1px solid var(--panel-border); border-radius: 4px; padding: 6px 8px; margin: 0 0 10px 0; }
  .sfgr-note.flash { border-color: var(--warn); color: var(--warn); }
  body[data-source-kind="sfgr"] .sfgr-note { display: block; }
  .sfgr-resize-handle { position: absolute; top: 0; right: -4px; width: 8px; height: 100%; cursor: ew-resize; background: var(--accent); opacity: 0.55; z-index: 3; }
  .sfgr-resize-handle:hover { opacity: 1; }
  .sfgr-mask-order { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin: 2px 0 4px; }
  .sfgr-mask-chip { min-width: 26px; padding: 2px 6px; border: 1px solid var(--accent); background: rgba(var(--accent-rgb), 0.14); color: var(--ink); border-radius: 3px; cursor: grab; font-family: var(--mono); font-size: 12px; text-align: center; }
  .sfgr-mask-chip.invalid { border-color: var(--warn); color: var(--warn); background: transparent; }
  .sfgr-mask-chip.dragging { opacity: 0.4; }
  .sfgr-mask-chip.over { outline: 2px solid var(--accent); }
  .sfgr-raw { margin-top: 10px; border-top: 1px solid var(--border, rgba(128,128,128,0.3)); padding-top: 6px; }
  .sfgr-raw > summary { cursor: pointer; font-weight: 600; }
  .sfgr-raw-wrap { overflow-x: auto; margin-top: 6px; }
  .sfgr-ruler, .sfgr-raw-text { font-family: var(--vscode-editor-font-family, monospace); font-size: 12px; line-height: 1.35; white-space: pre; margin: 0; padding: 2px 4px; border: 1px solid transparent; box-sizing: content-box; }
  .sfgr-ruler { color: var(--dim, #888); }
  .sfgr-raw-text { width: 80ch; min-width: 80ch; resize: vertical; border-color: var(--border, rgba(128,128,128,0.4)); background: transparent; color: inherit; overflow-wrap: normal; overflow-x: hidden; }
  .sfgr-raw-zones { font-size: 11px; color: var(--dim, #888); margin-top: 4px; line-height: 1.5; }
  .sfgr-only { display: none; }
  body[data-source-kind="sfgr"] .sfgr-only { display: block; }
  body[data-source-kind="sfgr"] #newRecordToggleBtn, body[data-source-kind="sfgr"] #addFromDbBtn,
  body[data-source-kind="sfgr"] #fabAddRecordBtn, body[data-source-kind="sfgr"] #fabWindowBtn,
  body[data-source-kind="sfgr"] #fabMenuBtn, body[data-source-kind="sfgr"] #fabAddFromDbBtn,
  body[data-source-kind="sfgr"] .keyword-finder-row, body[data-source-kind="sfgr"] .mod-tracking-row,
  body[data-source-kind="sfgr"] .mod-tracking-seq-row { display: none !important; }
  .sfgr-key-grid { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 4px; }
  .sfgr-key-btn { min-width: 36px; padding: 3px 5px; border: 1px solid var(--panel-border); background: transparent; color: var(--ink); border-radius: 3px; cursor: pointer; font-size: 11px; line-height: 1.15; text-align: center; font-family: var(--mono); }
  .sfgr-key-btn small { display: block; font-size: 9px; color: var(--ink-dim); font-family: inherit; }
  .sfgr-key-btn.on { border-color: var(--accent); background: rgba(var(--accent-rgb), 0.22); }
  .sfgr-key-btn.invalid { border-color: var(--warn); color: var(--warn); }
  .sfgr-ind-row { display: flex; gap: 6px; }
  .sfgr-ind-row select { flex: 1 1 auto; }
  .sfgr-ind-row input { width: 3.2em; flex: 0 0 auto; }
  .sfgr-format-panel .field-row select, .sfgr-format-panel .field-row input[type="text"], .sfgr-field-panel .field-row select, .sfgr-field-panel .field-row input[type="text"], .sfgr-field-panel .field-row textarea { width: 100%; box-sizing: border-box; }
  .sfgr-field-panel .field-row textarea { min-height: 4.5em; font-family: var(--mono, monospace); resize: vertical; }
  .sfgr-format-panel h3, .sfgr-field-panel h3 { font-size: 12px; margin: 14px 0 6px 0; }
  .sfgr-note { font-size: 11px; color: var(--warn); margin: 2px 0 8px; }
  .sfgr-actions { display: flex; flex-wrap: wrap; gap: 4px; margin: 0 0 8px; }
  .sfgr-actions button { font-size: 11px; padding: 2px 8px; }
  .sfgr-help-row { padding: 4px 6px; margin: 2px 0; border: 1px solid var(--panel-border); border-radius: 4px; cursor: pointer; }
  .sfgr-help-row:hover, .sfgr-help-row:focus { border-color: var(--chrome-accent); outline: none; }
  .sfgr-dds-block { padding: 4px 6px; margin: 4px 0; border: 1px dashed var(--panel-border); border-radius: 4px; opacity: 0.85; }
  .sfgr-dds-block pre { margin: 4px 0 0; font-size: 11px; white-space: pre-wrap; }
  .sfgr-corner-row { margin: 4px 0; } .sfgr-corner-cell { display: inline-block; margin-right: 10px; }
  .sfgr-corner-cell input { width: 3.4em; }
  .sfgr-col { color: var(--ink-dim); text-transform: none; letter-spacing: 0; }
  .sfgr-props h3 { font-size: 12px; margin: 10px 0 4px 0; }
  .sfgr-props table { width: 100%; border-collapse: collapse; font-size: 11px; }
  .sfgr-props td { padding: 2px 4px; border-bottom: 1px solid var(--panel-border); vertical-align: top; }
  .sfgr-props td:first-child { color: var(--ink-dim); white-space: nowrap; width: 44%; }
  .sfgr-props code { font-family: var(--mono); }
  .compare-record-row { display: flex; align-items: center; gap: 8px; padding: 3px 0; font-size: 12px; cursor: pointer; }
  .hint-readonly { color: var(--warn); }
  .cond-group { border: 1px solid var(--panel-border); border-radius: 3px; padding: 6px 8px; margin-bottom: 6px; }
  .cond-group-label { font-size: 10px; color: var(--ink-dim); margin-bottom: 4px; }
  .cond-add-row { display: flex; align-items: center; gap: 4px; margin-top: 4px; }
  .cond-add-row label { font-size: 11px; display: flex; align-items: center; gap: 2px; }
  .cond-add-row input.cond-ind-num { width: 36px; background: #0d1310; color: var(--ink); border: 1px solid var(--panel-border); padding: 3px 4px; font-family: var(--mono); font-size: 11px; }
  .cond-group > button.cond-group-remove { display: block; margin-top: 6px; font-size: 11px; }
  .fkey-legend { display: flex; flex-wrap: wrap; gap: 6px; padding: 6px 12px; border-bottom: 1px solid var(--panel-border); }
  .fkey-chip { font-size: 11px; padding: 2px 8px; border: 1px solid var(--panel-border); border-radius: 3px; color: var(--ink-dim); }
  .fkey-chip.fkey-active { color: var(--chrome-accent); border-color: var(--chrome-accent); background: #0d1310; }
  .props-breadcrumb { font-size: 11px; color: var(--ink-dim); margin-bottom: 12px; display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
  .props-breadcrumb .crumb { cursor: pointer; }
  .props-breadcrumb .crumb:hover { color: var(--chrome-accent); }
  .props-breadcrumb .crumb.current { color: var(--ink); cursor: default; font-weight: 600; }
  .props-breadcrumb .crumb-sep { color: var(--panel-border); }
  .props-tabs { display: flex; gap: 2px; border-bottom: 1px solid var(--panel-border); margin-bottom: 12px; flex-wrap: wrap; }
  .props-tab { background: transparent; border: none; border-bottom: 2px solid transparent; color: var(--ink-dim); font-family: var(--mono); font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; padding: 6px 8px; cursor: pointer; border-radius: 0; }
  .props-tab:hover { color: var(--ink); background: transparent; }
  .props-tab.active { color: var(--chrome-accent); border-bottom-color: var(--chrome-accent); }
  .props-tab-panel { display: none; }
  .props-tab-panel.active { display: block; }
  /* A second, visually-lighter tab strip (subtabsHtml/wireSubTabs) for nesting inside
     one props-tab-panel - e.g. R1's 8 category panels living inside the record
     Properties panel's own Keywords tab. Distinct classes/attributes (not
     .props-tab/-panel) so wireTabs()'s querySelectorAll on the outer propsBody
     root can't also pick up (and mis-wire) these inner buttons/panels. */
  .props-subtabs { display: flex; gap: 2px; flex-wrap: wrap; margin-bottom: 10px; }
  .props-subtab { background: var(--panel-alt); border: 1px solid var(--panel-border); color: var(--ink-dim); font-family: var(--mono); font-size: 9px; text-transform: uppercase; letter-spacing: 0.04em; padding: 4px 7px; cursor: pointer; border-radius: 3px; }
  .props-subtab:hover { color: var(--ink); }
  .props-subtab.active { color: var(--chrome-accent); border-color: var(--chrome-accent); }
  .props-subtab-panel { display: none; }
  .props-subtab-panel.active { display: block; }
  .props-accordion { border: 1px solid var(--panel-border); border-radius: 3px; margin-bottom: 10px; }
  .props-accordion > summary { cursor: pointer; padding: 6px 8px; font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--ink-dim); list-style: none; }
  .props-accordion > summary::-webkit-details-marker { display: none; }
  .props-accordion > summary:hover { color: var(--chrome-accent); }
  .props-accordion[open] > summary { border-bottom: 1px solid var(--panel-border); color: var(--chrome-accent); }
  .props-accordion-body { padding: 8px; }
  .place-btn-row { display: flex; gap: 6px; margin-top: 8px; }
  .align-btn-row { display: flex; gap: 6px; margin-top: 6px; }
  .align-btn { flex: 1; font-size: 11px; padding: 6px 4px; white-space: nowrap; }
  .align-btn:disabled { opacity: 0.4; cursor: not-allowed; }
  .place-btn-row button { flex: 1; }
  .place-btn-row button.active { color: var(--chrome-accent); border-color: var(--chrome-accent); background: #0d1310; }
  .dspf-screen.placing { cursor: crosshair; }
  .panel-toggle-btn {
    position: sticky; top: 0; display: block; width: 100%; background: var(--panel); color: var(--ink-dim);
    border: none; border-bottom: 1px solid var(--panel-border); cursor: pointer; padding: 6px 0;
    font-family: var(--mono); font-size: 12px; z-index: 2; margin-bottom: 10px;
  }
  .panel-toggle-btn:hover { color: var(--chrome-accent); }
  aside.panel-collapsed, .props-panel.panel-collapsed { padding: 0; overflow: hidden; }
  .panel-collapsed .panel-body { display: none; }
  /* Task L19 - positions the "Find field" results dropdown (position:
     absolute) relative to the panel body rather than the whole page, so it
     floats just under the search box regardless of scroll position. */
  .panel-body { position: relative; }
  .panel-collapsed .panel-toggle-btn { margin-bottom: 0; writing-mode: vertical-rl; height: 100%; padding: 10px 0; }
  /* Task P5a - foundation for migrating the aside panel's content into the
     right-side props-panel (New UI only): two new regions, siblings of
     rightPanelToggle/rightPanelBody inside #propsPanel, for content that
     P5b-h will migrate in later. Both are empty right now (nothing has
     migrated yet) - the ":not(:empty)" guard keeps them from rendering as
     a blank gap while that's still true, without needing a separate
     "hide if nothing's in it" toggle in JS.
     #propsPinnedToolbar sits OUTSIDE .panel-body (a sibling, like
     rightPanelToggle itself), specifically so ".panel-collapsed
     .panel-body { display: none }" above never touches it - this is the
     "survives a full panel collapse" region (Save/Compile/Record
     select/status - P5b/c/d/e/f) per P5's own risk (2). Collapsed-width
     tuning (today's 28px rail in applyPanelCollapse() may be too narrow
     once this actually holds real content) is deliberately deferred to
     whichever of P5b-h first lands content that doesn't fit - guessing a
     pixel value against an empty box now would just be a number to
     revisit blind later.
     #propsAccordionZone sits INSIDE .panel-body, between the existing
     mod-tracking-row and #propsBreadcrumb - it only needs to survive
     #propsBody's own wholesale empty-state replace (P5's risk (1)), not
     a full panel collapse, so living alongside #propsBreadcrumb rather
     than beside the toolbar is the correct home for it (View/UI Settings
     toggles - P5g/h). */
  .props-pinned-toolbar { display: none; }
  body[data-ui-style="modern"] .props-pinned-toolbar:not(:empty) {
    display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
    padding: 8px 4px; margin-bottom: 8px; border-bottom: 1px solid var(--panel-border);
  }
  /* Bug fix - .codefori-badge's own margin-bottom: 10px (below) exists for
     its ORIGINAL use stacked vertically in the aside, directly under the
     "File" section label. Reused as-is inside this toolbar's flex row,
     that unbalanced bottom margin shifts align-items: center's centering
     of the badge's margin box relative to #toolbarSaveBtn (no such
     margin) right next to it, so the two visibly don't line up even
     though both are "centered" on the same row. Zeroed out here, scoped
     to just the toolbar's own copy so the aside's original stacking is
     untouched. */
  #propsPinnedToolbar .codefori-badge { margin-bottom: 0; }
  /* Task P5f - the aside's own h1 ("IBM i · DDS")/h2 ("Screen Design")
     branding fold into this ONE line rather than a separate top bar, per
     this task's own row - "IBM i · DDS" itself is dropped as purely
     decorative product branding that isn't worth a toolbar's limited
     width; "Screen Design" (still meaningfully distinguishes this from
     the separate Menu designer webview) survives, now paired with a live
     record count neither h1 nor h2 ever showed. flex-basis: 100% forces
     this to its own row within the toolbar's flex-wrap container ahead
     of Save/Compile/etc., rather than wrapping inline with them - the
     "slim title line" this row's own text calls for, with no separate
     wrapper element needed. The aside's own h1/h2 are untouched - this
     is an addition to the toolbar, not a removal from the aside, same
     coexist-until-P5i rule every P5b-h migration so far has followed. */
  .toolbar-title { flex-basis: 100%; font-size: 13px; font-weight: 600; color: var(--ink); }
  .props-accordion-zone { display: none; }
  body[data-ui-style="modern"] .props-accordion-zone:not(:empty) { display: block; margin-bottom: 10px; }
  /* Task P5e - Find-field search (+ its results dropdown) gets its own
     third sibling region, #propsFindFieldRow, directly under
     #propsPinnedToolbar and - like the toolbar itself - OUTSIDE
     .panel-body, since P5a's own doc comment above already earmarked
     this control for the "survives a full panel collapse" camp
     alongside Save/Compile/Record select (P5b/c/d/f), not the
     accordion zone's "survives the empty-state swap only" camp
     (P5g/h). Block-level rather than the toolbar's own flex row, since
     the results dropdown needs to sit BELOW the input, not beside it -
     "given its own row rather than crammed into the toolbar strip
     itself since it also needs room for a results dropdown underneath"
     per this task's own description. */
  /* Bug fix - this row's own .field-search-results dropdown is
     position:absolute with left:0/right:0 (see the "Find field" dropdown
     rule above), which needs THIS element as its positioned containing
     block so it's sized/placed against the toolbar row rather than
     falling back to the viewport (the next positioned ancestor up the
     tree, since #propsFindFieldRow deliberately sits OUTSIDE .panel-body -
     see this region's own P5e doc comment below) - without this, the
     results list rendered edge-to-edge across the whole window instead of
     under the search box. */
  .props-find-field-row { display: none; position: relative; }
  body[data-ui-style="modern"] .props-find-field-row:not(:empty) { display: block; margin-bottom: 8px; }
  #newRecordForm { border: 1px solid var(--panel-border); border-radius: 3px; padding: 8px; margin-top: 8px; }

  /* ---------------------------------------------------------------------
   * "Modern" UI style layer - opt-in via body[data-ui-style="modern"],
   * toggled by #uiStyleToggle below and persisted in extension globalState
   * (see extension.ts). Purely additive: everything above this point is
   * the "classic" style and stays completely unchanged when the modern
   * layer is off.
   *
   * Scope is mostly limited to chrome - panels, buttons, tabs, chips,
   * inputs - so the STRSDA-accurate preview's layout/positions/keyword
   * rendering behave identically no matter which style is active. The one
   * deliberate exception is the screen's own DEFAULT text color (see the
   * .dspf-field override just below): classic UI keeps the fixed
   * green-screen default, modern UI follows the chosen chrome theme
   * instead - everything else about the preview (an explicit COLOR
   * keyword, window borders, field positions, etc.) is unaffected by
   * either style.
   * --------------------------------------------------------------------- */
  body[data-ui-style="modern"] .dspf-field { color: var(--dspf-fg, var(--chrome-accent)); }
  /* Same reasoning as classic's .dspf-reverse (see above) - modern's reverse-image
     background needs to fall back to the chrome theme's accent, not classic's fixed
     green, when the field has no explicit COLOR keyword of its own. */
  body[data-ui-style="modern"] .dspf-reverse { background: var(--dspf-fg, var(--chrome-accent)); }
  body[data-ui-style="modern"] .dspf-cursor-pos::before { background: var(--dspf-fg, var(--chrome-accent)); }
  .ui-style-toggle {
    width: 100%; background: var(--panel); color: var(--ink-dim); border: 1px solid var(--panel-border);
    border-radius: 3px; padding: 5px 9px; font-family: var(--mono); font-size: 11px; cursor: pointer;
  }
  .ui-style-toggle:hover { color: var(--chrome-accent); border-color: var(--chrome-accent); }
  /* Task L56: the Theme row used to be display:none outside modern style
     (--accent itself never changed in classic, so there was nothing for
     the control to do there). Now that the same picker also drives
     CLASSIC UI's own screen-default color (see the :root comment above),
     it's shown unconditionally in both styles - no more
     body[data-ui-style="modern"] gate on either copy of this row. */
  /* Task P5h - #toolbarUiThemeRow is the pinned-toolbar (P5a accordion
     zone) copy of #uiThemeRow above. Kept as its own id-based rule
     (matching #uiThemeRow's own convention) rather than converting both
     to a shared class, since that would touch the aside original's
     markup for no functional gain - see #toolbarUiSettingsAccordion's
     own doc comment for why this whole accordion is a genuine second
     element, not a move. */
  .ui-theme-select { width: 100%; }

  body[data-ui-style="modern"] button,
  body[data-ui-style="modern"] .rename-btn,
  body[data-ui-style="modern"] .props-tab,
  body[data-ui-style="modern"] .field-order-row button {
    transition: transform 160ms var(--ease-out), background-color 160ms var(--ease-out),
      border-color 160ms var(--ease-out), color 160ms var(--ease-out);
  }
  body[data-ui-style="modern"] button:active:not(:disabled) { transform: scale(0.97); }

  body[data-ui-style="modern"] select,
  body[data-ui-style="modern"] input[type=text],
  body[data-ui-style="modern"] input[type=number],
  body[data-ui-style="modern"] .rename-input {
    transition: border-color 150ms var(--ease-out);
  }

  body[data-ui-style="modern"] button:focus-visible,
  body[data-ui-style="modern"] select:focus-visible,
  body[data-ui-style="modern"] input:focus-visible,
  body[data-ui-style="modern"] .props-tab:focus-visible,
  body[data-ui-style="modern"] .props-subtab:focus-visible,
  body[data-ui-style="modern"] .props-breadcrumb .crumb:focus-visible {
    outline: 2px solid var(--chrome-accent); outline-offset: 1px;
  }

  body[data-ui-style="modern"] .props-tab-panel.active,
  body[data-ui-style="modern"] .props-subtab-panel.active {
    animation: isda-fade-in 150ms var(--ease-out);
  }
  @keyframes isda-fade-in { from { opacity: 0; } to { opacity: 1; } }

  body[data-ui-style="modern"] .props-accordion > summary {
    transition: color 150ms var(--ease-out), border-color 150ms var(--ease-out);
  }
  body[data-ui-style="modern"] .keyword-chip,
  body[data-ui-style="modern"] .field-order-row,
  body[data-ui-style="modern"] .help-entry-row,
  body[data-ui-style="modern"] .cond-group {
    transition: border-color 150ms var(--ease-out);
  }
  body[data-ui-style="modern"] .panel-toggle-btn { transition: color 150ms var(--ease-out); }

  /* Static (non-interaction) differences - these are the ones actually
     visible without hovering/clicking/tabbing, since everything above this
     point only changes appearance ON a state change. Kept intentionally
     modest so the retro/monospace identity still reads as the same app,
     not a redesign. */
  body[data-ui-style="modern"] .props-tab.active {
    background: rgba(var(--chrome-accent-rgb), 0.12);
    border-radius: 3px 3px 0 0;
  }
  body[data-ui-style="modern"] .keyword-chip {
    border-radius: 10px;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
  }
  body[data-ui-style="modern"] .section-label {
    border-left: 2px solid var(--chrome-accent);
    padding-left: 6px;
  }
  body[data-ui-style="modern"] button:not(.ui-style-toggle):not(.panel-toggle-btn) {
    box-shadow: 0 1px 0 rgba(0, 0, 0, 0.3);
  }
  body[data-ui-style="modern"] .props-panel,
  body[data-ui-style="modern"] aside {
    box-shadow: 0 0 12px rgba(0, 0, 0, 0.25);
  }

  /* Task P1 (LIMITATIONS-PLAN.md's P series): floating "add to screen"
     toolbox, modern style only. Deliberately additive for now - the
     aside's own +Field/+Constant/+Add record/+Fields-from-db buttons
     stay exactly as they are; this is a second way to reach the same
     actions, not a replacement (P5 retires the aside originals, once
     every planned toolbox tool exists and the person confirms it's
     time - not this task). position: fixed on its own wrapper is used
     instead of touching the shared main rule's position, so nothing
     about classic's layout is touched by this at all - classic never
     even sees #toolboxFab (display: none unless modern). */
  #toolboxFab { display: none; }
  body[data-ui-style="modern"] #toolboxFab {
    display: flex; position: fixed; right: 24px; bottom: 24px; z-index: 40;
    flex-direction: column; align-items: flex-end; gap: 8px;
  }

  /* Task P5i (LIMITATIONS-PLAN.md's P series) - "P5 retires the aside
     originals, once every planned toolbox tool exists and the person
     confirms it's time" (see P1's own comment just above) - this is that
     task. Under modern UI, <aside> itself is hidden entirely rather than
     removed from the DOM: every toolboxFab item still reaches its real
     handler by calling .click() on the ORIGINAL aside button it proxies to
     (wireProxy, see the P1 IIFE below) - #placeFieldBtn/#placeConstantBtn/
     #newRecordToggleBtn/#addFromDbBtn were never migrated into the
     pinned-toolbar/accordion-zone the way P5b-h's own controls were (P5's
     own inventory never listed them - they're covered by P1-P4's toolbox
     instead), so deleting the DOM nodes outright would silently break
     every one of those proxies the moment someone tried them under modern.
     display: none does not stop element.click() from firing a real click
     event on a hidden element (unlike a real mouse click, which needs
     visible/hit-testable geometry) - only the VISIBLE controls a person
     can actually see/click are the toolbar/accordion-zone duplicates
     (P5b-h) and the toolboxFab items (P1-P4); the aside itself becomes
     pure inert wiring plumbing under modern, present but never rendered,
     exactly like #toolboxFab already is under classic (the same
     "shared markup, invisible via CSS, still functionally wired" pattern,
     just the reverse direction). Classic UI's own <aside> is completely
     unaffected - this selector only ever matches under modern. */
  body[data-ui-style="modern"] aside { display: none; }
  #toolboxFabToggle {
    width: 48px; height: 48px; border-radius: 50%; border: 1px solid var(--chrome-accent);
    background: var(--panel); color: var(--chrome-accent); font-family: var(--mono);
    font-size: 22px; line-height: 1; cursor: pointer; box-shadow: 0 2px 10px rgba(0, 0, 0, 0.35);
    transition: transform 160ms var(--ease-out), background-color 160ms var(--ease-out);
  }
  #toolboxFabToggle:hover { background: rgba(var(--chrome-accent-rgb), 0.14); }
  #toolboxFab.open #toolboxFabToggle { transform: rotate(45deg); }
  #toolboxFabMenu {
    display: none; flex-direction: column; gap: 4px; background: var(--panel);
    border: 1px solid var(--panel-border); border-radius: 6px; padding: 8px;
    box-shadow: 0 4px 18px rgba(0, 0, 0, 0.4); min-width: 210px;
  }
  #toolboxFab.open #toolboxFabMenu { display: flex; animation: isda-fade-in 120ms var(--ease-out); }
  .toolbox-fab-item {
    display: flex; align-items: center; width: 100%; text-align: left;
    background: transparent; border: 1px solid transparent; border-radius: 4px;
    padding: 7px 9px; font-family: var(--mono); font-size: 12px; color: var(--ink);
    cursor: pointer;
  }
  .toolbox-fab-item:hover { border-color: var(--chrome-accent); color: var(--chrome-accent); }
  .toolbox-fab-item.hidden { display: none; }
  .toolbox-fab-item.active { border-color: var(--chrome-accent); color: var(--chrome-accent); background: rgba(var(--chrome-accent-rgb), 0.1); }

  /* Task L56: Accent color themes - BOTH UI styles, matching ACS 5250's
     own "Edit Colors" session customization (see the :root comment
     above). Each now overrides --accent/--accent-rgb (the screen's own
     default field/constant color) AND --chrome-accent/--chrome-accent-rgb
     (panel chrome) together, no longer scoped to
     body[data-ui-style="modern"] - so a theme pick repaints the CLASSIC
     screen preview's own unstyled fields exactly the same way it always
     repainted modern's chrome. "green" isn't listed since it's just the
     :root default with no override needed. "white" is new alongside the
     existing amber/cyan/violet - real 5250/CRT terminals historically
     shipped in green, amber, and white monochrome phosphor variants, so
     it's the one addition with a direct real-hardware precedent rather
     than being purely a modern-chrome color choice. The #uiThemeRow /
     .ui-theme-select rules that show/style the control itself live
     earlier in this stylesheet, next to .ui-style-toggle - both now live
     in the aside's "UI Settings" section rather than floating over the
     page (see below), so there's nothing display-related left to do
     here. An explicit COLOR keyword on a field/constant still always
     wins over whichever of these is active (see dspfEngine.js's
     renderFieldDiv) - unchanged by this task. */
  body[data-ui-theme="amber"] { --accent: #ffb347; --accent-rgb: 255, 179, 71; --chrome-accent: #ffb347; --chrome-accent-rgb: 255, 179, 71; }
  body[data-ui-theme="cyan"] { --accent: #33d9ff; --accent-rgb: 51, 217, 255; --chrome-accent: #33d9ff; --chrome-accent-rgb: 51, 217, 255; }
  body[data-ui-theme="violet"] { --accent: #b366ff; --accent-rgb: 179, 102, 255; --chrome-accent: #b366ff; --chrome-accent-rgb: 179, 102, 255; }
  body[data-ui-theme="white"] { --accent: #f2f6f4; --accent-rgb: 242, 246, 244; --chrome-accent: #f2f6f4; --chrome-accent-rgb: 242, 246, 244; }
</style>
</head>
<body data-ui-style="${UI_STYLE_TOKEN}" data-ui-theme="${UI_THEME_TOKEN}" data-source-kind="${SOURCE_KIND_TOKEN}">
<aside>
  <button class="panel-toggle-btn" id="leftPanelToggle" title="Hide this panel">&#9664; Hide panel</button>
  <div class="panel-body" id="leftPanelBody">
  <h1 id="designerTitle">IBM i · DDS</h1>
  <h2>Screen Design</h2>
  <div class="codefori-badge unknown" id="codeForIBadge" title="Whether the Code for IBM i extension is installed and connected. Compile, Resolve Referenced Field, and Add fields from database file all need a live connection.">IBM i: checking…</div>
  <div class="sfgr-note" id="sfgrNote">System/36 <b>DSPF36</b> (SFGR) source. The screen preview, indicator simulator and exports work. Formats, fields, constants and help areas can be added, edited, copied, moved and deleted; fields and constants can be dragged, nudged with the arrow keys, and a field resized from its right edge.</div>
  <button id="saveDocBtn" class="save-btn" style="width:100%;margin-bottom:10px;" title="Save this file to disk (Ctrl+S/Cmd+S works too - this button exists because a webview panel doesn't show VS Code's own dirty-tab dot)">&#128190; Save</button>
  <div class="field-row">
    <label>Find field</label>
    <input type="text" id="fieldSearchInput" placeholder="Type a field or constant name…" autocomplete="off" />
  </div>
  <div id="fieldSearchResults" class="field-search-results hidden"></div>
  <div class="field-row"><label>Record</label><select id="recordSelect"></select></div>
  <button class="secondary" id="newRecordToggleBtn" style="width:100%;margin-top:6px;">+ Add record</button>
  <div class="hidden" id="newRecordForm">
    <div class="field-row">
      <label>Record type</label>
      <select id="newRecordType"></select>
    </div>
    <div class="field-row hidden" id="newRecordSflctlRow">
      <label id="newRecordSflctlLabel">Subfile control (SFLCTL) record name</label>
      <input type="text" class="rename-input" id="newRecordSflctlName" placeholder="SFLCTL record name" maxlength="10" />
    </div>
    <div class="field-row hidden" id="newRecordWindowRow">
      <label id="newRecordWindowLabel">Inherit geometry from</label>
      <select id="newRecordWindowSelect"></select>
    </div>
    <div class="hidden" id="newRecordSflmsgRow">
      <div class="two-col">
        <div class="field-row"><label>Line for first message</label><input type="number" id="newRecordSflmsgLine" min="1" max="27" value="24" /></div>
        <div class="field-row"><label class="compare-toggle"><input type="checkbox" id="newRecordSflmsg276" /> 276-byte queue field</label></div>
      </div>
      <div class="two-col">
        <div class="field-row"><label>Message key field name</label><input type="text" id="newRecordSflmsgKeyName" maxlength="10" value="MSGKEY" /></div>
        <div class="field-row"><label>Program queue field name</label><input type="text" id="newRecordSflmsgQueueName" maxlength="10" value="PGMQ" /></div>
      </div>
    </div>
    <div class="rename-row" style="margin-top:6px;">
      <input type="text" class="rename-input" id="newRecordName" placeholder="New record name" maxlength="10" />
      <button class="rename-btn" id="newRecordBtn">Create</button>
    </div>
    <div class="rename-error" id="newRecordError"></div>
  </div>
  <div class="field-row hidden" id="sizeSelectRow"><label>Screen size</label><select id="sizeSelect"></select></div>
  <div class="place-btn-row">
    <button class="secondary" id="placeFieldBtn">+ Field</button>
    <button class="secondary" id="placeConstantBtn">+ Constant</button>
  </div>
  <button class="secondary sfgr-only" id="sfgrNewFormatBtn" style="width:100%;margin-top:6px;" title="Add a new, empty format (S specification) after the selected one">+ Format</button>
  <button class="secondary" id="addFromDbBtn" style="width:100%;margin-top:6px;" title="Task L14: real SDA's F10 (Database) key - browse a PF/LF's field list and place several at once as REFFLD-based fields">+ Fields from database file</button>
  <div class="hint-readonly hidden" id="placementHint">Click anywhere on the screen preview to place it there (Esc to cancel).</div>
  <label class="compare-toggle"><input type="checkbox" id="compareModeToggle" /> Show other record(s) dimmed behind</label>
  <label class="compare-toggle hidden" id="compareOverlayRow"><input type="checkbox" id="compareOverlayToggle" /> Full overlay instead (read-only)</label>
  <label class="compare-toggle hidden" id="previewRowsRow"><input type="checkbox" id="previewRowsToggle" /> Preview SFLPAG rows</label>
  <label class="compare-toggle"><input type="checkbox" id="rulerToggle" /> Show ruler (row/column numbers)</label>
  <label class="compare-toggle"><input type="checkbox" id="crosshairToggle" /> Show crosshair (position readout)</label>
  <div id="compareRecordList" class="hidden"></div>
  <div class="section-label">Conditioning indicators (preview)</div>
  <div id="indicatorList"></div>
  <button id="compileDspfBtn" class="compile-btn" style="width:100%;margin-top:8px;">Compile Display File (CRTDSPF)</button>
  ${ScreenExportUiNode.controlsHtml('aside')}
  <details class="props-accordion" id="uiSettingsAccordion" style="margin-top:10px;">
    <summary>&#9881; UI Settings</summary>
    <div class="props-accordion-body">
      <div class="field-row">
        <label>Style</label>
        <button class="ui-style-toggle" id="uiStyleToggle" title="Switch UI style"></button>
      </div>
      <div class="field-row" id="uiThemeRow">
        <label>Accent color</label>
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
  <div id="fkeyLegend"></div>
  <div class="screen-frame"><div class="ruler-wrap" id="rulerWrap">
    <div class="ruler-corner hidden" id="rulerCorner"></div>
    <div class="ruler-cols hidden" id="rulerCols"></div>
    <div class="ruler-rows hidden" id="rulerRows"></div>
    <div id="screenOutput"></div>
    <div class="crosshair-v hidden" id="crosshairV"></div>
    <div class="crosshair-h hidden" id="crosshairH"></div>
  </div></div>
  <div class="crosshair-readout hidden" id="crosshairReadout"></div>
  <div class="status" id="mainHint">Click a field to select it. Drag to move. Changes are written straight back into the open document.</div>
  <div class="canvas-message hidden" id="canvasMessage"></div>
  <div class="compile-panel hidden" id="compilePanel"></div>
  <div class="warn hidden" id="sizeBoundsWarning"></div>
  <div class="warn hidden" id="overlapWarning"></div>
  <div id="toolboxFab">
    <div id="toolboxFabMenu" role="menu" aria-label="Add to screen">
      <button type="button" class="toolbox-fab-item" id="fabPlaceFieldBtn">+ Field</button>
      <button type="button" class="toolbox-fab-item" id="fabPlaceConstantBtn">+ Constant</button>
      <button type="button" class="toolbox-fab-item" id="fabAddRecordBtn">+ Add record</button>
      <button type="button" class="toolbox-fab-item" id="fabWindowBtn" title="Task P3: click here, then click the screen preview to drop a ready-made window record (WINDOW sized from the click, plus a WDWTITLE placeholder title)">Window</button>
      <button type="button" class="toolbox-fab-item" id="fabMenuBtn" title="Task P4: drops a ready-made PULLDOWN record - no canvas click needed, since PULLDOWN takes no line/col/size of its own">Menu</button>
      <button type="button" class="toolbox-fab-item hidden" id="fabAddFromDbBtn" title="Task L14: real SDA's F10 (Database) key - browse a PF/LF's field list and place several at once as REFFLD-based fields">+ Fields from database file</button>
    </div>
    <button type="button" id="toolboxFabToggle" title="Add to screen" aria-haspopup="true" aria-expanded="false">+</button>
  </div>
</main>
<div class="props-panel" id="propsPanel">
  <button class="panel-toggle-btn" id="rightPanelToggle" title="Hide this panel">Hide panel &#9654;</button>
  <div class="props-pinned-toolbar" id="propsPinnedToolbar">
    <div class="toolbar-title" id="toolbarTitle">Screen Design</div>
    <div class="codefori-badge unknown" id="toolbarCodeForIBadge" title="Whether the Code for IBM i extension is installed and connected. Compile, Resolve Referenced Field, and Add fields from database file all need a live connection.">IBM i: checking…</div>
    <button type="button" class="save-btn" id="toolbarSaveBtn" title="Save this file to disk (Ctrl+S/Cmd+S works too - this button exists because a webview panel doesn't show VS Code's own dirty-tab dot)">&#128190; Save</button>
    <button type="button" class="compile-btn" id="toolbarCompileBtn">Compile Display File (CRTDSPF)</button>
    ${ScreenExportUiNode.controlsHtml('toolbar')}
    <div class="field-row toolbar-field-row"><label>Record</label><select id="toolbarRecordSelect"></select></div>
    <div class="field-row toolbar-field-row hidden" id="toolbarSizeSelectRow"><label>Screen size</label><select id="toolbarSizeSelect"></select></div>
  </div>
  <div class="props-find-field-row" id="propsFindFieldRow">
    <div class="field-row"><label>Find field</label><input type="text" id="toolbarFieldSearchInput" placeholder="Type a field or constant name…" autocomplete="off" /></div>
    <div id="toolbarFieldSearchResults" class="field-search-results hidden"></div>
  </div>
  <div class="panel-body" id="rightPanelBody">
  <h2 style="font-size:13px;">Properties</h2>
  <div class="field-row keyword-finder-row">
    <label>Find keyword</label>
    <input type="text" id="keywordFinderInput" placeholder="e.g. COLOR, DSPATR, REF…" autocomplete="off" title="Jump to a keyword wherever it lives in this panel (any tab, or the Advanced/raw keywords list)" />
    <div id="keywordFinderResults" class="field-search-results hidden"></div>
  </div>
  <div class="mod-tracking-row">
    <label class="compare-toggle"><input type="checkbox" id="modTrackingToggle" /> Track modifications</label>
    <input type="text" id="modTrackingTagInput" placeholder="Tag (10 chars)" maxlength="10" autocomplete="off" title="Written to columns 81-90 of every new/changed source line while tracking is on - past what the DDS compiler reads (or to columns 1-5, max 5 characters, when the columns 1-5 toggle below is on). Session-only; doesn't change the isda.modificationTag setting." />
  </div>
  <div class="mod-tracking-seq-row hidden" id="modTrackingSeqRow">
    <label class="compare-toggle"><input type="checkbox" id="modTrackingSeqToggle" /> Tag in columns 1-5</label>
  </div>
  <div class="props-accordion-zone" id="propsAccordionZone">
    <details class="props-accordion" id="viewAccordion">
      <summary>&#128065; View</summary>
      <div class="props-accordion-body">
        <label class="compare-toggle"><input type="checkbox" id="toolbarCompareModeToggle" /> Show other record(s) dimmed behind</label>
        <label class="compare-toggle hidden" id="toolbarCompareOverlayRow"><input type="checkbox" id="toolbarCompareOverlayToggle" /> Full overlay instead (read-only)</label>
        <label class="compare-toggle hidden" id="toolbarPreviewRowsRow"><input type="checkbox" id="toolbarPreviewRowsToggle" /> Preview SFLPAG rows</label>
        <label class="compare-toggle"><input type="checkbox" id="toolbarRulerToggle" /> Show ruler (row/column numbers)</label>
        <label class="compare-toggle"><input type="checkbox" id="toolbarCrosshairToggle" /> Show crosshair (position readout)</label>
        <div id="toolbarCompareRecordList" class="hidden"></div>
        <div class="section-label">Conditioning indicators (preview)</div>
        <div id="toolbarIndicatorList"></div>
      </div>
    </details>
    <details class="props-accordion" id="toolbarUiSettingsAccordion">
      <summary>&#9881; UI Settings</summary>
      <div class="props-accordion-body">
        <div class="field-row">
          <label>Style</label>
          <button class="ui-style-toggle" id="toolbarUiStyleToggle" title="Switch UI style"></button>
        </div>
        <div class="field-row" id="toolbarUiThemeRow">
          <label>Accent color</label>
          <select class="ui-theme-select" id="toolbarUiThemeSelect" title="Accent color (Task L56 - screen default color in classic UI, panel chrome in New UI)">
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
  <div id="propsBreadcrumb"></div>
  <div id="propsBody"><div class="empty-state">Select a field to edit it.</div></div>
  </div>
</div>

<script nonce="${NONCE_TOKEN}">${parserBundleJs}</script>
<script nonce="${NONCE_TOKEN}">${sfgrParserJs}</script>
<script nonce="${NONCE_TOKEN}">${sfgrModelJs}</script>
<script nonce="${NONCE_TOKEN}">${sfgrWriterJs}</script>
<script nonce="${NONCE_TOKEN}">${keywordSpecJs}</script>
<script nonce="${NONCE_TOKEN}">${engineJs}</script>
<script nonce="${NONCE_TOKEN}">${indicatorSimJs}</script>
<script nonce="${NONCE_TOKEN}">${screenExportJs}</script>
<script nonce="${NONCE_TOKEN}">${screenPngJs}</script>
<script nonce="${NONCE_TOKEN}">${screenTextJs}</script>
<script nonce="${NONCE_TOKEN}">${screenExportUiJs}</script>
<script nonce="${NONCE_TOKEN}">${writerJs}</script>
<script nonce="${NONCE_TOKEN}">${clientHelpersJs}</script>
<script nonce="${NONCE_TOKEN}">
  const vscode = acquireVsCodeApi();

  // UI style toggle (modern/classic - see the CSS block above for what "modern"
  // actually changes). Initial value comes from the extension-host-persisted
  // token baked into the body tag; vscode.getState() is only consulted as a
  // same-session override in case the user just toggled it and the webview
  // got rebuilt before the extension host's globalState round-trip landed.
  //
  // Task P5h (LIMITATIONS-PLAN.md's P series) - #toolbarUiStyleToggle is the
  // persistent-accordion-zone (P5a) copy of #uiStyleToggle above. This row's
  // own plan-doc text says the UI Settings accordion "relocates as-is" (a
  // move), but every other P5b-h migration so far (P5b/c/d/f) is actually a
  // genuine SECOND element mirroring the aside original 1:1, kept in sync,
  // coexisting until P5i finally deletes the aside outright - literally
  // moving this control out of <aside> now would be the one migration in the
  // group that can't be undone, and would leave classic UI (which keeps
  // <aside> forever) with no working style toggle at all once it happened.
  // So this follows the SAME established coexist-and-sync pattern instead,
  // same reasoning P5f's own doc comment gives for its own "folded into"
  // wording not meaning a literal move either. Both buttons are driven off
  // ONE shared 'uiStyle' variable and updated together on every change -
  // clicking either one updates both immediately, not just the one clicked.
  (function () {
    const toggleBtns = [document.getElementById('uiStyleToggle'), document.getElementById('toolbarUiStyleToggle')].filter(Boolean);
    function labelFor(style) {
      return style === 'modern' ? 'Classic UI' : 'New UI \u2728';
    }
    function titleFor(style) {
      return style === 'modern'
        ? 'Switch back to the classic (no-animation) look'
        : 'Try the new animated look';
    }
    function applyToBoth(style) {
      toggleBtns.forEach((btn) => {
        btn.textContent = labelFor(style);
        btn.title = titleFor(style);
      });
    }
    let uiStyle = (vscode.getState() && vscode.getState().uiStyle) || document.body.dataset.uiStyle || 'modern';
    document.body.dataset.uiStyle = uiStyle;
    applyToBoth(uiStyle);
    toggleBtns.forEach((toggleBtn) => {
      toggleBtn.addEventListener('click', () => {
        uiStyle = uiStyle === 'modern' ? 'classic' : 'modern';
        document.body.dataset.uiStyle = uiStyle;
        applyToBoth(uiStyle);
        // Task P5i - switching style live changes which grid-column formula
        // applies (aside disappears/reappears under modern/classic), so the
        // grid has to recompute right away, not just wait for the next
        // panel-collapse click. applyPanelCollapse is declared further down
        // this same script as a function (hoisted), so it's already
        // available by the time anyone can click this button.
        if (typeof applyPanelCollapse === 'function') applyPanelCollapse();
        vscode.setState(Object.assign({}, vscode.getState(), { uiStyle }));
        vscode.postMessage({ type: 'setUiStyle', value: uiStyle });
      });
    });
  })();

  // Accent color (Task L56: BOTH UI styles now, not modern-only - see the
  // :root/body[data-ui-theme=...] CSS comments) - same persistence pattern
  // as the style toggle above, in a separate globalState key so the two
  // are independent.
  // Task P5h - #toolbarUiThemeSelect is the pinned-accordion-zone copy of
  // #uiThemeSelect, same coexist-and-sync reasoning as the style toggle just
  // above: both selects are driven off ONE shared 'uiTheme' variable, kept
  // in sync with each other on every change.
  (function () {
    const selects = [document.getElementById('uiThemeSelect'), document.getElementById('toolbarUiThemeSelect')].filter(Boolean);
    let uiTheme = (vscode.getState() && vscode.getState().uiTheme) || document.body.dataset.uiTheme || 'green';
    document.body.dataset.uiTheme = uiTheme;
    selects.forEach((select) => { select.value = uiTheme; });
    selects.forEach((select) => {
      select.addEventListener('change', () => {
        uiTheme = select.value;
        document.body.dataset.uiTheme = uiTheme;
        selects.forEach((s) => { s.value = uiTheme; });
        vscode.setState(Object.assign({}, vscode.getState(), { uiTheme }));
        vscode.postMessage({ type: 'setUiTheme', value: uiTheme });
      });
    });
  })();

  let sourceText = ${INITIAL_SOURCE_JSON_TOKEN};
  // E11g1: what the source is. 'sfgr' = System/36 DSPF36 (SFGR) source: read through SfgrModel, which gives the same
  // record and field model the DDS parser gives, so the canvas, simulator and exports are shared. Every parse of the
  // source goes through parseSource. The DDS edit paths (dspfWriter.js changes DDS columns) never run on SFGR text:
  // see sfgrReadOnlyBlocks.
  const sourceKind = document.body.dataset.sourceKind === 'sfgr' ? 'sfgr' : 'dds';
  // E13e: the file definition members of a WSU program, as the host found them next to the file
  let wsuDefinitions = [];
  function parseSource(text) {
    return sourceKind === 'sfgr' ? SfgrModel.buildModel(text, { definitions: wsuDefinitions }) : DspfParser.parseDspf(text);
  }
  let model = parseSource(sourceText);
  // Resolved definitions of referenced database fields (Resolve Referenced
  // Field), keyed by DspfEngine.referenceKey(). Held here in memory only -
  // never written into the DDS source - and re-attached to the model in
  // render() (the model is re-parsed on every edit).
  let resolvedReferences = {};
  let selectedKey = null;
  // Task L10: multi-field select, block move/copy/delete/style - real SDA's Design
  // Image screen convention (block-select via '- -'/'= =' line commands) generalized
  // to shift/ctrl-click and rubber-band drag-select on the canvas. selectedKey stays
  // the PRIMARY (most-recently-clicked) selection, exactly as every pre-L10 caller
  // already expects (single-field props panel, drag source, etc.) - selectedKeys is
  // the FULL selection set (always includes selectedKey's own sourceLine when
  // selectedKey is set) and is what the multi-field paths (nudge/delete/cut/copy/
  // duplicate/Style, group-drag, rubber-band) actually operate over. When
  // selectedKeys.length <= 1 every multi-field path collapses to the exact same
  // single-field behavior that existed before this task - see clearSelection/
  // setSingleSelection/toggleMultiSelection below, which every selection site in
  // this file now goes through instead of assigning selectedKey directly.
  let selectedKeys = [];
  let selectedHelpSourceLine = null;
  let showFileProps = false; // file-level (fileKeywords) view of the Properties panel, independent of any record/field/help selection
  let suppressNextExternalUpdate = false;
  let activePulldown = null; // { pulldownRecord, line, col, choiceKey } - simulates a clicked menu-bar choice
  let pulldownCloserAttached = false;
  let compareMode = false;
  // Full overlay: the OLDER (pre-dimmed-backdrop) compare behavior, kept
  // available as an opt-in alongside the dimmed backdrop rather than
  // replaced by it - every checked record (plus whichever is currently
  // selected) rendered together via resolveMultiScreen at full brightness,
  // same as renderCompareBackdrop already does for the dimmed layer, just
  // without the opacity/grayscale and without a separate "primary" record -
  // nothing is individually editable while this is on (see renderFullOverlay).
  let compareFullOverlay = false;
  const compareSelectedRecords = new Set();
  let previewMultipleRows = false;
  // Task P6 - design-time "user pressed the SFLDROP/SFLFOLD key" toggle; resets on record change.
  let sflFoldFlipped = false;
  // Tasks E3b / E3c / E3f - the indicator simulator's view state and the per-file stored state. Scenarios (named
  // indicator sets) and fieldValues (design-time values for fields the program sets at run time, a namespaced store -
  // see IndicatorSim.VALUE_NAMESPACES) are kept by the extension host in workspaceState, one entry per file, and
  // arrive in a 'simulatorState' message; every change posts 'saveSimulatorState'. Neither is ever written to the
  // DDS source. E10f: the CHCCTL / SFLCHCCTL control values live in fieldValues.choiceControl, keyed by
  // DspfEngine.choiceStateKey, and are what the engine reads as dspfFile.choicePreviewStates.
  let indicatorScope = 'screen';   // 'screen' (what the previewed record uses) | 'file' (everything the file uses)
  let indicatorShowAll = false;    // list 01 - 99 instead of only the ones in use
  let scenarios = [];
  let fieldValues = {};
  let selectedScenarioName = '';
  let simulatorMessage = '';
  // Task E4c - message text for ERRMSGID / SFLMSGID / MSGID, asked of the extension host (src/messageFile.js) and kept
  // here for the session: { DspfEngine.messageTextKey: { ok, text } | { ok: false, code, error } }. messageTextsAsked
  // holds the keys already requested, so each is asked once; a 'not-connected' answer is asked again when IBM i
  // connects. Never written to the DDS source.
  let messageTexts = {};
  const messageTextsAsked = new Set();
  let codeForIConnected = false;
  // Task E4f - isda.messageFiles: the message files the Browse... picker offers ({ library, name, ref }), and the
  // setting entries that are not valid names. Sent by the host on load and on every change.
  let defaultMessageFiles = [];
  let ignoredMessageFiles = [];
  // Task P11 - design-time "show the last page" toggle for an UNCONDITIONED SFLEND (no indicator drives Bottom).
  let sflEndLastPage = false;
  // Ruler overlay (Task L11): session-only, matching real SDA's own F14
  // toggle - never persisted, always starts off when the designer reopens.
  let rulerEnabled = false;
  // Crosshair (Task L11 follow-up): same session-only convention as the
  // ruler above - never persisted, always starts off.
  let crosshairEnabled = false;
  // Modification tracking (Task L38): session-only override of the
  // isda.trackSourceModifications/isda.modificationTag settings, same
  // "starts from the setting, never writes back to it" convention the
  // UI style toggle documents elsewhere - only the checked/tag STATE is
  // session-only here, not persistence of the setting itself (which the
  // extension host owns). Starts off/blank until the 'modTrackingConfig'
  // message (sent on 'ready') supplies the real starting values.
  let modTrackingEnabled = false;
  let modTrackingTag = '';
  // 'end' = columns 81-90 (up to 10 characters); 'sequence' = columns 1-5 (up to 5).
  let modTrackingPosition = 'end';
  // True once the person has touched either control directly - after that,
  // a later 'modTrackingConfig' push (e.g. a live settings.json edit) no
  // longer overwrites their in-session choice.
  let modTrackingSessionTouched = false;
  // The longest line the source can hold, pushed by the extension host ('sourceLineWidth'): a
  // number for an IBM i source member (its SRCDTA width, 80 if that could not be read), Infinity
  // for a local file (no limit), undefined until the host has answered (the writer then keeps the
  // 80-column default). Comment text is capped to it in the writer and the Comments panel.
  let sourceLineMax;
  function commentHardMax() { return typeof sourceLineMax === 'number' && isFinite(sourceLineMax) ? sourceLineMax : null; }
  let selectedSizeIndex = 0; // which DSPSIZ-declared size is being viewed/edited (0 = first/default)
  let windowStartMessage = ''; // E8d: the reason a typed preview start was refused (shown under the boxes)
  let lastScreen = null; // most recently resolved screen ({lines, columns, ...}) - kept around so the props
                          // panel's "Center on screen" action knows the current record's width without
                          // re-resolving it itself (render() already does that work every call).
  const active = new Set();
  const expandedKeywordConditioning = new Set(); // "ownerKey:idx" strings whose per-keyword Conditioning panel is expanded - survives renderProps() rebuilding the panel, same convention as the menu designer's expandedOptionConditioning

  const recordSelect = document.getElementById('recordSelect');
  // Task P5d - genuine duplicate in the pinned toolbar; recordSelect above
  // stays the one authoritative element (see rebuildRecordSelect's own doc
  // comment for why this isn't a relocation).
  const toolbarRecordSelect = document.getElementById('toolbarRecordSelect');
  // Task P5f - the toolbar's slim title line; unlike toolbarFileStatus
  // (a static filename baked in at HTML-generation time - see
  // FILENAME_TOKEN's own doc comment - never touched again after that),
  // the record count genuinely changes live as records are added/removed
  // (the P3/P4 toolbox tools, "+ Add record", delete, etc.), so this one
  // needs its own render()-time update - see updateToolbarTitle below.
  const toolbarTitle = document.getElementById('toolbarTitle');
  const indicatorList = document.getElementById('indicatorList');
  // Task P5g - genuine duplicate in the pinned toolbar's new "View"
  // accordion (P5a's persistent accordion zone); rebuildSimulatorPanel
  // below now builds into both containers from the same active Set, same
  // "one function, two visible copies" reasoning P5c/d already established
  // - not a relocation, since classic UI never shows the accordion zone at
  // all and the aside original must keep working there.
  const toolbarIndicatorList = document.getElementById('toolbarIndicatorList');
  const screenOutput = document.getElementById('screenOutput');
  const propsBody = document.getElementById('propsBody');
  const propsBreadcrumb = document.getElementById('propsBreadcrumb');
  let activeFieldTab = 'basic';
  let activeRecordTab = 'basic';
  let activeFileTab = 'general';
  let activeRecordKwTab = 'general';
  const compareModeToggle = document.getElementById('compareModeToggle');
  const compareOverlayRow = document.getElementById('compareOverlayRow');
  const compareOverlayToggle = document.getElementById('compareOverlayToggle');
  const compareRecordList = document.getElementById('compareRecordList');
  // Task P5g - genuine duplicates of the five toggles/list above, living in
  // the pinned toolbar's new "View" accordion instead. Checkboxes forward
  // to their real counterpart (set .checked, re-dispatch 'change') rather
  // than re-implementing each listener's own logic - same reasoning P5d's
  // toolbarSizeSelect already established; syncViewToggles() (called from
  // render(), and directly from ruler/crosshair's own listeners, neither of
  // which calls render() itself) mirrors real -> duplicate afterward.
  // compareRecordList's duplicate is built by renderCompareRecordList
  // itself, alongside the original, from the same compareSelectedRecords
  // Set - not synced separately.
  const toolbarCompareModeToggle = document.getElementById('toolbarCompareModeToggle');
  const toolbarCompareOverlayRow = document.getElementById('toolbarCompareOverlayRow');
  const toolbarCompareOverlayToggle = document.getElementById('toolbarCompareOverlayToggle');
  const toolbarCompareRecordList = document.getElementById('toolbarCompareRecordList');
  const mainHint = document.getElementById('mainHint');
  // Bug fix - see accordionHtml's own doc comment just below for the full
  // story. Declared once, never reset for the life of this webview.
  const accordionOpenState = new Map();
  document.addEventListener('toggle', (e) => {
    const details = e.target;
    if (!details || typeof details.matches !== 'function' || !details.matches('details.props-accordion[data-accordion-key]')) return;
    accordionOpenState.set(details.getAttribute('data-accordion-key'), details.open);
  }, true);
  const canvasMessage = document.getElementById('canvasMessage');
  // Bug fix - Save/Compile results (see extension.ts's compileDspf/
  // handleSaveDocument) render here instead of ONLY as a VS Code toast
  // notification. The ok flag picks the green/red styling; the element is
  // cleared again at the start of the next render() below, so a stale
  // message doesn't linger once the person's navigated elsewhere.
  function showCanvasMessage(ok, text) {
    if (!canvasMessage) return;
    canvasMessage.textContent = text;
    canvasMessage.classList.remove('hidden', 'ok', 'fail');
    canvasMessage.classList.add(ok ? 'ok' : 'fail');
  }
  function clearCanvasMessage() {
    if (!canvasMessage) return;
    canvasMessage.classList.add('hidden');
    canvasMessage.textContent = '';
  }

  // Task E2e - the compile messages (host-pushed 'compileMessages': the diagnostics hub's CRTDSPF / CRTS36DSPF messages for this
  // document, already moved with the edits made since the compile). compileIndex puts them on records and fields (re-made by
  // every render(), because the model is re-parsed on every edit); compilePanelDismissed hides the panel only, the badges stay.
  const compilePanel = document.getElementById('compilePanel');
  let compileMessages = [];
  let compilePanelDismissed = false;
  let compileIndex = WebviewClientHelpers.indexCompileMessages(model, []);
  const COMPILE_SEVERITY_MARK = { error: 'E', warning: 'W', information: 'i' };
  function compileMessageRowHtml(m) {
    const sev = m.severity === 'error' || m.severity === 'warning' ? m.severity : 'information';
    const where = m.fileLevel ? 'file' : 'line ' + m.line;
    const clickable = !!m.target;
    return '<button type="button" class="compile-msg' + (clickable ? ' clickable' : '') + '"' + (clickable ? ' data-compile-line="' + m.line + '" title="Select it in the designer"' : ' disabled') + '>' +
      '<span class="compile-sev ' + sev + '">' + COMPILE_SEVERITY_MARK[sev] + '</span>' +
      '<span class="compile-msg-where">' + where + '</span>' +
      (m.code ? '<span class="compile-msg-code">' + DspfEngine.escapeHtml(m.code) + '</span>' : '') +
      '<span class="compile-msg-text">' + DspfEngine.escapeHtml(m.message || '') + '</span></button>';
  }
  function compileBadgeHtml(counts) {
    if (!counts || !counts.total) return '';
    const sev = counts.error ? 'error' : counts.warning ? 'warning' : 'information';
    return '<span class="compile-badge ' + sev + '" title="' + counts.error + ' error(s), ' + counts.warning + ' warning(s), ' + counts.information + ' information message(s) from the last compile">' + counts.total + '</span>';
  }
  function bindCompileRows(container) {
    container.querySelectorAll('.compile-msg.clickable').forEach((row) => {
      row.addEventListener('click', () => selectCompileTarget(parseInt(row.getAttribute('data-compile-line'), 10)));
    });
  }
  function compileCountsOf(list) {
    const counts = { error: 0, warning: 0, information: 0, total: 0 };
    (list || []).forEach((m) => { counts[m.severity === 'error' ? 'error' : m.severity === 'warning' ? 'warning' : 'information']++; counts.total++; });
    return counts;
  }
  // Messages on file-level keyword lines, and the ones that belong to the file as a whole (no line).
  function compileFileMessages() {
    return compileIndex.entries.filter((m) => m.fileLevel || (m.target && m.target.kind === 'file'));
  }
  function compileFileCounts() { return compileCountsOf(compileFileMessages()); }
  // The messages about what the props panel is showing: the selected field or help entry, else the record, else the file.
  function compileMessagesBlockHtml(rec, atRecord) {
    let list = null;
    if (showFileProps) list = compileFileMessages();
    else if (selectedKeys.length > 1) list = null;
    else if (selectedKey) list = compileIndex.byField[selectedKey.sourceLine];
    else if (selectedHelpSourceLine != null) list = compileIndex.byHelp[selectedHelpSourceLine];
    else if (atRecord && rec) list = compileIndex.byRecordOwn[rec.name];
    if (!list || !list.length) return '';
    return '<div class="props-compile-msgs">' + list.map(compileMessageRowHtml).join('') + '</div>';
  }
  function renderCompilePanel() {
    if (!compilePanel) return;
    const c = compileIndex.counts;
    if (!compileMessages.length || compilePanelDismissed) { compilePanel.classList.add('hidden'); compilePanel.innerHTML = ''; return; }
    const parts = [];
    if (c.error) parts.push(c.error + (c.error === 1 ? ' error' : ' errors'));
    if (c.warning) parts.push(c.warning + (c.warning === 1 ? ' warning' : ' warnings'));
    if (c.information) parts.push(c.information + ' info');
    compilePanel.innerHTML = '<div class="compile-panel-head"><span class="compile-panel-title">Compile: ' + parts.join(', ') + '</span>' +
      '<button type="button" class="compile-panel-close" id="compilePanelClose" title="Dismiss (the Problems panel keeps them)">\u2715</button></div>' +
      '<div class="compile-panel-list">' + compileIndex.entries.map(compileMessageRowHtml).join('') + '</div>';
    compilePanel.classList.remove('hidden');
    document.getElementById('compilePanelClose').addEventListener('click', () => { compilePanelDismissed = true; renderCompilePanel(); });
    bindCompileRows(compilePanel);
  }
  // A click on a message selects what it is about: the file properties, a record (switching to it) or one field / help entry.
  function selectCompileTarget(line) {
    const target = WebviewClientHelpers.locateLine(model, line);
    if (!target) return;
    pendingPlacement = null;
    pendingCopySource = null;
    pendingDbFieldsSource = null;
    clearSelection();
    selectedHelpSourceLine = null;
    showFileProps = target.kind === 'file';
    if (target.kind !== 'file') {
      recordSelect.value = target.record;
      if (toolbarRecordSelect) toolbarRecordSelect.value = target.record;
      activePulldown = null;
      if (target.kind === 'field') setSingleSelection(target.sourceLine);
      else if (target.kind === 'help') selectedHelpSourceLine = target.sourceLine;
    }
    render();
    const screenEl = screenOutput.querySelector('.dspf-screen');
    if (target.kind === 'field' && screenEl) {
      const el = screenEl.querySelector('.dspf-field[data-source-line="' + target.sourceLine + '"]');
      if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
  // The dashed outline on the canvas fields that have messages (the rows themselves are rebuilt by every render()).
  function markCompileFields() {
    const screenEl = screenOutput.querySelector('.dspf-screen');
    if (!screenEl) return;
    screenEl.querySelectorAll('.dspf-field[data-source-line]').forEach((el) => {
      const list = compileIndex.byField[parseInt(el.getAttribute('data-source-line'), 10)];
      el.classList.remove('compile-msg-error', 'compile-msg-warning');
      if (list && list.length) el.classList.add(list.some((m) => m.severity === 'error') ? 'compile-msg-error' : 'compile-msg-warning');
    });
  }
  const previewRowsRow = document.getElementById('previewRowsRow');
  const previewRowsToggle = document.getElementById('previewRowsToggle');
  const toolbarPreviewRowsRow = document.getElementById('toolbarPreviewRowsRow');
  const toolbarPreviewRowsToggle = document.getElementById('toolbarPreviewRowsToggle');
  const rulerToggle = document.getElementById('rulerToggle');
  const toolbarRulerToggle = document.getElementById('toolbarRulerToggle');
  const rulerWrap = document.getElementById('rulerWrap');
  const rulerCorner = document.getElementById('rulerCorner');
  const rulerCols = document.getElementById('rulerCols');
  const rulerRows = document.getElementById('rulerRows');
  const crosshairToggle = document.getElementById('crosshairToggle');
  const toolbarCrosshairToggle = document.getElementById('toolbarCrosshairToggle');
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
  const crosshairV = document.getElementById('crosshairV');
  const crosshairH = document.getElementById('crosshairH');
  const crosshairReadout = document.getElementById('crosshairReadout');
  const sizeSelectRow = document.getElementById('sizeSelectRow');
  const sizeSelect = document.getElementById('sizeSelect');
  // Task P5d - genuine duplicates in the pinned toolbar; sizeSelectRow/
  // sizeSelect above stay authoritative (see rebuildSizeSelect's own doc
  // comment).
  const toolbarSizeSelectRow = document.getElementById('toolbarSizeSelectRow');
  const toolbarSizeSelect = document.getElementById('toolbarSizeSelect');
  const sizeBoundsWarning = document.getElementById('sizeBoundsWarning');
  const overlapWarning = document.getElementById('overlapWarning');
  const fkeyLegendEl = document.getElementById('fkeyLegend');
  const newRecordToggleBtn = document.getElementById('newRecordToggleBtn');
  const newRecordForm = document.getElementById('newRecordForm');

  // Task L68: #newRecordForm only ever existed inline in the aside, which
  // P5i now hides entirely (display:none) under modern UI - so the fab's
  // "+ Add record" proxy (see wireProxy's own history below) toggled a form
  // nobody could actually see or fill in under the New UI, even though the
  // toggle/create logic itself worked fine. Rather than duplicating this
  // form's ~10 fields into a second synced copy (the P5b-h pattern used for
  // simpler controls), this is the SAME single DOM node, physically
  // reparented into the toolbox popover (#toolboxFabMenu) while open under
  // modern, and moved back home into the aside the moment it's closed -
  // see restoreNewRecordFormHome() below and the fabAddRecordBtn wiring in
  // the P1 toolbox IIFE. Captured once, up front, before anything ever
  // moves it.
  const newRecordFormHomeParent = newRecordForm.parentNode;
  const newRecordFormHomeNextSibling = newRecordForm.nextSibling;
  function restoreNewRecordFormHome() {
    if (newRecordForm.parentNode !== newRecordFormHomeParent) {
      newRecordFormHomeParent.insertBefore(newRecordForm, newRecordFormHomeNextSibling);
    }
  }
  const newRecordName = document.getElementById('newRecordName');
  const newRecordBtn = document.getElementById('newRecordBtn');
  const newRecordError = document.getElementById('newRecordError');
  const newRecordType = document.getElementById('newRecordType');
  const newRecordSflctlRow = document.getElementById('newRecordSflctlRow');
  const newRecordSflctlLabel = document.getElementById('newRecordSflctlLabel');
  const newRecordSflctlName = document.getElementById('newRecordSflctlName');
  const newRecordWindowRow = document.getElementById('newRecordWindowRow');
  const newRecordWindowSelect = document.getElementById('newRecordWindowSelect');
  const newRecordSflmsgRow = document.getElementById('newRecordSflmsgRow');
  const newRecordSflmsgLine = document.getElementById('newRecordSflmsgLine');
  const newRecordSflmsg276 = document.getElementById('newRecordSflmsg276');
  const newRecordSflmsgKeyName = document.getElementById('newRecordSflmsgKeyName');
  const newRecordSflmsgQueueName = document.getElementById('newRecordSflmsgQueueName');

  // Populate the Type picker with the real SDA record-type set (see
  // WebviewClientHelpers.RECORD_TYPES) rather than hardcoding <option>
  // markup in the HTML template above.
  newRecordType.innerHTML = WebviewClientHelpers.RECORD_TYPES.map(
    (t) => '<option value="' + t.value + '">' + t.label + '</option>'
  ).join('');

  // The Type picker + dependent-record controls (SFLCTL name / geometry)
  // only make sense once someone has actually asked to add a record - see
  // newRecordToggleBtn below. Collapsed by default so they don't crowd the
  // panel for the common case of just switching which existing record is
  // being edited.
  let addRecordMode = false;
  function setAddRecordMode(on) {
    addRecordMode = on;
    newRecordForm.classList.toggle('hidden', !on);
    newRecordToggleBtn.classList.toggle('active', on);
    newRecordToggleBtn.textContent = on ? '\u2212 Cancel' : '+ Add record';
    if (!on) {
      newRecordError.textContent = '';
      newRecordName.value = '';
      newRecordSflctlName.value = '';
      newRecordSflmsgLine.value = '24';
      newRecordSflmsg276.checked = false;
      newRecordSflmsgKeyName.value = 'MSGKEY';
      newRecordSflmsgQueueName.value = 'PGMQ';
      newRecordType.value = 'RECORD';
      rebuildNewRecordDepOptions();
      // Task L68: closing the wizard (Cancel, or a successful Create - see
      // newRecordBtn's own handler) is the one place this always happens
      // from, regardless of how it was opened, so it's the right single
      // spot to move the form back home if the fab had reparented it.
      restoreNewRecordFormHome();
    }
  }
  newRecordToggleBtn.addEventListener('click', () => setAddRecordMode(!addRecordMode));

  // Left/right side-panel hide controls - collapsing either one frees up
  // horizontal space for the screen preview on wide-but-short layouts (a
  // 27x132 *DS4 display is wider than either panel really needs to be
  // permanently docked at). Session-only (not persisted across reopens);
  // collapsing just shrinks the grid column to the toggle button's own
  // width and hides everything else in that panel via .panel-body.
  const leftPanelToggle = document.getElementById('leftPanelToggle');
  const rightPanelToggle = document.getElementById('rightPanelToggle');
  const asideEl = document.querySelector('aside');
  const propsPanelEl = document.getElementById('propsPanel');
  let leftPanelCollapsed = false;
  let rightPanelCollapsed = false;
  function applyPanelCollapse() {
    asideEl.classList.toggle('panel-collapsed', leftPanelCollapsed);
    propsPanelEl.classList.toggle('panel-collapsed', rightPanelCollapsed);
    // Task P5i (LIMITATIONS-PLAN.md's P series) - under modern UI, <aside>
    // itself is hidden entirely (see the body[data-ui-style="modern"] aside
    // rule above), so the grid collapses to two columns instead of three;
    // classic UI keeps the original three-column formula forever, aside
    // included, completely unaffected by anything in this row. Re-run
    // whenever the UI style itself changes at runtime (see uiStyleToggle's
    // own click handlers below), not just on panel-collapse clicks, since
    // switching styles live changes which formula applies here.
    document.body.style.gridTemplateColumns = document.body.dataset.uiStyle === 'modern'
      ? '1fr ' + (rightPanelCollapsed ? '28px' : '300px')
      : (leftPanelCollapsed ? '28px' : '240px') + ' 1fr ' + (rightPanelCollapsed ? '28px' : '300px');
    leftPanelToggle.textContent = leftPanelCollapsed ? '\u25B6' : '\u25C0 Hide panel';
    leftPanelToggle.title = leftPanelCollapsed ? 'Show record/field panel' : 'Hide this panel';
    rightPanelToggle.textContent = rightPanelCollapsed ? '\u25C0' : 'Hide panel \u25B6';
    rightPanelToggle.title = rightPanelCollapsed ? 'Show properties panel' : 'Hide this panel';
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

  // Task L8 - "Compile Display File (CRTDSPF)" - mirrors the Menu designer's
  // own "Compile Menu (CRTMNU)" button/message pair (buildMenuWebviewTemplate.js's
  // compileBtn/'compileMenu'), just for a plain DSPF member instead of MNUDDS -
  // extension.ts's compileDspf() does the actual work host-side (this webview
  // has no IBM i connection of its own).
  const compileDspfBtn = document.getElementById('compileDspfBtn');
  const addFromDbBtn = document.getElementById('addFromDbBtn');
  // Task P5b (LIMITATIONS-PLAN.md's P series) - the pinned-toolbar
  // (P5a) copy of Compile. Unlike P1's toolboxFab items, this is a genuine
  // second button with its own click handler rather than a proxy that
  // .click()s the aside original: Compile's own handler is a one-line
  // postMessage, not complex placement/wizard logic worth avoiding
  // duplicating, and P5i eventually deletes the aside original outright -
  // a proxy would break at that point and need re-wiring anyway, so this
  // is written to stand on its own from the start. Its connection-gated
  // 'hidden' state and the aside original's are set from the SAME
  // updateCodeForIBadge call below (one computed state, applied to both
  // elements), not mirrored via observer.
  const toolbarCompileBtn = document.getElementById('toolbarCompileBtn');
  if (compileDspfBtn) {
    compileDspfBtn.addEventListener('click', () => {
      vscode.postMessage({ type: 'compileDspf' });
    });
  }
  if (toolbarCompileBtn) {
    toolbarCompileBtn.addEventListener('click', () => {
      vscode.postMessage({ type: 'compileDspf' });
    });
  }

  // Task E5e - Export screen: one controller, two genuine copies of the controls (the side panel's for the classic UI,
  // the pinned toolbar's for the modern one). The page builds the file from lastScreen (what the preview shows now, in the
  // current indicator state); the extension host asks where to save it or puts it on the clipboard. The file name base
  // (the member's own name) is added host-side; the page only knows the record.
  const exportController = ScreenExportUi.createController({
    document: document,
    window: window,
    postMessage: (m) => vscode.postMessage(m),
    getScreen: () => lastScreen,
    getName: () => (lastScreen && lastScreen.recordName) || recordSelect.value || 'screen',
  });
  exportController.attach('aside');
  exportController.attach('toolbar');

  // Task L18 - "IBM i: Connected/Not connected/Not installed" badge. The
  // extension host is the only side that can actually check Code for i's
  // connection state (see extension.ts's getCodeForIStatus), so this
  // webview is purely a display for whatever it's told via the
  // 'codeForIStatus' message - sent on 'ready', after every Code-for-i
  // dependent action, and on a cheap poll, all from the host side.
  const codeForIBadge = document.getElementById('codeForIBadge');
  // Task P5c (LIMITATIONS-PLAN.md's P series) - the pinned-toolbar (P5a)
  // copy of the badge, same "genuine second element sharing one computed
  // state, not a proxy/observer-mirror" reasoning P5b's own doc comment
  // above already gives for toolbarCompileBtn (and for the exact same
  // "P5i deletes the aside original outright" future-proofing reason).
  const toolbarCodeForIBadge = document.getElementById('toolbarCodeForIBadge');
  // Task E7h - what the badge and the three buttons it gates look like before the host has said anything,
  // kept so resetViewState can put them back.
  const codeForIInitial = {
    badges: [codeForIBadge, toolbarCodeForIBadge].map((badge) => badge ? { badge: badge, className: badge.className, text: badge.textContent, title: badge.title } : null),
    gated: [compileDspfBtn, toolbarCompileBtn, addFromDbBtn].map((btn) => btn ? { btn: btn, hidden: btn.classList.contains('hidden') } : null),
  };
  function updateCodeForIBadge(installed, connected) {
    [codeForIBadge, toolbarCodeForIBadge].forEach((badge) => {
      if (!badge) return;
      badge.classList.remove('connected', 'disconnected', 'unknown');
      if (!installed) {
        badge.classList.add('unknown');
        badge.textContent = 'IBM i: not installed';
        badge.title = 'Code for IBM i extension not found - Compile, Resolve Referenced Field, and Add fields from database file will not work until it is installed.';
      } else if (!connected) {
        badge.classList.add('disconnected');
        badge.textContent = 'IBM i: not connected';
        badge.title = 'Code for IBM i is installed but not connected to a system - Compile, Resolve Referenced Field, and Add fields from database file will not work until you connect.';
      } else {
        badge.classList.add('connected');
        badge.textContent = 'IBM i: connected';
        badge.title = 'Code for IBM i is connected - Compile, Resolve Referenced Field, and Add fields from database file are available.';
      }
    });
    // Bug-fix follow-up (screenshot report): rather than leaving Compile and
    // "+ Fields from database file" visible-but-doomed-to-fail when there's
    // no live connection, hide them outright - same "not connected" state
    // the badge above already reports, just acted on instead of only
    // displayed. Both buttons reappear the moment 'codeForIStatus' next
    // reports connected: true (on 'ready', after any Code-for-i action, or
    // the cheap poll), no reload needed.
    if (compileDspfBtn) compileDspfBtn.classList.toggle('hidden', !connected);
    if (toolbarCompileBtn) toolbarCompileBtn.classList.toggle('hidden', !connected);
    if (addFromDbBtn) addFromDbBtn.classList.toggle('hidden', !connected);
  }

  // Task L19 - "Find field" search box: filters every record's fields/
  // constants by name as you type, so a screen with many fields doesn't
  // require scanning the canvas or scrolling the Structure tab's field
  // order list to find one. Deliberately searches the WHOLE model (every
  // record), not just the currently-shown one - the record you're looking
  // for might not be the one currently on screen, which is exactly the
  // case where a visual scan wouldn't have helped anyway.
  function fieldSearchLabel(f) {
    return f.nameType === 'CONSTANT' ? (f.constantValue || '(constant)') : (f.name || '(field)');
  }

  // Builds the flat searchable index fresh on every keystroke (cheap - even
  // a large DSPF source rarely has more than a few hundred fields total,
  // and this only runs while the search box has focus/input) rather than
  // caching it, so a field renamed/added/deleted moments ago is always
  // reflected without a separate invalidation path to keep in sync.
  function findFieldMatches(query) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const out = [];
    model.records.forEach((rec) => {
      (rec.fields || []).forEach((f) => {
        const label = fieldSearchLabel(f);
        if (label.toLowerCase().indexOf(q) !== -1) {
          out.push({ recordName: rec.name, sourceLine: f.sourceLine, label: label, line: f.location && f.location.line, column: f.location && f.location.column });
        }
      });
    });
    return out;
  }

  /**
   * Task P5e - wires up one independent instance of the Find-field search
   * widget (input + its results dropdown). Factored out so the aside's
   * original and its new toolbar-adjacent twin (#propsFindFieldRow, a
   * sibling of #propsPinnedToolbar - see that div's own doc comment for
   * why it lives there) can each get a genuinely separate widget - own
   * matches array, own active index, own open/closed state - rather than
   * fighting over one shared piece of state the way two inputs bound to
   * the same array would. Genuine second instance, not a proxy forwarding
   * to the aside original, for the same reason P5b/c's own doc comments
   * give: this widget is small and entirely self-contained (nothing
   * outside this function ever reads fieldSearchInput or fieldSearchResults
   * by name - unlike P5d's Record/Screen-size selects, which around a
   * dozen other call sites read/write directly), and P5i eventually
   * deletes the aside version outright, which a proxy would need
   * re-wiring for anyway. findFieldMatches and fieldSearchLabel stay
   * shared module-level helpers above, since neither touches any
   * instance's own DOM or state - only model, which both instances read
   * identically.
   */
  function wireFieldSearch(inputEl, resultsEl) {
    if (!inputEl || !resultsEl) return;
    let matches = [];
    let activeIndex = -1;

    function closeResults() {
      resultsEl.classList.add('hidden');
      resultsEl.innerHTML = '';
      matches = [];
      activeIndex = -1;
    }

    function renderResults() {
      if (!matches.length) {
        resultsEl.innerHTML = '<div class="field-search-empty">No matching fields or constants.</div>';
        resultsEl.classList.remove('hidden');
        return;
      }
      const currentRecordName = recordSelect.value;
      resultsEl.innerHTML = matches.map((m, idx) => {
        const meta = m.recordName === currentRecordName
          ? (m.line != null ? 'Ln ' + m.line + (m.column != null ? '/' + m.column : '') : '')
          : m.recordName + (m.line != null ? ' · Ln ' + m.line : '');
        return '<div class="field-search-row' + (idx === activeIndex ? ' active' : '') + '" data-idx="' + idx + '">' +
          '<span class="fsr-name">' + DspfEngine.escapeHtml(m.label) + '</span>' +
          '<span class="fsr-meta">' + DspfEngine.escapeHtml(meta) + '</span>' +
          '</div>';
      }).join('');
      resultsEl.classList.remove('hidden');
      resultsEl.querySelectorAll('.field-search-row[data-idx]').forEach((row) => {
        row.addEventListener('mousedown', (e) => {
          // mousedown (not click) fires before the input's own blur handler
          // would otherwise close the dropdown out from under the click.
          e.preventDefault();
          jumpToMatch(matches[parseInt(row.getAttribute('data-idx'), 10)]);
        });
      });
    }

    // Switches to the match's record if needed, selects the field the same
    // way every other jump-by-sourceLine flow does (setSingleSelection then
    // render, which both re-renders the props panel AND applies the
    // '.selected' canvas highlight - see the forEach in render() that checks
    // selectedKeys), then scrolls/centers it into view - render() rebuilds
    // the canvas DOM from scratch, so the element has to be re-queried AFTER
    // render() runs, not before.
    function jumpToMatch(match) {
      if (!match) return;
      recordSelect.value = match.recordName;
      setSingleSelection(match.sourceLine);
      render();
      const primaryScreenEl = screenOutput.querySelector('.dspf-screen');
      const el = primaryScreenEl && primaryScreenEl.querySelector('.dspf-field[data-source-line="' + match.sourceLine + '"]');
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'center' });
      closeResults();
      inputEl.value = match.label;
    }

    inputEl.addEventListener('input', () => {
      matches = findFieldMatches(inputEl.value);
      activeIndex = matches.length ? 0 : -1;
      if (inputEl.value.trim()) renderResults();
      else closeResults();
    });
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeResults();
        inputEl.blur();
      } else if (e.key === 'ArrowDown' && matches.length) {
        e.preventDefault();
        activeIndex = (activeIndex + 1) % matches.length;
        renderResults();
      } else if (e.key === 'ArrowUp' && matches.length) {
        e.preventDefault();
        activeIndex = (activeIndex - 1 + matches.length) % matches.length;
        renderResults();
      } else if (e.key === 'Enter' && matches.length) {
        e.preventDefault();
        jumpToMatch(matches[activeIndex >= 0 ? activeIndex : 0]);
      }
    });
    inputEl.addEventListener('blur', () => {
      // Deferred so a result row's own mousedown handler (which calls
      // preventDefault, but blur can still fire first in some browsers) gets
      // a chance to run its jump before the dropdown is torn down.
      setTimeout(closeResults, 150);
    });
  }

  wireFieldSearch(document.getElementById('fieldSearchInput'), document.getElementById('fieldSearchResults'));
  wireFieldSearch(document.getElementById('toolbarFieldSearchInput'), document.getElementById('toolbarFieldSearchResults'));

  // Task L37 - "Find keyword" in the properties panel (right side). Rather
  // than maintaining a separate keyword->tab lookup table that would drift
  // out of sync with fileKeywordsPanelsHtml/recordKeywordsPanelsHtml's own
  // category choices, this searches the ALREADY-RENDERED propsBody DOM
  // directly - every tabsHtml()/subtabsHtml() panel is present in the DOM
  // at once (just CSS-hidden via the missing .active class - see
  // wireTabs/wireSubTabs above), so a plain text search over the row
  // labels/keyword chips already finds a match no matter which tab it
  // lives under, with nothing extra to keep in sync as panels evolve.
  //
  // Bug fix (Find keyword feature request): that text search alone only
  // finds a keyword whose exact DDS code happens to be visible in a
  // label/.section-label/.keyword-chip - true for plain flag rows ("Blink
  // cursor (BLINK)"), but not for panels that show a friendly label instead
  // (COLOR/DSPATR's "Color & attributes" section never says "COLOR" or
  // "DSPATR"), bury the code in a <select>'s closed <option> text (the
  // record Indicator panel's CLEAR/PAGEDOWN/etc.), or put it in a
  // <div class="hint-small"> the old selector never looked at
  // (RANGE/COMP/VALUES). For those, the ONLY way a keyword search ever
  // found anything was via the Advanced/raw keywords editor's own
  // .keyword-chip - which only exists once the keyword is already SET. That
  // made the finder look like it only surfaces keywords already added,
  // when the actual point of a keyword finder is jumping to where you'd
  // ADD one. findKeywordMatches now ALSO matches on [data-kw="CODE ..."]
  // attributes (see webviewClientHelpers.js's dataKwWrap) that these panels
  // tag their own outer container with, independent of whatever text is
  // actually visible - so searching "DSPATR" finds the Color & Attributes
  // panel whether or not this field currently has any DSPATR set.
  const keywordFinderInput = document.getElementById('keywordFinderInput');
  const keywordFinderResults = document.getElementById('keywordFinderResults');
  let keywordFinderMatches = [];
  let keywordFinderActiveIndex = -1;

  // A .keyword-chip's textContent includes its own "x" remove button label;
  // strip that back out so the search index only sees the keyword itself.
  function keywordChipOwnText(el) {
    if (!el.classList || !el.classList.contains('keyword-chip')) return el.textContent.trim();
    let text = '';
    el.childNodes.forEach((node) => { if (node.nodeType === 3) text += node.textContent; });
    return text.trim();
  }

  function findKeywordMatches(query) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const out = [];
    const seen = new Set();
    propsBody.querySelectorAll('label, .section-label, .keyword-chip').forEach((el) => {
      const text = keywordChipOwnText(el);
      if (!text || text.toLowerCase().indexOf(q) === -1) return;
      const tabPanel = el.closest('.props-tab-panel');
      const subtabPanel = el.closest('.props-subtab-panel');
      const tabId = tabPanel ? tabPanel.getAttribute('data-tab-panel') : null;
      const subtabId = subtabPanel ? subtabPanel.getAttribute('data-subtab-panel') : null;
      // Same visible text can legitimately appear more than once (e.g. a
      // field's General tab and a differently-scoped tab both mentioning
      // "Color"); de-dupe on text+tab so the list stays short without
      // hiding genuinely distinct matches.
      const key = text.toLowerCase() + '|' + tabId + '|' + subtabId;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ element: el, text: text, tabId: tabId, subtabId: subtabId });
    });
    // Bug fix (Find keyword feature request): the search above only finds
    // keywords whose exact DDS code happens to be visible inside a
    // label/.section-label/.keyword-chip. Several panels (Color & Attributes
    // for COLOR/DSPATR, RANGE/COMP/VALUES' own hint text, WDWBORDER, and the
    // record Indicator panel's CLEAR/PAGEDOWN/PAGEUP/HOME/HELP/HLPRTN/
    // VLDCMDKEY/SETOF/CHANGE/INDTXT codes) only ever show a friendly label or
    // bury the code inside a closed <select>'s <option> text - so searching
    // the keyword's own real name previously found NOTHING there unless it
    // happened to already be set (visible only via the Advanced/raw
    // keywords editor's .keyword-chip). That made this feel like it only
    // finds keywords ALREADY added, when the point of a keyword finder is to
    // jump to where you'd ADD one. webviewClientHelpers.js's dataKwWrap now
    // tags each such panel's own outer container with
    // data-kw="CODE1 CODE2 ..."; match on that here too, independent of
    // whatever the panel's visible text says.
    propsBody.querySelectorAll('[data-kw]').forEach((el) => {
      const codes = (el.getAttribute('data-kw') || '').split(/\s+/).filter(Boolean);
      codes.forEach((code) => {
        if (code.toLowerCase().indexOf(q) === -1) return;
        const tabPanel = el.closest('.props-tab-panel');
        const subtabPanel = el.closest('.props-subtab-panel');
        const tabId = tabPanel ? tabPanel.getAttribute('data-tab-panel') : null;
        const subtabId = subtabPanel ? subtabPanel.getAttribute('data-subtab-panel') : null;
        const key = code.toLowerCase() + '|' + tabId + '|' + subtabId;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ element: el, text: code, tabId: tabId, subtabId: subtabId });
      });
    });
    return out.slice(0, 30);
  }

  function closeKeywordFinderResults() {
    keywordFinderResults.classList.add('hidden');
    keywordFinderResults.innerHTML = '';
    keywordFinderMatches = [];
    keywordFinderActiveIndex = -1;
  }

  function renderKeywordFinderResults() {
    if (!keywordFinderMatches.length) {
      keywordFinderResults.innerHTML = '<div class="field-search-empty">No matching keywords in the current view.</div>';
      keywordFinderResults.classList.remove('hidden');
      return;
    }
    keywordFinderResults.innerHTML = keywordFinderMatches.map((m, idx) => {
      const meta = m.tabId ? DspfEngine.escapeHtml(m.tabId) : '';
      return '<div class="field-search-row' + (idx === keywordFinderActiveIndex ? ' active' : '') + '" data-idx="' + idx + '">' +
        '<span class="fsr-name">' + DspfEngine.escapeHtml(m.text) + '</span>' +
        '<span class="fsr-meta">' + meta + '</span>' +
        '</div>';
    }).join('');
    keywordFinderResults.classList.remove('hidden');
    keywordFinderResults.querySelectorAll('.field-search-row[data-idx]').forEach((row) => {
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        jumpToKeywordMatch(keywordFinderMatches[parseInt(row.getAttribute('data-idx'), 10)]);
      });
    });
  }

  // Reveals the match's tab/subtab (and opens its accordion, if any) without
  // triggering a full propsBody re-render - clicking the existing tab/subtab
  // button just toggles the .active class (see wireTabs/wireSubTabs), so the
  // matched element reference captured in findKeywordMatches stays valid.
  function jumpToKeywordMatch(match) {
    if (!match || !match.element) return;
    if (match.tabId) {
      const tabBtn = propsBody.querySelector('.props-tab[data-tab="' + match.tabId + '"]');
      if (tabBtn && !tabBtn.classList.contains('active')) tabBtn.click();
    }
    if (match.subtabId) {
      const subtabBtn = propsBody.querySelector('.props-subtab[data-subtab="' + match.subtabId + '"]');
      if (subtabBtn && !subtabBtn.classList.contains('active')) subtabBtn.click();
    }
    const details = match.element.closest('details.props-accordion');
    if (details && !details.open) details.open = true;
    const target = match.element.closest('.field-row, .kw-row, .keyword-chip') || match.element;
    if (target.scrollIntoView) target.scrollIntoView({ block: 'center' });
    target.classList.add('kw-jump-highlight');
    setTimeout(() => target.classList.remove('kw-jump-highlight'), 1600);
    closeKeywordFinderResults();
  }

  keywordFinderInput.addEventListener('input', () => {
    keywordFinderMatches = findKeywordMatches(keywordFinderInput.value);
    keywordFinderActiveIndex = keywordFinderMatches.length ? 0 : -1;
    if (keywordFinderInput.value.trim()) renderKeywordFinderResults();
    else closeKeywordFinderResults();
  });
  keywordFinderInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeKeywordFinderResults();
      keywordFinderInput.blur();
    } else if (e.key === 'ArrowDown' && keywordFinderMatches.length) {
      e.preventDefault();
      keywordFinderActiveIndex = (keywordFinderActiveIndex + 1) % keywordFinderMatches.length;
      renderKeywordFinderResults();
    } else if (e.key === 'ArrowUp' && keywordFinderMatches.length) {
      e.preventDefault();
      keywordFinderActiveIndex = (keywordFinderActiveIndex - 1 + keywordFinderMatches.length) % keywordFinderMatches.length;
      renderKeywordFinderResults();
    } else if (e.key === 'Enter' && keywordFinderMatches.length) {
      e.preventDefault();
      jumpToKeywordMatch(keywordFinderMatches[keywordFinderActiveIndex >= 0 ? keywordFinderActiveIndex : 0]);
    }
  });
  keywordFinderInput.addEventListener('blur', () => {
    setTimeout(closeKeywordFinderResults, 150);
  });

  // "Save" - every edit already lands in the document's live buffer via
  // 'applyEdit' (marking it dirty, same as typing would), but nothing
  // actually writes that buffer to disk until VS Code's own Ctrl+S/Auto
  // Save fires - not obvious from inside a webview panel, which doesn't
  // show the editor tab's own dirty-dot. handleSaveDocument in extension.ts
  // does the actual document.save() host-side, same isDirty-guarded shape
  // "Compile"'s own save-before-compile step already uses.
  const saveDocBtn = document.getElementById('saveDocBtn');
  saveDocBtn.addEventListener('click', () => {
    vscode.postMessage({ type: 'saveDocument' });
  });
  // Task P5b - same "genuine second button, not a proxy" reasoning as
  // toolbarCompileBtn above.
  const toolbarSaveBtn = document.getElementById('toolbarSaveBtn');
  if (toolbarSaveBtn) {
    toolbarSaveBtn.addEventListener('click', () => {
      vscode.postMessage({ type: 'saveDocument' });
    });
  }

  // Suggestion C - dirty-state indicator on the Save button itself. The
  // extension host pushes a 'dirtyState' message (see postDirtyState in
  // extension.ts) on every document change AND on save, so this stays
  // correct whether the change/save came from THIS button, VS Code's own
  // Ctrl+S, or an edit made outside the designer entirely. Text swap
  // (rather than just a CSS dot) keeps it legible without needing a
  // legend, and .save-btn-dirty's own pulse animation (CSS) draws the eye
  // without being alarming - this is routine, not an error state. Task
  // P5b: applies to both the aside original and the pinned-toolbar copy -
  // one isDirty value, applied to whichever of the two elements exist.
  function updateSaveButtonDirtyState(isDirty) {
    const text = isDirty ? '\u{1F4BE} Save (unsaved changes)' : '\u{1F4BE} Save';
    [saveDocBtn, toolbarSaveBtn].forEach((btn) => {
      if (!btn) return;
      btn.classList.toggle('save-btn-dirty', !!isDirty);
      btn.textContent = text;
    });
  }

  // Creates a brand-new, empty record format (see DspfWriter.insertRecord's
  // own doc comment for placement rules) and immediately selects it, same
  // "land somewhere sensible, then let the user take it from there" spirit
  // as commitCopy selecting a freshly-copied field. A name is required
  // (unlike a field/constant copy, DDS record formats always have one) and
  // must not already be used by another record in the file - checked here
  // client-side against the CURRENT model rather than relying on the parser
  // to reject a genuine duplicate R-line after the fact.
  // Builds the type-defining keyword(s) for the "+ Add record" wizard's
  // chosen TYPE, matching real SDA's own record types (see
  // WebviewClientHelpers.RECORD_TYPES) and their actual DDS keyword
  // combinations (verified against IBM's own DDS reference/examples):
  //   RECORD           -> no keyword
  //   USRDFN           -> USRDFN (parameter left blank - which field
  //                       carries the formatted data is set afterward via
  //                       the Keywords tab, same as any other keyword
  //                       parameter)
  //   SFL/SFLMSG/
  //   WDWSFL/PDNSFL     -> SFL on THIS record, plus an auto-created SFLCTL
  //                       companion record (see isSflFamilyRecordType) -
  //                       SFLCTL(this-record-name) always, plus
  //                       WINDOW(...) too for WDWSFL or PULLDOWN too for
  //                       PDNSFL (real SDA's own "Window subfile control"/
  //                       "Pull-down subfile control" records put BOTH
  //                       keywords on the control record - see e.g. IBM's
  //                       own worked example: SFLCTL(SFL1) ...
  //                       WINDOW(2 22 16 35)). SFLMSG additionally adds
  //                       SFLMSGRCD(line) on the main record plus TWO
  //                       synthesized hidden fields - a message-key field
  //                       (SFLMSGKEY) and a program-queue field
  //                       (SFLPGMQ) - see IBM's own "Example: A message
  //                       subfile using DDS"; sflmsgOpts carries the line
  //                       number/field names/276-byte choice gathered from
  //                       newRecordSflmsgRow.
  //   WINDOW           -> WINDOW(geometry-or-inherited-record-name)
  //   PULDWN           -> PULLDOWN (plain pull-down menu, no dependent)
  //   MNUBAR           -> MNUBAR (menu bar, no dependent)
  // Returns null if a required dependent (the SFLCTL companion's name)
  // isn't filled in yet - caller shows an error and doesn't commit.
  // extraFields is always an array (empty except for SFLMSG), each
  // { name, usage, keywords } ready to hand to DspfWriter.insertField once
  // the new record itself exists.
  // buildTypedRecordPlan/missingDependentMessage now live in
  // webviewClientHelpers.js (WebviewClientHelpers global, already loaded
  // before this script - see webviewTemplate.ts) so the extension host's
  // "Create New Display File" record-type picker can share the exact same
  // decision table instead of a second hand-maintained copy drifting from
  // this one.
  const buildTypedRecordPlan = WebviewClientHelpers.buildTypedRecordPlan;
  const missingDependentMessage = WebviewClientHelpers.missingDependentMessage;

  newRecordBtn.addEventListener('click', () => {
    const name = newRecordName.value.trim().toUpperCase();
    const type = newRecordType.value;
    const sflctlName = newRecordSflctlName.value.trim().toUpperCase();
    const windowDepValue = newRecordWindowSelect.value;
    newRecordError.textContent = '';
    if (!name) { newRecordError.textContent = 'Enter a name for the new record format.'; return; }
    if (!WebviewClientHelpers.isValidDdsName(name)) { newRecordError.textContent = 'Not a valid DDS name (1-10 chars, starts with a letter or $#@).'; return; }
    if (model.records.some((r) => r.name === name)) { newRecordError.textContent = 'A record format named "' + name + '" already exists in this file.'; return; }
    // WINDOW cannot be specified for the record named by file-level
    // PASSRCD (per the DDS Reference). WINDOW is only ever written by
    // this wizard (or the floating toolbox's auto-named WDWn tool, which
    // can't collide with a hand-typed PASSRCD value in practice) - never
    // toggled onto an existing record after the fact - so this
    // creation-time check is the one reachable place a user-chosen
    // WINDOW record name can collide with PASSRCD.
    if (type === 'WINDOW') {
      const passrcdVal = DspfWriter.getFileFlagKeyword(model.fileKeywords, 'PASSRCD').parameters;
      const passrcdConflict = DspfWriter.passrcdWindowConflictReason(passrcdVal, name);
      if (passrcdConflict) { newRecordError.textContent = passrcdConflict; return; }
    }

    let sflmsgOpts = null;
    if (type === 'SFLMSG') {
      const lineNo = parseInt(newRecordSflmsgLine.value, 10);
      if (!lineNo || lineNo < 1 || lineNo > 27) { newRecordError.textContent = 'Enter a line number from 1 to 27 for the first message.'; return; }
      const keyName = newRecordSflmsgKeyName.value.trim().toUpperCase();
      const queueName = newRecordSflmsgQueueName.value.trim().toUpperCase();
      if (!keyName || !WebviewClientHelpers.isValidDdsName(keyName)) { newRecordError.textContent = 'Enter a valid name for the message key field.'; return; }
      if (!queueName || !WebviewClientHelpers.isValidDdsName(queueName)) { newRecordError.textContent = 'Enter a valid name for the program queue field.'; return; }
      if (keyName === queueName) { newRecordError.textContent = 'The message key and program queue fields need different names.'; return; }
      sflmsgOpts = { line: lineNo, keyName: keyName, queueName: queueName, use276: newRecordSflmsg276.checked };
    }

    const plan = buildTypedRecordPlan(type, name, sflctlName, windowDepValue, sflmsgOpts);
    if (!plan) { newRecordError.textContent = missingDependentMessage(type); return; }

    if (plan.dependent) {
      if (!WebviewClientHelpers.isValidDdsName(plan.dependent.name)) { newRecordError.textContent = 'The SFLCTL record name is not a valid DDS name (1-10 chars, starts with a letter or $#@).'; return; }
      if (plan.dependent.name === name) { newRecordError.textContent = 'The SFLCTL record needs a different name than the subfile record itself.'; return; }
      if (model.records.some((r) => r.name === plan.dependent.name)) { newRecordError.textContent = 'A record format named "' + plan.dependent.name + '" already exists in this file.'; return; }
    }

    commitSourceChange(
      (lines) => {
        // Task P2 - this used to be its own inline "insert the record, then
        // loop over extraFields with a reparse between each" - now shared
        // with the floating toolbox's upcoming click-to-place tools via
        // WebviewClientHelpers.placeRecordTemplate (see its own doc
        // comment for why the reparse-per-field loop lives there and not
        // in DspfWriter). The anchor argument below is irrelevant here
        // since every extra field supplies its own explicit (positionless)
        // location instead of an offset - see placeRecordTemplate's own
        // doc comment on why offset is optional.
        const result = WebviewClientHelpers.placeRecordTemplate(
          DspfWriter,
          model,
          lines,
          {
            mainRecord: { name: name, keywords: plan.mainKeywords },
            dependent: plan.dependent ? { name: plan.dependent.name, keywords: plan.dependent.keywords } : null,
            extraFields: (plan.extraFields || []).map((spec) => ({
              nameType: 'FIELD',
              name: spec.name,
              usage: spec.usage,
              keywords: spec.keywords,
              location: { line: null, column: null }, // hidden (usage H) fields have no screen position
            })),
          },
          { line: 1, column: 1 },
          (sourceText) => parseSource(sourceText)
        );
        return result.lines;
      },
      () => {
        clearSelection();
        selectedHelpSourceLine = null;
        showFileProps = false;
        setAddRecordMode(false); // collapses the wizard back down and clears its fields
      }
    );
    // Setting recordSelect.value to a name with no matching <option> yet is a
    // silent no-op (it does NOT stick for rebuildRecordSelect to later pick up -
    // see commitCopyRecord's own comment on this same gotcha), so this has to
    // happen AFTER the commitSourceChange() call above returns - by then its own
    // render() has already run once and genuinely created the new <option>.
    if (model.records.some((r) => r.name === name)) {
      recordSelect.value = name;
      render();
    }
  });

  previewRowsToggle.addEventListener('change', () => {
    previewMultipleRows = previewRowsToggle.checked;
    clearSelection();
    selectedHelpSourceLine = null;
    showFileProps = false;
    render();
  });
  // Task P5g - forwards to the real listener above rather than
  // re-implementing it, same "genuine duplicate, one behavior" reasoning
  // P5d's toolbarSizeSelect already established.
  if (toolbarPreviewRowsToggle) {
    toolbarPreviewRowsToggle.addEventListener('change', () => {
      previewRowsToggle.checked = toolbarPreviewRowsToggle.checked;
      previewRowsToggle.dispatchEvent(new Event('change'));
    });
  }

  sizeSelect.addEventListener('change', () => {
    selectedSizeIndex = parseInt(sizeSelect.value, 10) || 0;
    clearSelection();
    selectedHelpSourceLine = null;
    showFileProps = false;
    render();
  });
  // Task P5d - toolbarSizeSelect forwards to sizeSelect's own real
  // listener above (setting its value then re-dispatching 'change')
  // rather than re-implementing the handler a second time, so there is
  // exactly one behavior for changing the screen size, no matter which
  // visible copy of the control the person actually used.
  if (toolbarSizeSelect) {
    toolbarSizeSelect.addEventListener('change', () => {
      sizeSelect.value = toolbarSizeSelect.value;
      sizeSelect.dispatchEvent(new Event('change'));
    });
  }

  compareModeToggle.addEventListener('change', () => {
    compareMode = compareModeToggle.checked;
    compareRecordList.classList.toggle('hidden', !compareMode);
    compareOverlayRow.classList.toggle('hidden', !compareMode);
    render();
  });
  // Task P5g - same forwarding pattern as toolbarPreviewRowsToggle above.
  if (toolbarCompareModeToggle) {
    toolbarCompareModeToggle.addEventListener('change', () => {
      compareModeToggle.checked = toolbarCompareModeToggle.checked;
      compareModeToggle.dispatchEvent(new Event('change'));
    });
  }

  compareOverlayToggle.addEventListener('change', () => {
    compareFullOverlay = compareOverlayToggle.checked;
    render();
  });
  if (toolbarCompareOverlayToggle) {
    toolbarCompareOverlayToggle.addEventListener('change', () => {
      compareOverlayToggle.checked = toolbarCompareOverlayToggle.checked;
      compareOverlayToggle.dispatchEvent(new Event('change'));
    });
  }

  rulerToggle.addEventListener('change', () => {
    rulerEnabled = rulerToggle.checked;
    // No re-resolve needed - the ruler is purely derived from lastScreen's
    // own lines/columns, same size/shape math render() already did.
    updateRuler(lastScreen);
    // Task P5g - unlike compareMode/previewRows/compareOverlay above, this
    // listener never calls render() (the ruler doesn't need a full
    // re-resolve), so syncViewToggles() is called directly here rather
    // than relying on render()'s own call to pick it up.
    syncViewToggles();
  });
  if (toolbarRulerToggle) {
    toolbarRulerToggle.addEventListener('change', () => {
      rulerToggle.checked = toolbarRulerToggle.checked;
      rulerToggle.dispatchEvent(new Event('change'));
    });
  }

  crosshairToggle.addEventListener('change', () => {
    crosshairEnabled = crosshairToggle.checked;
    if (!crosshairEnabled) hideCrosshair();
    // Task P5g - same "doesn't call render()" reasoning as rulerToggle above.
    syncViewToggles();
  });
  if (toolbarCrosshairToggle) {
    toolbarCrosshairToggle.addEventListener('change', () => {
      crosshairToggle.checked = toolbarCrosshairToggle.checked;
      crosshairToggle.dispatchEvent(new Event('change'));
    });
  }

  // Task P5g - mirrors the five real toggles' checked state, plus
  // compareOverlayRow/previewRowsRow's own hidden-class visibility, onto
  // their pinned-toolbar duplicates. Called from render() (after
  // previewRowsRow's own visibility is finalized there - see render()'s
  // own call to this) and directly from ruler/crosshair's listeners above,
  // neither of which goes through render() itself.
  function syncViewToggles() {
    if (toolbarCompareModeToggle) toolbarCompareModeToggle.checked = compareModeToggle.checked;
    if (toolbarCompareOverlayToggle) toolbarCompareOverlayToggle.checked = compareOverlayToggle.checked;
    if (toolbarCompareOverlayRow) toolbarCompareOverlayRow.classList.toggle('hidden', compareOverlayRow.classList.contains('hidden'));
    if (toolbarCompareRecordList) toolbarCompareRecordList.classList.toggle('hidden', compareRecordList.classList.contains('hidden'));
    if (toolbarPreviewRowsToggle) toolbarPreviewRowsToggle.checked = previewRowsToggle.checked;
    if (toolbarPreviewRowsRow) toolbarPreviewRowsRow.classList.toggle('hidden', previewRowsRow.classList.contains('hidden'));
    if (toolbarRulerToggle) toolbarRulerToggle.checked = rulerToggle.checked;
    if (toolbarCrosshairToggle) toolbarCrosshairToggle.checked = crosshairToggle.checked;
  }

  // Task L38 - session-only, same "toggling here never writes back to the
  // isda.* settings" relationship the UI style toggle documents elsewhere;
  // only the 'modTrackingConfig' message (sent by the extension host on
  // 'ready', see getModTrackingConfig in extension.ts) ever sets the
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

  // Crosshair (Task L11 follow-up) - listens on rulerWrap, NOT screenOutput,
  // because screenOutput's own innerHTML (and therefore .dspf-screen) gets
  // fully replaced on every render() call; rulerWrap is the stable outer
  // grid container that never gets torn down, so its listener survives
  // across re-renders the same way updateRuler's own toggle-driven
  // visibility does. .dspf-screen is looked up fresh on every move (same
  // "always re-derive, never cache a stale element reference" pattern
  // gridMetrics() itself already uses for drag).
  rulerWrap.addEventListener('mousemove', (e) => {
    if (!crosshairEnabled) return;
    const screenEl = screenOutput.querySelector('.dspf-screen');
    if (!screenEl) { hideCrosshair(); return; }
    const { rect, colWidth, rowHeight } = gridMetrics();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
      hideCrosshair();
      return;
    }
    // Same column/row math startDrag's own onMove uses, clamped the same
    // way (1-based minimum) - deliberately NOT clamped to the screen's own
    // max lines/columns, so hovering right at the screen's bottom/right
    // edge still reads the true last row/column instead of silently
    // stopping short of it.
    const col = Math.max(1, Math.round((e.clientX - rect.left) / colWidth) + 1);
    const line = Math.max(1, Math.round((e.clientY - rect.top) / rowHeight) + 1);
    // rect is viewport-relative (getBoundingClientRect), same coordinate
    // space wrapRect is in - the crosshair lines are positioned relative to
    // rulerWrap itself (their containing block, since rulerWrap has
    // position:relative - see its own CSS comment), so translate through
    // wrapRect rather than assuming .dspf-screen sits flush at rulerWrap's
    // own top-left corner (it doesn't - the column/row ruler occupy the
    // rest of that grid).
    const wrapRect = rulerWrap.getBoundingClientRect();
    const x = rect.left - wrapRect.left + (col - 1) * colWidth + colWidth / 2;
    const y = rect.top - wrapRect.top + (line - 1) * rowHeight + rowHeight / 2;
    crosshairV.style.left = x + 'px';
    crosshairH.style.top = y + 'px';
    crosshairV.classList.remove('hidden');
    crosshairH.classList.remove('hidden');
    crosshairReadout.textContent = 'Row ' + line + ', Column ' + col;
    crosshairReadout.classList.remove('hidden');
  });
  rulerWrap.addEventListener('mouseleave', hideCrosshair);

  function hideCrosshair() {
    crosshairV.classList.add('hidden');
    crosshairH.classList.add('hidden');
    crosshairReadout.classList.add('hidden');
  }

  // Clicking the screen background (not a field) deselects, returning the
  // properties panel to record-level editing. Attached once since screenOutput
  // itself persists across re-renders (only its innerHTML is replaced).
  screenOutput.addEventListener('click', (e) => {
    if (e.target === screenOutput || (e.target.classList && e.target.classList.contains('dspf-screen'))) {
      clearSelection();
      selectedHelpSourceLine = null;
      showFileProps = false;
      render();
    }
  });

  // Task L10: rubber-band drag-select - a mousedown on empty canvas that
  // MOVES becomes a selection rectangle (every field/constant whose rendered
  // bounds intersect it is added to the multi-select on mouseup); a
  // mousedown that never moves falls through unchanged to the plain
  // background-click handler above, which still clears the selection. Held
  // Shift/Ctrl/Cmd ADDS to whatever's already selected (same modifier
  // convention as the per-field click handler's own toggle) instead of
  // replacing it, so a rubber-band pass can be combined with shift-clicking
  // individual fields to build up one block selection. Attached once
  // (screenOutput persists across renders, same as the click handler above),
  // reading the live DOM at drag time rather than any per-render field list,
  // so it stays correct across re-renders mid-drag.
  screenOutput.addEventListener('mousedown', (e) => {
    if (placementMode || pendingPlacement || dragState) return;
    if (!(e.target === screenOutput || (e.target.classList && e.target.classList.contains('dspf-screen')))) return;
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const startX = e.clientX, startY = e.clientY;
    let moved = false;
    let box = null;

    function onMove(ev) {
      if (!moved && (Math.abs(ev.clientX - startX) > 3 || Math.abs(ev.clientY - startY) > 3)) {
        moved = true;
        box = document.createElement('div');
        box.className = 'dspf-rubber-band';
        document.body.appendChild(box);
      }
      if (!moved) return;
      const left = Math.min(startX, ev.clientX), top = Math.min(startY, ev.clientY);
      box.style.left = left + 'px';
      box.style.top = top + 'px';
      box.style.width = Math.abs(ev.clientX - startX) + 'px';
      box.style.height = Math.abs(ev.clientY - startY) + 'px';
    }
    function onUp(ev) {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (box) box.remove();
      if (moved) {
        const left = Math.min(startX, ev.clientX), top = Math.min(startY, ev.clientY);
        const right = Math.max(startX, ev.clientX), bottom = Math.max(startY, ev.clientY);
        const primaryScreenEl = screenOutput.querySelector('.dspf-screen');
        const hitLines = [];
        if (primaryScreenEl) {
          primaryScreenEl.querySelectorAll('.dspf-field[data-source-line]').forEach((el) => {
            const r = el.getBoundingClientRect();
            const intersects = r.left < right && r.right > left && r.top < bottom && r.bottom > top;
            if (!intersects) return;
            const sl = parseInt(el.getAttribute('data-source-line'), 10);
            if (!isNaN(sl)) hitLines.push(sl);
          });
        }
        if (hitLines.length > 0) {
          if (!additive) clearSelection();
          addToMultiSelection(hitLines);
          selectedHelpSourceLine = null;
          showFileProps = false;
          render();
        } else if (!additive) {
          // An empty drag over blank canvas behaves like the plain
          // background click above - deselect everything.
          clearSelection();
          selectedHelpSourceLine = null;
          showFileProps = false;
          render();
        }
      }
      // moved === false: let the browser's own subsequent 'click' event fall
      // through to the plain background-click handler above unchanged.
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });

  // "+ Field" / "+ Constant" click-to-place: capture-phase so it runs before
  // any field's own click handler (selection) or the background-deselect
  // handler above, and stops propagation so placing on top of an existing
  // field doesn't also select that field. Converts the click's pixel
  // position into a line/column via the same gridMetrics() drag already
  // uses, then opens the placement form (renderPlacementProps) instead of
  // inserting immediately - a name/length/type (or constant text) is still
  // needed before there's anything to write.
  const placeFieldBtn = document.getElementById('placeFieldBtn');
  const placeConstantBtn = document.getElementById('placeConstantBtn');
  const placementHint = document.getElementById('placementHint');

  // Task P3 - unlike +Field/+Constant, the toolbox's "Window" tool has no
  // aside-panel original to proxy/mirror (it's a brand-new tool, not a
  // duplicated entry point - see P1's own doc comment on that distinction),
  // so its 'WINDOW' placement mode's active-state toggle lives directly
  // here alongside +Field/+Constant's, rather than via the P1 IIFE's
  // MutationObserver-based mirroring (there's nothing to mirror FROM).
  const fabWindowBtn = document.getElementById('fabWindowBtn');

  function setPlacementMode(mode) {
    placementMode = placementMode === mode ? null : mode; // clicking the active button again cancels
    pendingPlacement = null;
    if (placementMode !== 'COPY') pendingCopySource = null; // Task L36: only COPY mode needs it
    if (placementMode !== 'DBFIELDS') pendingDbFieldsSource = null; // Task L53: only DBFIELDS mode needs it
    placeFieldBtn.classList.toggle('active', placementMode === 'FIELD');
    placeConstantBtn.classList.toggle('active', placementMode === 'CONSTANT');
    if (fabWindowBtn) fabWindowBtn.classList.toggle('active', placementMode === 'WINDOW');
    placementHint.classList.toggle('hidden', !placementMode);
    const screenEl = screenOutput.querySelector('.dspf-screen');
    if (screenEl) screenEl.classList.toggle('placing', !!placementMode);
    render();
  }
  placeFieldBtn.addEventListener('click', () => setPlacementMode('FIELD'));
  placeConstantBtn.addEventListener('click', () => setPlacementMode('CONSTANT'));
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && (placementMode || pendingPlacement)) { setPlacementMode(null); pendingPlacement = null; render(); }
  });

  // Task L36: "Copy field"/"Copy constant" (the p-copy button in the field properties panel)
  // used to insert the duplicate immediately at DspfWriter.copyField's own default location
  // (one row below the original, same column), which visibly overlaps the original for a
  // single-line field. Now reuses the SAME click-to-place flow the "+ Field"/"+ Constant"
  // buttons already have: snapshot the field being copied, enter 'COPY' placement mode, and
  // let the existing screenOutput click handler capture where the user actually wants it
  // (still editable as line/column numbers afterward, same as a brand-new field).
  function beginCopyPlacement(recordName, field) {
    pendingCopySource = { recordName: recordName, field: JSON.parse(JSON.stringify(field)) };
    setPlacementMode('COPY');
  }

  // Task L53: "Add fields" in the database-fields picker (showDatabaseFieldsPicker below) used
  // to insert the whole batch immediately, stacked one row below the record's own current last
  // field at a fixed column (see handleAddFieldsFromDatabase's own doc comment in extension.ts
  // for that previous default) - no way to choose where the batch actually lands, unlike "+
  // Field"/"+ Constant"/"Copy field" which all go through click-to-place. Now reuses that SAME
  // flow: snapshot the checked fields, enter 'DBFIELDS' placement mode, and let the existing
  // screenOutput click handler capture a starting Line/Column (each field still stacks one row
  // below the previous from there, same as before - see renderDbFieldsPlacementProps).
  function beginDbFieldsPlacement(library, file, fields) {
    pendingDbFieldsSource = { library: library, file: file, fields: JSON.parse(JSON.stringify(fields)) };
    setPlacementMode('DBFIELDS');
  }

  // Task L53: no longer needs a "current record" to open with - the target record is now
  // decided later, by whichever record the placement click lands on (see
  // beginDbFieldsPlacement's own doc comment) - browsing a database file's fields was never
  // actually tied to one particular record to begin with.
  if (addFromDbBtn) {
    addFromDbBtn.addEventListener('click', () => { showDatabaseFieldsPicker(); });
  }

  // Task P1 (LIMITATIONS-PLAN.md's P series) - floating "add to screen"
  // toolbox, modern style only (the FAB itself is display:none under
  // classic via CSS, but the JS is skipped too rather than relying on
  // CSS alone, in case the DOM elements are ever queried programmatically
  // elsewhere). Deliberately additive: every item here just proxy-clicks
  // the SAME aside-panel button the classic UI has always had
  // (placeFieldBtn/placeConstantBtn/newRecordToggleBtn/addFromDbBtn) -
  // single source of truth, no re-implemented placement/wizard/browsing
  // logic. The aside originals are untouched and stay fully usable; this
  // is a second way to reach them, not a replacement (see P5 for when the
  // aside originals actually go away).
  (function () {
    const fab = document.getElementById('toolboxFab');
    const toggle = document.getElementById('toolboxFabToggle');
    const menu = document.getElementById('toolboxFabMenu');
    if (!fab || !toggle || !menu) return;

    function setOpen(open) {
      fab.classList.toggle('open', open);
      toggle.setAttribute('aria-expanded', String(open));
    }
    setOpen(false);

    toggle.addEventListener('click', (e) => {
      e.stopPropagation();
      setOpen(!fab.classList.contains('open'));
    });
    document.addEventListener('click', (e) => {
      if (!fab.contains(e.target)) setOpen(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') setOpen(false);
    });

    // Proxies a fab menu item to an existing aside button's own click
    // handler. scrollTargetId, when given, is scrolled into view after -
    // used for +Add record, whose form (#newRecordForm) opens inline in
    // the aside rather than as its own overlay, so without this the
    // person could click the fab item and see nothing change if the
    // aside happens to be scrolled elsewhere.
    function wireProxy(fabId, targetId, scrollTargetId) {
      const fabBtn = document.getElementById(fabId);
      const targetBtn = document.getElementById(targetId);
      if (!fabBtn || !targetBtn) return;
      fabBtn.addEventListener('click', () => {
        targetBtn.click();
        setOpen(false);
        if (scrollTargetId) {
          const scrollTarget = document.getElementById(scrollTargetId);
          if (scrollTarget && typeof scrollTarget.scrollIntoView === 'function') {
            scrollTarget.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        }
      });
    }
    wireProxy('fabPlaceFieldBtn', 'placeFieldBtn');
    wireProxy('fabPlaceConstantBtn', 'placeConstantBtn');
    wireProxy('fabAddFromDbBtn', 'addFromDbBtn');

    // Task L68: "+ Add record" deliberately does NOT use the generic
    // wireProxy above - that helper only ever scrolled the aside's own
    // copy of #newRecordForm into view, which does nothing once modern UI
    // hides the whole aside outright (see restoreNewRecordFormHome's own
    // doc comment on newRecordForm above). Under modern, this instead
    // physically moves the real #newRecordForm node into THIS popover
    // (#menu) before toggling it open, so the name/type wizard actually
    // renders where the person just clicked, and leaves the popover open
    // afterward (unlike every other item here, which closes it) since the
    // whole point is to keep the freshly-revealed form visible and usable.
    // Classic UI never reaches this branch (aside is always visible there
    // already), so its existing behavior - toggling the form open inline
    // in the aside - is completely unchanged.
    const fabAddRecordBtn = document.getElementById('fabAddRecordBtn');
    if (fabAddRecordBtn && newRecordToggleBtn) {
      fabAddRecordBtn.addEventListener('click', () => {
        if (document.body.dataset.uiStyle === 'modern' && newRecordForm.parentNode !== menu) {
          menu.appendChild(newRecordForm);
        }
        newRecordToggleBtn.click();
        setOpen(addRecordMode); // stay open while the wizard is up; close like every other item once it's cancelled/created
      });
    }

    // Task P3 - "Window" is the first fab item with no aside-panel original
    // to proxy (see this IIFE's own doc comment on P1's "duplicate an
    // existing entry point" scope, which this deliberately goes beyond):
    // it arms 'WINDOW' placement mode directly rather than click()-ing some
    // other button. setPlacementMode/commitWindowPlacement live in the
    // outer scope above (screenOutput's own click handler), not in this
    // IIFE, since they need placementMode/pendingPlacement/model, none of
    // which this IIFE has access to or should duplicate.
    if (fabWindowBtn) {
      fabWindowBtn.addEventListener('click', () => {
        setOpen(false);
        setPlacementMode('WINDOW');
      });
    }

    // Task P4 - "Menu" (PULLDOWN), same "no aside-panel original to proxy"
    // situation as Window above, but simpler still: no placement mode to
    // arm at all, since there's no canvas position for a PULLDOWN record
    // to wait for (see commitMenuPulldownPlacement's own doc comment).
    // Closing the popover and committing happen in the same click.
    const fabMenuBtn = document.getElementById('fabMenuBtn');
    if (fabMenuBtn) {
      fabMenuBtn.addEventListener('click', () => {
        setOpen(false);
        commitMenuPulldownPlacement();
      });
    }

    // +Field/+Constant reflect which placement mode is currently active,
    // same as the aside originals already do (see setPlacementMode's own
    // placeFieldBtn/placeConstantBtn.classList.toggle('active', ...)
    // above) - observed rather than re-derived, so there's exactly one
    // place that decides which mode is active.
    function mirrorActiveState(targetId, fabId) {
      const targetBtn = document.getElementById(targetId);
      const fabBtn = document.getElementById(fabId);
      if (!targetBtn || !fabBtn) return;
      const sync = () => fabBtn.classList.toggle('active', targetBtn.classList.contains('active'));
      sync();
      new MutationObserver(sync).observe(targetBtn, { attributes: true, attributeFilter: ['class'] });
    }
    mirrorActiveState('placeFieldBtn', 'fabPlaceFieldBtn');
    mirrorActiveState('placeConstantBtn', 'fabPlaceConstantBtn');

    // +Fields from database file mirrors the aside button's own
    // connection-gated visibility (see addFromDbBtn's own 'hidden' class
    // toggling elsewhere in this file) rather than re-deriving the
    // connection state a second time.
    if (addFromDbBtn) {
      const fabDbItem = document.getElementById('fabAddFromDbBtn');
      if (fabDbItem) {
        const syncDbVisibility = () => fabDbItem.classList.toggle('hidden', addFromDbBtn.classList.contains('hidden'));
        syncDbVisibility();
        new MutationObserver(syncDbVisibility).observe(addFromDbBtn, { attributes: true, attributeFilter: ['class'] });
      }
    }
  })();

  // Task L14 - "Add fields from database file" (real SDA's F10/Database
  // key). A two-step overlay: list the target file's fields (round-trip to
  // the extension host, which owns the actual Code for i network call - see
  // handleListDatabaseFields in extension.ts), then check the ones wanted
  // and commit. Reuses .confirm-overlay's own backdrop/centering (see this
  // file's own .dbfields-dialog CSS comment for why it's a separate dialog
  // class from .confirm-dialog). The result callback is stashed directly on
  // the overlay element (overlay.__onDatabaseFieldsResult) rather than in a
  // module-level variable, so a stray 'databaseFieldsResult' message
  // arriving after the dialog's already been closed/replaced has nothing to
  // call - the listener below only acts if a live overlay with that hook is
  // still in the DOM. Task L53: "commit" no longer means posting
  // addFieldsFromDatabase straight from here - the checked fields are handed
  // to beginDbFieldsPlacement instead, so no target record needs to be known
  // (or passed in) at all while this dialog is open.
  function showDatabaseFieldsPicker() {
    const existing = document.querySelector('.dbfields-overlay');
    if (existing) existing.remove();
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay dbfields-overlay';
    overlay.innerHTML =
      '<div class="confirm-dialog dbfields-dialog">' +
      '<div class="dbfields-dialog-title">Add fields from database file</div>' +
      '<div class="dbfields-row"><input type="text" id="dbf-library" placeholder="Library (optional)" maxlength="10" /><input type="text" id="dbf-file" placeholder="File" maxlength="10" /></div>' +
      '<button class="secondary" id="dbf-list-btn" style="width:100%;">List fields</button>' +
      '<div class="dbfields-status hidden" id="dbf-status"></div>' +
      '<div class="dbfields-error hidden" id="dbf-error"></div>' +
      '<div class="dbfields-list hidden" id="dbf-formats"></div>' +
      '<div class="dbfields-list hidden" id="dbf-list"></div>' +
      '<label class="compare-toggle hidden" id="dbf-selectall-row"><input type="checkbox" id="dbf-selectall" /> Select all</label>' +
      '<div class="confirm-dialog-actions" style="margin-top:12px;">' +
      '<button class="secondary" id="dbf-cancel">Cancel</button>' +
      '<button id="dbf-add-btn" class="hidden" disabled>Add fields</button>' +
      '</div></div>';
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
    overlay.querySelector('#dbf-cancel').addEventListener('click', () => overlay.remove());

    const libraryInput = overlay.querySelector('#dbf-library');
    const fileInput = overlay.querySelector('#dbf-file');
    const listBtn = overlay.querySelector('#dbf-list-btn');
    const statusEl = overlay.querySelector('#dbf-status');
    const errorEl = overlay.querySelector('#dbf-error');
    const formatsEl = overlay.querySelector('#dbf-formats');
    const listEl = overlay.querySelector('#dbf-list');
    const selectAllRow = overlay.querySelector('#dbf-selectall-row');
    const selectAllCb = overlay.querySelector('#dbf-selectall');
    const addBtn = overlay.querySelector('#dbf-add-btn');

    // The last-listed fields, WITH their full attributes (length/dataType/
    // decimalPositions/text) - kept here so "Add fields" can send those same
    // already-fetched objects straight back to the host instead of a second
    // DSPFFD round-trip for data the person already saw in this same list.
    let currentFields = [];
    // Set once a specific format is picked (either because the file only
    // had one to begin with, or the person picked one from dbf-formats
    // below) - included on every subsequent listDatabaseFields request so
    // a re-list (e.g. after fixing a typo) doesn't lose that choice.
    let recordFormat = null;

    function requestFieldList() {
      const file = fileInput.value.trim().toUpperCase();
      if (!file) {
        errorEl.textContent = 'Enter a file name.';
        errorEl.classList.remove('hidden');
        return;
      }
      errorEl.classList.add('hidden');
      formatsEl.classList.add('hidden');
      listEl.classList.add('hidden');
      selectAllRow.classList.add('hidden');
      addBtn.classList.add('hidden');
      statusEl.textContent = 'Listing fields...';
      statusEl.classList.remove('hidden');
      vscode.postMessage({ type: 'listDatabaseFields', library: libraryInput.value.trim().toUpperCase() || null, file: file, recordFormat: recordFormat });
    }

    listBtn.addEventListener('click', () => { recordFormat = null; requestFieldList(); });

    overlay.__onDatabaseFieldsResult = (msg) => {
      statusEl.classList.add('hidden');
      if (msg.error) {
        errorEl.textContent = msg.error;
        errorEl.classList.remove('hidden');
        return;
      }
      // Task L14 follow-up - a multi-format file (a logical file with more
      // than one record format) has its own separate WHFLDO field-order
      // sequence PER format, so fields can't be listed until ONE format is
      // chosen - see fetchDatabaseFileFields' own doc comment in
      // extension.ts. Render each format name as its own clickable row,
      // reusing the same .dbfields-list-row styling the field checkboxes
      // use below, and re-request the list with that format once picked.
      if (msg.formats) {
        formatsEl.innerHTML =
          '<div class="dbfields-status" style="margin:4px 8px;">' + msg.formats.length + ' record formats found - pick one:</div>' +
          msg.formats.map((f) => '<div class="dbfields-list-row" data-format="' + DspfEngine.escapeHtml(f) + '"><span class="fname">' + DspfEngine.escapeHtml(f) + '</span></div>').join('');
        formatsEl.classList.remove('hidden');
        formatsEl.querySelectorAll('[data-format]').forEach((row) => {
          row.addEventListener('click', () => { recordFormat = row.getAttribute('data-format'); requestFieldList(); });
        });
        return;
      }
      currentFields = msg.fields;
      formatsEl.innerHTML = '';
      formatsEl.classList.add('hidden');
      listEl.innerHTML = currentFields.map((f, i) =>
        '<label class="dbfields-list-row"><input type="checkbox" class="dbf-field-cb" data-idx="' + i + '" checked />' +
        '<span class="fname">' + DspfEngine.escapeHtml(f.name) + '</span>' +
        '<span class="fattrs">' + DspfEngine.escapeHtml((f.dataType || 'A') + String(f.length) + (f.decimalPositions != null ? ',' + f.decimalPositions : '')) + '</span>' +
        '<span class="ftext">' + DspfEngine.escapeHtml(f.text) + '</span></label>'
      ).join('');
      listEl.classList.remove('hidden');
      selectAllRow.classList.remove('hidden');
      selectAllCb.checked = true;
      addBtn.classList.remove('hidden');
      addBtn.disabled = currentFields.length === 0;
      if (msg.recordFormat) {
        statusEl.textContent = 'Record format: ' + msg.recordFormat;
        statusEl.classList.remove('hidden');
      }
    };

    selectAllCb.addEventListener('change', () => {
      listEl.querySelectorAll('.dbf-field-cb').forEach((cb) => { cb.checked = selectAllCb.checked; });
    });

    // Task L53: no longer posts addFieldsFromDatabase directly - closes this
    // dialog and hands the checked fields off to the same click-to-place flow
    // "+ Field"/"+ Constant"/"Copy field" already use (see beginDbFieldsPlacement's
    // own doc comment), so the person picks where the batch lands on the screen
    // preview instead of it always landing one row below the record's last field.
    addBtn.addEventListener('click', () => {
      const selected = [];
      listEl.querySelectorAll('.dbf-field-cb').forEach((cb) => {
        if (cb.checked) selected.push(currentFields[parseInt(cb.getAttribute('data-idx'), 10)]);
      });
      if (selected.length === 0) return;
      overlay.remove();
      beginDbFieldsPlacement(libraryInput.value.trim().toUpperCase() || null, fileInput.value.trim().toUpperCase(), selected);
    });
  }

  // Task E4d - the message-ID picker behind every Browse... button in the ERRMSGID / SFLMSGID / MSGID / CHKMSGID
  // panels. It asks the host for the whole message file (listMessageFile), filters it locally and hands back the
  // chosen ID with the file and library typed in the dialog. The reply is routed back by requestId.
  let messagePickerRequestId = 0;
  function showMessagePicker(opts) {
    const existing = document.querySelector('.msgpicker-overlay');
    if (existing) existing.remove();
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay dbfields-overlay msgpicker-overlay';
    overlay.innerHTML =
      '<div class="confirm-dialog dbfields-dialog">' +
      '<div class="dbfields-dialog-title">Pick a message</div>' +
      (defaultMessageFiles.length > 0
        ? '<select id="msgp-default" style="width:100%;margin-bottom:6px;" title="isda.messageFiles"><option value="">Default message files...</option>' +
          defaultMessageFiles.map((f, i) => '<option value="' + i + '">' + DspfEngine.escapeHtml(f.ref) + '</option>').join('') + '</select>'
        : '') +
      (ignoredMessageFiles.length > 0
        ? '<div class="dbfields-status" id="msgp-ignored">Ignored in isda.messageFiles (not a message file name): ' + DspfEngine.escapeHtml(ignoredMessageFiles.join(', ')) + '</div>'
        : '') +
      '<div class="dbfields-row"><input type="text" id="msgp-library" placeholder="Library (optional)" maxlength="10" /><input type="text" id="msgp-file" placeholder="Message file" maxlength="10" /></div>' +
      '<button class="secondary" id="msgp-list-btn" style="width:100%;">List messages</button>' +
      '<input type="text" id="msgp-filter" class="hidden" placeholder="Filter by ID or text" style="width:100%;margin-top:6px;" />' +
      '<div class="dbfields-status hidden" id="msgp-status"></div>' +
      '<div class="dbfields-error hidden" id="msgp-error"></div>' +
      '<div class="dbfields-list hidden" id="msgp-list"></div>' +
      '<div class="confirm-dialog-actions" style="margin-top:12px;"><button class="secondary" id="msgp-cancel">Cancel</button></div></div>';
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
    overlay.querySelector('#msgp-cancel').addEventListener('click', () => overlay.remove());
    const libraryInput = overlay.querySelector('#msgp-library');
    const fileInput = overlay.querySelector('#msgp-file');
    const filterInput = overlay.querySelector('#msgp-filter');
    const statusEl = overlay.querySelector('#msgp-status');
    const errorEl = overlay.querySelector('#msgp-error');
    const listEl = overlay.querySelector('#msgp-list');
    libraryInput.value = String(opts.library || '').toUpperCase();
    fileInput.value = String(opts.msgFile || '').toUpperCase();
    // Task E4f - a panel that names no message file opens the first isda.messageFiles entry.
    if (!fileInput.value.trim() && defaultMessageFiles.length > 0) {
      libraryInput.value = defaultMessageFiles[0].library;
      fileInput.value = defaultMessageFiles[0].name;
    }
    let lastCode = '';
    let messages = [];
    let currentRequest = 0;

    function showError(text) { errorEl.textContent = text; errorEl.classList.remove('hidden'); }
    function renderRows() {
      const needle = filterInput.value.trim().toUpperCase();
      const shown = messages.filter((m) => !needle || m.id.toUpperCase().indexOf(needle) >= 0 || String(m.text || '').toUpperCase().indexOf(needle) >= 0);
      listEl.innerHTML = shown.map((m, i) =>
        '<div class="dbfields-list-row msgp-row" data-id="' + DspfEngine.escapeHtml(m.id) + '"><span class="fname">' + DspfEngine.escapeHtml(m.id) + '</span>' +
        '<span class="fattrs">' + DspfEngine.escapeHtml(m.severity == null ? '' : 'sev ' + m.severity) + '</span>' +
        '<span class="ftext">' + DspfEngine.escapeHtml(m.text || '') + '</span></div>'
      ).join('') || '<div class="dbfields-status" style="margin:4px 8px;">No message matches.</div>';
      listEl.classList.remove('hidden');
      listEl.querySelectorAll('.msgp-row').forEach((row) => {
        row.addEventListener('click', () => {
          const id = row.getAttribute('data-id');
          const library = libraryInput.value.trim().toUpperCase();
          const file = fileInput.value.trim().toUpperCase();
          overlay.remove();
          if (typeof opts.onPick === 'function') opts.onPick(id, library, file);
        });
      });
    }
    filterInput.addEventListener('input', renderRows);

    function requestList() {
      const file = fileInput.value.trim().toUpperCase();
      errorEl.classList.add('hidden');
      listEl.classList.add('hidden');
      filterInput.classList.add('hidden');
      lastCode = '';
      if (!file) { showError('Enter a message file.'); return; }
      currentRequest = ++messagePickerRequestId;
      statusEl.textContent = 'Listing messages...';
      statusEl.classList.remove('hidden');
      vscode.postMessage({ type: 'listMessageFile', requestId: currentRequest, msgf: (libraryInput.value.trim() ? libraryInput.value.trim().toUpperCase() + '/' : '') + file });
    }
    overlay.querySelector('#msgp-list-btn').addEventListener('click', requestList);
    const defaultSelect = overlay.querySelector('#msgp-default');
    if (defaultSelect) {
      defaultSelect.addEventListener('change', () => {
        const f = defaultMessageFiles[Number(defaultSelect.value)];
        if (!f || defaultSelect.value === '') return;
        libraryInput.value = f.library;
        fileInput.value = f.name;
        requestList();
      });
    }
    overlay.__onConnected = () => { if (lastCode === 'not-connected') requestList(); };
    overlay.__onMessageFileList = (msg) => {
      if (msg.requestId !== currentRequest) return;
      statusEl.classList.add('hidden');
      lastCode = msg.ok ? '' : String(msg.code || '');
      if (!msg.ok) {
        showError(msg.code === 'unsupported'
          ? 'Listing a message file is not supported on this IBM i release - type the message ID instead.'
          : msg.code === 'not-connected'
            ? DspfEngine.MESSAGE_NOT_CONNECTED_NOTE + ' You can still type the message ID.'
            : (msg.error || 'Could not list the message file.'));
        return;
      }
      messages = msg.messages || [];
      if (msg.truncated) {
        statusEl.textContent = 'Showing the first ' + messages.length + ' of ' + msg.total + ' messages - filter to narrow.';
        statusEl.classList.remove('hidden');
      }
      filterInput.value = '';
      filterInput.classList.remove('hidden');
      renderRows();
    };
    if (fileInput.value) requestList();
  }

  // E4d - what the panels in webviewClientHelpers.js call for the text line and the Browse button.
  WebviewClientHelpers.setMessageHooks({
    textFor: (id, library, file) => messageTexts[DspfEngine.messageTextKey(id, library ? library + '/' + file : file)],
    fieldValue: (name) => {
      const recordName = recordSelect.value || (model.records[0] && model.records[0].name);
      const v = IndicatorSim.getValue(fieldValues, 'messageData', DspfEngine.messageDataKey(recordName, name));
      return v == null ? '' : v;
    },
    setFieldValue: (name, value) => {
      const recordName = recordSelect.value || (model.records[0] && model.records[0].name);
      setFieldValue('messageData', DspfEngine.messageDataKey(recordName, name), value);
    },
    pick: showMessagePicker,
  });

  screenOutput.addEventListener('click', (e) => {
    if (!placementMode) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    const screenEl = screenOutput.querySelector('.dspf-screen');
    if (!screenEl) return;
    const { rect, colWidth, rowHeight } = gridMetrics();
    const col = Math.max(1, Math.round((e.clientX - rect.left) / colWidth) + 1);
    const line = Math.max(1, Math.round((e.clientY - rect.top) / rowHeight) + 1);
    if (sourceKind === 'sfgr') {
      // E11h2: a click drops a ready-made field or constant at that place; the panel edits it afterwards
      const kind = placementMode;
      placementMode = null;
      placeFieldBtn.classList.remove('active');
      placeConstantBtn.classList.remove('active');
      placementHint.classList.add('hidden');
      screenEl.classList.remove('placing');
      if (kind === 'FIELD' || kind === 'CONSTANT') sfgrPlaceEntry(kind, line, col);
      return;
    }
    // Task P3 - unlike +Field/+Constant/Copy, a window template has nothing
    // left to ask once its position is known (no name/length/type entry -
    // see commitWindowPlacement's own doc comment), so this commits straight
    // away instead of routing through pendingPlacement/renderPlacementProps
    // the way every other click-to-place kind still does.
    if (placementMode === 'WINDOW') {
      placementMode = null;
      if (fabWindowBtn) fabWindowBtn.classList.remove('active');
      placementHint.classList.add('hidden');
      commitWindowPlacement(line, col);
      return;
    }
    pendingPlacement = { kind: placementMode, line: line, column: col };
    placementMode = null;
    placeFieldBtn.classList.remove('active');
    placeConstantBtn.classList.remove('active');
    placementHint.classList.add('hidden');
    render();
  }, true);

  // Task P3 (LIMITATIONS-PLAN.md's P series) - the toolbox's "Window" tool:
  // arm placement mode via fabWindowBtn (wired in the P1 IIFE below), then
  // one click on the canvas drops a ready-made window record immediately.
  // Reuses WebviewClientHelpers.placeRecordTemplate (Task P2) - the shared
  // one-record-as-one-unit primitive - rather than a bespoke insert, so this
  // is this primitive's first real exercise (per P2's own LIMITATIONS-PLAN.md
  // row) and is proven against the exact same insertTypedRecord path the "+
  // Add record" wizard's own WINDOW record type already uses.
  //
  // Auto-names via nextWindowRecordName (WDW1, WDW2, ...) rather than
  // DspfWriter.nextAvailableRecordName - that helper is built for COPYING an
  // EXISTING record, where the copy's own un-suffixed name is already taken
  // by the original, so its numbering always starts at 2; a brand-new
  // record has no such collision to skip past, and "WDW1, WDW2, ..." (not
  // "WDW2, WDW3, ...") is what this task's own LIMITATIONS-PLAN.md row
  // promises.
  //
  // WDWTITLE gets a placeholder title via DspfWriter.setWindowTitleText (the
  // same auto-quote/escape helper the record properties panel's own "Change
  // Window Title" field already uses - see commitRecordEdit's
  // p-window-title handler) rather than hand-building the quoted parameter
  // string here, so quoting/escaping has exactly one implementation.
  // Geometry is "line col 10 40" - the same default height/width the "+ Add
  // record" wizard's own WINDOW type falls back to when no "inherit
  // geometry from" record is picked (see buildTypedRecordPlan in
  // webviewClientHelpers.js) - only line/col come from the click, matching
  // that same wizard's own precedent rather than inventing a new default.
  function nextWindowRecordName() {
    const used = {};
    model.records.forEach((r) => { if (r.name) used[r.name.toUpperCase()] = true; });
    let n = 1;
    while (used['WDW' + n]) n++;
    return 'WDW' + n;
  }

  function commitWindowPlacement(line, col) {
    const name = nextWindowRecordName();
    const keywords = DspfWriter.setWindowTitleText(
      [{ name: 'WINDOW', parameters: line + ' ' + col + ' 10 40', conditions: [], raw: '', sourceLines: [] }],
      'New window'
    );
    commitSourceChange(
      (lines) => {
        const result = WebviewClientHelpers.placeRecordTemplate(
          DspfWriter,
          model,
          lines,
          { mainRecord: { name: name, keywords: keywords }, dependent: null, extraFields: [] },
          { line: line, column: col },
          (sourceText) => parseSource(sourceText)
        );
        return result.lines;
      },
      () => {
        clearSelection();
        selectedHelpSourceLine = null;
        showFileProps = false;
      }
    );
    // Same post-commit "select what was just created" pattern newRecordBtn's
    // own handler uses above - has to happen AFTER commitSourceChange()
    // returns, once its render() has actually created the <option>.
    if (model.records.some((r) => r.name === name)) {
      recordSelect.value = name;
      render();
    }
  }

  // Task P4 (LIMITATIONS-PLAN.md's P series) - the toolbox's "Menu" tool:
  // drops a ready-made PULLDOWN record. Deliberately does NOT arm a
  // placement mode or wait for a canvas click the way Window (P3) does -
  // a PULLDOWN record carries no WINDOW keyword and has no line/col/size
  // of its own in real DDS (see buildTypedRecordPlan's own type === 'PULDWN'
  // case in webviewClientHelpers.js, which the "+ Add record"
  // wizard already relies on: mainKeywords: [kw('PULLDOWN', '')],
  // dependent: null, extraFields: [], no geometry anywhere in it) - a
  // choice field elsewhere is what actually invokes it, at THAT field's
  // own position, not the pulldown record's. Forcing a canvas click that
  // would then go completely unused (placeRecordTemplate's own anchor
  // parameter is only ever read when an extraField supplies an offset -
  // see its own doc comment - and this template has no extraFields at
  // all) would just be motion for its own sake, not a real placement
  // step, so the fab item commits immediately on click instead.
  //
  // Auto-names via a small dedicated nextPulldownRecordName (PDN1, PDN2,
  // ...) for the exact same reason nextWindowRecordName exists rather
  // than reusing DspfWriter.nextAvailableRecordName above - that helper
  // numbers a COPY of an EXISTING record (so it always starts at 2, past
  // the original's own un-suffixed name); a brand-new record has nothing
  // to skip past. "PDN" (not "PULDWN" or "MENU") matches this codebase's
  // own internal record-type code for a pull-down (type === 'PULDWN'
  // above, and 'PDNSFL' for its SFL-family companion) rather than
  // inventing a second abbreviation for the same concept.
  function nextPulldownRecordName() {
    const used = {};
    model.records.forEach((r) => { if (r.name) used[r.name.toUpperCase()] = true; });
    let n = 1;
    while (used['PDN' + n]) n++;
    return 'PDN' + n;
  }

  function commitMenuPulldownPlacement() {
    const name = nextPulldownRecordName();
    commitSourceChange(
      (lines) => {
        const result = WebviewClientHelpers.placeRecordTemplate(
          DspfWriter,
          model,
          lines,
          { mainRecord: { name: name, keywords: [{ name: 'PULLDOWN', parameters: '', conditions: [], raw: '', sourceLines: [] }] }, dependent: null, extraFields: [] },
          // anchor is unused (no extraFields with an offset - see this
          // function's own doc comment above), but placeRecordTemplate's
          // signature still expects one; { line: 1, column: 1 } is a
          // harmless placeholder, never read.
          { line: 1, column: 1 },
          (sourceText) => parseSource(sourceText)
        );
        return result.lines;
      },
      () => {
        clearSelection();
        selectedHelpSourceLine = null;
        showFileProps = false;
      }
    );
    if (model.records.some((r) => r.name === name)) {
      recordSelect.value = name;
      render();
    }
  }

  /** Indicators relevant to the CURRENTLY PREVIEWED context only - the primary
   *  record, plus (only when THAT primary record is the one actually drawing
   *  the other side of a subfile pairing on screen) the other side's own
   *  indicators too, plus the active pulldown's record if one is open.
   *  Previously this collected indicators from every record in the whole
   *  file, which buried the handful actually relevant to what's on screen
   *  under everything else in the file.
   *
   *  A subfile pairing is asymmetric: previewing SFLCTL draws the paired
   *  SFL record's fields too (see resolveSubfilePreview's repeated preview
   *  rows), so an indicator that ONLY conditions a field on the SFL side is
   *  still directly relevant while looking at SFLCTL - toggling it visibly
   *  changes what's on screen, so it needs to be toggleable from here.
   *  Previewing the SFL record on its own, though, never draws the SFLCTL
   *  record's own fields at all (resolveSubfilePreview only ever produces
   *  output for the SFLCTL side - see its own doc comment), so an
   *  indicator that only conditions something on the SFLCTL side has NO
   *  visible effect on an SFL-alone preview. Merging it in anyway (the old
   *  behavior) showed indicators here that did nothing when toggled from
   *  this screen, and mixed one record format's indicators into another's
   *  list, which is what this now avoids. */
  function indicatorsForContext(recordName) {
    // The scoping rules above live in IndicatorSim.contextIndicators (E3b), where they are unit-tested without a page.
    return IndicatorSim.contextIndicators(model, recordName, activePulldown && activePulldown.pulldownRecord);
  }

  // Task P5d - Record select duplicated into the pinned toolbar
  // (#toolbarRecordSelect), unlike P5b's Save/Compile buttons which are
  // genuinely independent one-line postMessage triggers: recordSelect's
  // VALUE is read/written from well over a dozen places throughout this
  // file (every "select what was just created" pattern P3/P4/newRecordBtn/
  // etc. already use), so re-deriving or wrapping every one of those call
  // sites would be exactly the kind of drift-prone duplication this
  // codebase avoids everywhere else. Instead, recordSelect stays the ONE
  // authoritative element - every existing call site keeps targeting it,
  // completely unchanged - and this wrapper (already called on every
  // render(), see below) is the SINGLE place that copies its resulting
  // value onto the toolbar duplicate, right after rebuilding its own
  // <option> list the same way. Selecting FROM the toolbar duplicate
  // forwards to recordSelect's own real 'change' listener rather than
  // re-implementing its handler - see the toolbarRecordSelect wiring
  // below - so there is exactly one behavior, just two visible copies of
  // the control (kept in sync here), matching classic UI's own
  // requirement to keep recordSelect fully usable from the aside even
  // though the toolbar itself is invisible under classic.
  function rebuildRecordSelect() {
    const value = WebviewClientHelpers.rebuildRecordSelect(recordSelect, model.records, compileIndex.byRecord);
    if (toolbarRecordSelect) {
      WebviewClientHelpers.rebuildRecordSelect(toolbarRecordSelect, model.records, compileIndex.byRecord);
      toolbarRecordSelect.value = value;
    }
  }

  // Task P5f - keeps the toolbar's "Screen Design · N records" title line
  // current; called from render() alongside rebuildRecordSelect() above,
  // the other function that already reacts to model.records changing.
  function updateToolbarTitle() {
    if (!toolbarTitle) return;
    const count = model.records.length;
    toolbarTitle.textContent = 'Screen Design \u00b7 ' + count + (count === 1 ? ' record' : ' records');
  }

  /**
   * Syncs the "+ Add record" record-TYPE picker's dependent-record
   * controls to the currently-selected type and the LIVE model: the
   * SFLCTL-name text row for SFL-family types (WebviewClientHelpers.
   * isSflFamilyRecordType), and the "inherit geometry from" dropdown for
   * WINDOW/WDWSFL (see WebviewClientHelpers.recordTypeDependentInfo's own
   * doc comment for what qualifies as a geometry candidate). Re-run on
   * every type change and every render() - a record created via the raw
   * Keywords tab could add/remove a WINDOW keyword that changes which
   * records qualify as geometry candidates, same "always rebuild off the
   * live model" spirit as rebuildRecordSelect.
   */
  function rebuildNewRecordDepOptions() {
    const type = newRecordType.value;
    const isSflFamily = WebviewClientHelpers.isSflFamilyRecordType(type);
    newRecordSflctlRow.classList.toggle('hidden', !isSflFamily);
    if (isSflFamily) {
      newRecordSflctlLabel.textContent = type === 'SFLMSG'
        ? 'Message subfile control (SFLCTL) record name'
        : 'Subfile control (SFLCTL) record name';
    }

    const win = WebviewClientHelpers.recordTypeDependentInfo(type, model.records);
    if (!win) {
      newRecordWindowRow.classList.add('hidden');
      newRecordWindowSelect.innerHTML = '';
    } else {
      newRecordWindowRow.classList.remove('hidden');
      const prevWin = newRecordWindowSelect.value;
      const winOptionsHtml = win.candidates.map((n) => '<option value="' + n + '">' + n + '</option>').join('');
      newRecordWindowSelect.innerHTML = '<option value="">(new geometry)</option>' + winOptionsHtml;
      if (win.candidates.some((n) => n === prevWin)) newRecordWindowSelect.value = prevWin;
    }

    newRecordSflmsgRow.classList.toggle('hidden', type !== 'SFLMSG');
  }

  newRecordType.addEventListener('change', rebuildNewRecordDepOptions);
  rebuildNewRecordDepOptions(); // initial sync for the default type (RECORD)

  /**
   * Shows/populates the screen-size picker only when the file actually
   * declares more than one DSPSIZ size (the common case is one, where the
   * picker stays hidden and selectedSizeIndex is just always 0). Preserves
   * the current selection across re-renders where possible, same pattern as
   * rebuildRecordSelect.
   *
   * Task P5d - toolbarSizeSelect/toolbarSizeSelectRow are duplicated the
   * same way rebuildRecordSelect duplicates onto toolbarRecordSelect above -
   * sizeSelect stays the one authoritative element (selectedSizeIndex is
   * only ever read from it), this function is the single place both
   * copies get rebuilt from, and toolbarSizeSelect's own 'change' forwards
   * to sizeSelect's real listener rather than re-implementing it (see the
   * wiring below).
   */
  function rebuildSizeSelect() {
    const sizes = DspfEngine.availableScreenSizes(model);
    if (sizes.length <= 1) {
      sizeSelectRow.classList.add('hidden');
      if (toolbarSizeSelectRow) toolbarSizeSelectRow.classList.add('hidden');
      selectedSizeIndex = 0;
      return;
    }
    sizeSelectRow.classList.remove('hidden');
    if (toolbarSizeSelectRow) toolbarSizeSelectRow.classList.remove('hidden');
    if (selectedSizeIndex >= sizes.length) selectedSizeIndex = 0;
    sizeSelect.innerHTML = '';
    if (toolbarSizeSelect) toolbarSizeSelect.innerHTML = '';
    sizes.forEach((s, i) => {
      const label = s.lines + ' x ' + s.columns + (s.name ? ' (' + s.name + ')' : '');
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = label;
      sizeSelect.appendChild(opt);
      if (toolbarSizeSelect) {
        const toolbarOpt = document.createElement('option');
        toolbarOpt.value = String(i);
        toolbarOpt.textContent = label;
        toolbarSizeSelect.appendChild(toolbarOpt);
      }
    });
    sizeSelect.value = String(selectedSizeIndex);
    if (toolbarSizeSelect) toolbarSizeSelect.value = String(selectedSizeIndex);
  }

  /**
   * Checks the CURRENT record against every declared DSPSIZ size (not just
   * the one being viewed) and shows a warning banner if any field's
   * position exceeds one of the sizes it's actually active for. Real DDS:
   * a field position is absolute and shared across every size unless it's
   * explicitly display-size-conditioned, so a layout that looks fine at
   * the size you're currently viewing can still fail to compile (or render
   * wrong) for the OTHER declared size - this is the only way to surface
   * that without switching the picker back and forth and eyeballing it.
   * No-op (and stays hidden) for a file that only declares one size.
   */
  function updateSizeBoundsWarning(recordName) {
    const problems = DspfEngine.validateSizeBounds(model, recordName, active);
    if (problems.length === 0) {
      sizeBoundsWarning.classList.add('hidden');
      sizeBoundsWarning.textContent = '';
      return;
    }
    sizeBoundsWarning.classList.remove('hidden');
    const lines = problems.map((p) => '\\u2022 ' + p.message);
    sizeBoundsWarning.textContent =
      problems.length + (problems.length === 1 ? ' field position ' : ' field positions ') +
      "won't fit every declared screen size:\\n" + lines.join('\\n');
  }

  /**
   * Suggestion A - real DDS silently drops a field that overlaps another
   * one already claiming the same screen cells (see resolveScreen's own
   * "Position-sequence overlap resolution" comment in dspfEngine.js) -
   * dragging or placing a field on top of another has always just made it
   * mysteriously vanish from the preview with no explanation. The 'screen'
   * argument is the SAME already-resolved object render() just built (its
   * new 'overlaps' array, populated by that same resolution pass - not a
   * second resolve call), so this never disagrees with what's actually
   * shown. Pass null to hide it (error/no-record-formats states, where
   * there's no resolved screen to check).
   */
  function updateOverlapWarning(screen) {
    const overlaps = (screen && screen.overlaps) || [];
    // Task P9 - subfile fields that use the columns SFLEND(*SCRBAR) reserves.
    const sbCollisions = (screen && screen.subfilePreview && screen.subfilePreview.scrollbar && screen.subfilePreview.scrollbar.collisions) || [];
    if (overlaps.length === 0 && sbCollisions.length === 0) {
      overlapWarning.classList.add('hidden');
      overlapWarning.textContent = '';
      return;
    }
    overlapWarning.classList.remove('hidden');
    if (overlaps.length === 0) {
      overlapWarning.textContent = sbCollisions.length + (sbCollisions.length === 1 ? ' subfile field conflicts' : ' subfile fields conflict') +
        ' with the scroll bar (SFLEND(*SCRBAR) reserves those columns on every subfile line; no subfile field may use them or span more than one line):\\n' +
        sbCollisions.map((c) => '\\u2022 ' + c.field + ' (line ' + c.line + ', col ' + c.column + ') ' + c.reason + '.').join('\\n');
      return;
    }
    const lines = overlaps.map((o) => '\\u2022 ' + o.field + ' (line ' + o.line + ', col ' + o.column + ') is hidden behind ' + o.blockedBy + ' - they occupy the same screen cells.');
    overlapWarning.textContent =
      overlaps.length + (overlaps.length === 1 ? ' field is' : ' fields are') +
      " hidden by overlapping another field (DDS shows only the first one placed):\\n" + lines.join('\\n') +
      (sbCollisions.length ? '\\n\\n' + sbCollisions.length + ' subfile field(s) conflict with the SFLEND(*SCRBAR) scroll bar:\\n' +
        sbCollisions.map((c) => '\\u2022 ' + c.field + ' (line ' + c.line + ', col ' + c.column + ') ' + c.reason + '.').join('\\n') : '');
  }

  function rebuildIndicatorList(recordName) {
    rebuildSimulatorPanel(recordName);
  }

  // Tasks E3b / E3c / E3f - the indicator simulator panel, built into BOTH the aside's #indicatorList and the pinned
  // toolbar's #toolbarIndicatorList (P5g: one function, two visible copies). Each copy has: the scope / show-all
  // controls, the indicator checkboxes (labelled from INDTXT), the scenario row and the stored-values editor. Every
  // control mutates the shared state and calls render(), so the two copies are rebuilt identically each time.
  function escapeSimHtml(text) {
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function indicatorEntriesFor(recordName) {
    return IndicatorSim.indicatorEntries(model, recordName, {
      scope: indicatorScope,
      showAll: indicatorShowAll,
      active: active,
      activePulldownRecord: activePulldown && activePulldown.pulldownRecord
    });
  }

  function rebuildSimulatorPanel(recordName) {
    const entries = indicatorEntriesFor(recordName);
    [indicatorList, toolbarIndicatorList].forEach((container) => {
      if (!container) return;
      container.innerHTML = '';

      const controls = document.createElement('div');
      controls.className = 'sim-controls';
      controls.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:4px;font-size:11px;';
      controls.innerHTML =
        '<select class="sim-scope" title="Which indicators to list"><option value="screen">This screen</option><option value="file">Whole file</option></select>' +
        '<label class="compare-toggle" style="margin:0;"><input type="checkbox" class="sim-showall" /> Show all 99</label>';
      controls.querySelector('.sim-scope').value = indicatorScope;
      controls.querySelector('.sim-showall').checked = indicatorShowAll;
      controls.querySelector('.sim-scope').addEventListener('change', (e) => { indicatorScope = e.target.value === 'file' ? 'file' : 'screen'; render(); });
      controls.querySelector('.sim-showall').addEventListener('change', (e) => { indicatorShowAll = !!e.target.checked; render(); });
      container.appendChild(controls);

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
          render();
        });
        list.appendChild(label);
      });
      container.appendChild(list);

      const cursorEditor = buildCursorLocationEditor(recordName);
      if (cursorEditor) container.appendChild(cursorEditor);
      const messageEditor = buildMessageValuesEditor(recordName);
      if (messageEditor) container.appendChild(messageEditor);
      container.appendChild(buildScenarioRow());
      const valuesEditor = buildStoredValuesEditor();
      if (valuesEditor) container.appendChild(valuesEditor);
    });
  }

  // Task E3k - the CSRLOC editor: for a previewed record that names cursor location fields, one number box per field
  // (line and position, 0 - 999 like the 3-byte zoned field). A box left empty removes the stored value. Stored in the
  // E3f 'cursorLocation' namespace, never written to the DDS source; the preview draws the cursor once both are set
  // and on the screen. Shown for the record being previewed only (the keyword is invalid on SFL / USRDFN records).
  function cursorLocationFieldNames(recordName) {
    const record = model.records.find((r) => r.name === recordName);
    if (!record) return [];
    const kws = record.keywords || [];
    if (kws.some((k) => k.name === 'SFL' || k.name === 'USRDFN')) return [];
    const names = [];
    kws.filter((k) => k.name === 'CSRLOC').forEach((k) => {
      const f = DspfEngine.cursorLocationFields(k.parameters);
      if (f) [f.lineField, f.posField].forEach((n) => { if (names.indexOf(n) === -1) names.push(n); });
    });
    return names;
  }

  function buildCursorLocationEditor(recordName) {
    const names = cursorLocationFieldNames(recordName);
    if (names.length === 0) return null;
    const box = document.createElement('div');
    box.className = 'sim-cursor';
    box.style.cssText = 'margin-top:8px;font-size:11px;';
    box.innerHTML = '<div class="section-label">Cursor (CSRLOC)</div>';
    names.forEach((name) => {
      const key = DspfEngine.cursorLocationKey(recordName, name);
      const stored = IndicatorSim.getValue(fieldValues, 'cursorLocation', key);
      const line = document.createElement('label');
      line.style.cssText = 'display:flex;align-items:center;gap:8px;padding:2px 0;';
      line.innerHTML = '<span style="flex:1;">' + escapeSimHtml(name) + '</span>' +
        '<input type="number" class="sim-cursor-input" data-key="' + escapeSimHtml(key) + '" min="0" max="999" step="1" style="width:70px;" placeholder="not set" value="' + (stored == null ? '' : stored) + '" />';
      line.querySelector('input').addEventListener('change', (e) => {
        const text = String(e.target.value).trim();
        setFieldValue('cursorLocation', key, text === '' ? null : text);
      });
      box.appendChild(line);
    });
    return box;
  }

  // Task E4c - the message values editor: for a previewed record whose message keywords name program fields, one text
  // box per field: the msg-data field of an ERRMSGID / SFLMSGID (values for &1, &2 ... separated by |) and the
  // message-id / file fields of a MSGID. A box left empty removes the stored value. Stored in the E3f 'messageData'
  // namespace, never written to the DDS source.
  function buildMessageValuesEditor(recordName) {
    const record = model.records.find((r) => r.name === recordName);
    const fields = DspfEngine.messageDataFields(record);
    if (fields.length === 0) return null;
    const box = document.createElement('div');
    box.className = 'sim-messages';
    box.style.cssText = 'margin-top:8px;font-size:11px;';
    box.innerHTML = '<div class="section-label">Message values</div>';
    fields.forEach((f) => {
      const key = DspfEngine.messageDataKey(recordName, f.name);
      const stored = IndicatorSim.getValue(fieldValues, 'messageData', key);
      const line = document.createElement('label');
      line.style.cssText = 'display:block;padding:2px 0;';
      line.title = f.keyword + ' - ' + f.hint;
      line.innerHTML = '<div>' + escapeSimHtml(f.name) + ' <span class="hint-small">' + escapeSimHtml(f.keyword + ': ' + f.hint) + '</span></div>' +
        '<input type="text" class="sim-message-input" data-key="' + escapeSimHtml(key) + '" maxlength="256" style="width:100%;" placeholder="not set" />';
      const input = line.querySelector('input');
      input.value = stored == null ? '' : stored;
      input.addEventListener('change', (e) => {
        const text = String(e.target.value);
        setFieldValue('messageData', key, text.trim() === '' ? null : text);
      });
      box.appendChild(line);
    });
    return box;
  }

  // Task E3c - scenarios: choosing one turns exactly its indicators ON (and every other OFF); Save stores the
  // indicators that are ON now under the typed name (an existing name is overwritten); Rename and Delete act on the
  // chosen one. Kept per file in workspaceState; the DDS source is never written.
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
      render();
    });
    row.querySelector('.sim-scn-save').addEventListener('click', () => {
      const name = nameInput.value || select.value;
      const result = IndicatorSim.saveScenario(scenarios, name, Array.from(active));
      if (!result.ok) { simulatorMessage = result.error; render(); return; }
      scenarios = result.scenarios;
      selectedScenarioName = IndicatorSim.findScenario(scenarios, name).name;
      simulatorMessage = '';
      persistSimulatorState();
      render();
    });
    row.querySelector('.sim-scn-rename').addEventListener('click', () => {
      const result = IndicatorSim.renameScenario(scenarios, select.value, nameInput.value);
      if (!result.ok) { simulatorMessage = result.error; render(); return; }
      scenarios = result.scenarios;
      selectedScenarioName = IndicatorSim.findScenario(scenarios, nameInput.value).name;
      simulatorMessage = '';
      persistSimulatorState();
      render();
    });
    row.querySelector('.sim-scn-delete').addEventListener('click', () => {
      const name = select.value;
      showConfirmDialog('Delete scenario "' + name + '"?', 'The saved indicator set is removed for this file. The DDS source is not affected.', 'Delete', () => {
        const result = IndicatorSim.deleteScenario(scenarios, name);
        if (result.ok) { scenarios = result.scenarios; selectedScenarioName = ''; persistSimulatorState(); }
        simulatorMessage = result.ok ? '' : result.error;
        render();
      });
    });
    return row;
  }

  // Task E3f - the values the program sets at run time, as stored for this file: one row per value with a remove
  // button, and a "Clear all". The per-field editors (for now the CHCCTL / SFLCHCCTL control value, E10f) write
  // here; this list is how a stored value is found again and removed.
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
      render();
    });
    box.appendChild(clear);
    return box;
  }

  /** Read-only comparison mode: preview several record formats together, purely
   *  for visual reference. No click/drag/select wiring at all - editing an
   *  arbitrary combination of independently-defined records is ambiguous (which
   *  record does an edit belong to?), so this mode deliberately doesn't support it;
   *  switch back to single-record mode to make an actual edit. */
  // Rebuilds the checkbox list of "other" records available as a dimmed
  // backdrop - every record EXCEPT whichever one is currently being edited,
  // since that one is already shown normally (full opacity, interactive) as
  // the primary layer; showing it a second time, dimmed, behind itself
  // would be redundant. Rebuilt on every render (not just when compareMode
  // is on) so the list is already current the moment the user checks the
  // toggle, and so switching records updates which ones are offered without
  // needing its own special-case. Task P5g - builds into BOTH the aside's
  // #compareRecordList and the toolbar's #toolbarCompareRecordList, same
  // "one function, two visible copies, both mutate the same Set directly"
  // reasoning as rebuildSimulatorPanel above.
  function renderCompareRecordList(currentRecordName) {
    [compareRecordList, toolbarCompareRecordList].forEach((container) => {
      if (!container) return;
      const prevScroll = container.scrollTop;
      container.innerHTML = '';
      // Task P14 - stack position (1 = bottom) of each checked record, in the order it
      // was checked (Set insertion order); the current record always sits above them all.
      const stackOrder = Array.from(compareSelectedRecords).filter((n) => n !== currentRecordName && model.records.some((x) => x.name === n));
      model.records.filter((r) => r.name !== currentRecordName).forEach((r) => {
        const row = document.createElement('label');
        row.className = 'compare-record-row';
        const pos = stackOrder.indexOf(r.name);
        if (pos >= 0) row.setAttribute('data-order', String(pos + 1));
        row.innerHTML = '<input type="checkbox" ' + (compareSelectedRecords.has(r.name) ? 'checked' : '') + ' /> ' + r.name;
        row.querySelector('input').addEventListener('change', (e) => {
          if (e.target.checked) compareSelectedRecords.add(r.name); else compareSelectedRecords.delete(r.name);
          render();
        });
        container.appendChild(row);
      });
      container.scrollTop = prevScroll;
    });
  }

  // Renders every OTHER checked record as a single dimmed, non-interactive
  // backdrop layer sitting visually BEHIND the primary (editable) screen -
  // true overlay compare, not the old read-only side-by-side multi-select.
  // Reuses resolveMultiScreen (already merges several records' fields into
  // one screen, tagging each with sourceRecord) purely as a convenient way
  // to combine multiple backdrop records into one rendered layer; nothing
  // about it is read-only-mode-specific. Appended AFTER the primary's own
  // .dspf-screen in the DOM (not prepended) so every existing
  // screenOutput.querySelector('.dspf-screen') call elsewhere keeps
  // finding the PRIMARY one first, as it always did - the backdrop's own
  // stacking is purely a CSS z-index/opacity concern (see
  // .dspf-screen-backdrop-layer), not a DOM-order one.
  // Ruler overlay (Task L11) - purely derived from whichever screen was just
  // resolved (screen.lines/screen.columns), independent of DspfWriter/model;
  // called after every place render()/renderFullOverlay() sets screenOutput's
  // content, and again directly from the toggle's own listener (no need to
  // re-resolve the screen just to flip visibility). No-op (hides) when there's
  // no screen to measure against - the error/no-records early-return paths.
  function updateRuler(screen) {
    const show = rulerEnabled && screen && !screen.error;
    rulerCorner.classList.toggle('hidden', !show);
    rulerCols.classList.toggle('hidden', !show);
    rulerRows.classList.toggle('hidden', !show);
    if (!show) return;
    rulerCols.innerHTML = DspfEngine.renderRulerColumnsHtml(screen.columns);
    rulerRows.innerHTML = DspfEngine.renderRulerRowsHtml(screen.lines);
  }

  function renderCompareBackdrop(currentRecordName) {
    if (!compareMode) return;
    const others = Array.from(compareSelectedRecords).filter(
      (name) => name !== currentRecordName && model.records.some((r) => r.name === name)
    );
    if (others.length === 0) return;
    syncStoredValuesIntoModel();
    // E8e: the current record's own window holds the first placeholder slot when it is still on the placeholder, so
    // the backdrop's placeholder windows stagger away from it instead of landing exactly on top of it.
    const primaryOnPlaceholder = !!(lastScreen && lastScreen.window && lastScreen.window.positionIsDefault);
    const backdropScreen = DspfEngine.resolveMultiScreen(model, others, active, selectedSizeIndex, { placeholderSlotsUsed: primaryOnPlaceholder ? 1 : 0 });
    // Task P14 - the primary (current) record sits above the backdrop layer, so its
    // fields must overwrite the dimmed cells beneath them rather than let them show through.
    const primaryEl = screenOutput.querySelector('.dspf-screen');
    if (primaryEl) primaryEl.classList.add('dspf-stacked');
    screenOutput.insertAdjacentHTML(
      'beforeend',
      '<div class="dspf-screen-backdrop-layer" title="Dimmed reference: ' + others.join(', ') + '">' + DspfEngine.renderScreenHtml(backdropScreen) + '</div>'
    );
    // Deliberately no event wiring on anything inside this layer - it's a
    // read-only visual reference, not a second editable surface; the CSS's
    // own pointer-events:none on the wrapper backs this up too.
  }

  // Full overlay compare (the older, pre-dimmed-backdrop behavior - see
  // compareFullOverlay's own doc comment above): every checked record PLUS
  // whichever is currently selected in the dropdown, combined via
  // resolveMultiScreen and rendered as the ONLY content of screenOutput -
  // no primary/backdrop distinction, no dimming, and (matching the
  // original's own design) no click/drag/select wiring at all: editing an
  // arbitrary combination of independently-defined records is ambiguous
  // (which record would an edit belong to?), so render() returns right
  // after this rather than falling through to the interactivity wiring
  // block below, the same way it already does for the empty "no record
  // formats found" case.
  function renderFullOverlay(recordName) {
    // Task P14 - checked records bottom-to-top in the order they were checked, the
    // current record LAST so it is drawn on top (resolveMultiScreen stacks in list order).
    const included = Array.from(compareSelectedRecords).filter((n) => n !== recordName && model.records.some((r) => r.name === n)).concat([recordName]);
    fkeyLegendEl.innerHTML = '';
    syncStoredValuesIntoModel();
    // E3l - the records are written in this order, so OVERLAY / ERASE / ERASEINP act on the ones before them.
    const screen = DspfEngine.resolveMultiScreen(model, included, active, selectedSizeIndex, { writeSequence: true });
    lastScreen = screen;
    mainHint.classList.add('hint-readonly');
    mainHint.textContent = included.length > 1
      ? 'Stacked bottom to top: ' + included.join(' > ') + ' (' + recordName + ' on top; a later record overwrites the cells under it). Read-only - switch off "Full overlay" or "Compare" to edit again.'
      : 'Check another record above to overlay it here at full brightness, read-only.';
    // E3l - say what a later write removed, so a record that is missing is never a mystery.
    if (screen.writeEffects && screen.writeEffects.length) {
      mainHint.textContent += ' ' + screen.writeEffects.map((e) => e.record + ' ' + e.effect + (e.effect === 'ERASEINP' ? ' erases input fields of ' : ' removes ') + e.records.join(', ') + '.').join(' ');
    }
    screenOutput.innerHTML = DspfEngine.renderScreenHtml(screen);
    updateRuler(screen);
    clearSelection();
    selectedHelpSourceLine = null;
    showFileProps = false;
    propsBreadcrumb.innerHTML = '';
    propsBody.innerHTML = '<div class="empty-state">Full overlay compare is read-only - nothing here is editable while it is on.</div>';
  }

  // The stored run-time values (E3f) and the message texts (E4c) the engine reads off the model.
  function syncStoredValuesIntoModel() {
    model.choicePreviewStates = IndicatorSim.namespaceValues(fieldValues, 'choiceControl');
    model.cursorLocationValues = IndicatorSim.namespaceValues(fieldValues, 'cursorLocation');
    model.windowStartValues = IndicatorSim.namespaceValues(fieldValues, 'windowStart');
    model.messageDataValues = IndicatorSim.namespaceValues(fieldValues, 'messageData');
    model.messageTexts = messageTexts;
  }

  // Task E4c - asks the extension host for the text of every message the file's keywords name that has not been
  // asked yet. The answer comes back as a 'messageTexts' message, which re-renders.
  function requestMessageTexts() {
    if (!vscode || typeof vscode.postMessage !== 'function') return;
    const fresh = DspfEngine.messageReferences(model).filter((r) => !messageTextsAsked.has(r.key));
    if (fresh.length === 0) return;
    fresh.forEach((r) => messageTextsAsked.add(r.key));
    vscode.postMessage({ type: 'requestMessageTexts', refs: fresh });
  }

  function render() {
    syncStoredValuesIntoModel();
    requestMessageTexts();
    model.resolvedReferences = resolvedReferences;
    hideCrosshair();
    clearCanvasMessage();
    compileIndex = WebviewClientHelpers.indexCompileMessages(model, compileMessages);
    renderCompilePanel();
    mainHint.classList.remove('hint-readonly');
    mainHint.textContent = 'Click a field to select it. Drag to move. Changes are written straight back into the open document.';

    rebuildRecordSelect();
    updateToolbarTitle();
    rebuildSizeSelect();
    rebuildNewRecordDepOptions();

    const recordName = recordSelect.value || (model.records[0] && model.records[0].name);
    if (!recordName) { indicatorList.innerHTML = ''; if (toolbarIndicatorList) toolbarIndicatorList.innerHTML = ''; fkeyLegendEl.innerHTML = ''; screenOutput.innerHTML = '<div class="empty-state">No record formats found.</div>'; updateRuler(null); updateOverlapWarning(null); renderProps(null); return; }
    recordSelect.value = recordName;
    rebuildIndicatorList(recordName);
    updateSizeBoundsWarning(recordName);
    renderCompareRecordList(recordName);
    // Task P5g - covers every render() exit path below (full-overlay
    // return, screen.error return, and the normal path) for the toggles
    // whose state doesn't depend on screen at all; the normal path also
    // calls this again below, once previewRowsRow/previewRowsToggle's own
    // screen-dependent final state is known - syncViewToggles() is
    // idempotent, so calling it twice on that path is harmless.
    syncViewToggles();

    if (compareMode && compareFullOverlay) {
      renderFullOverlay(recordName);
      return;
    }

    const currentRecord = model.records.find((r) => r.name === recordName);
    fkeyLegendEl.innerHTML = WebviewClientHelpers.functionKeyLegendHtml(DspfEngine.resolveFunctionKeyLegend(model, currentRecord, active, (DspfEngine.availableScreenSizes(model)[selectedSizeIndex] || {}).name || null));

    syncStoredValuesIntoModel();
    const screen = DspfEngine.resolveScreen(model, recordName, active, activePulldown, previewMultipleRows, selectedSizeIndex, sflFoldFlipped, sflEndLastPage);
    if (!(screen.subfilePreview && screen.subfilePreview.foldDrop && screen.subfilePreview.foldDrop.canToggle)) sflFoldFlipped = false;
    if (!(screen.subfilePreview && screen.subfilePreview.sflEnd && screen.subfilePreview.sflEnd.canShowLastPage)) sflEndLastPage = false;
    lastScreen = screen;
    if (screen.error) { screenOutput.innerHTML = '<div class="warn">' + screen.error + '</div>'; updateRuler(screen); updateOverlapWarning(null); return; }
    previewRowsRow.classList.toggle('hidden', !screen.isSflRecord);
    if (!screen.isSflRecord && previewMultipleRows) { previewMultipleRows = false; previewRowsToggle.checked = false; }
    syncViewToggles();
    if (screen.isSflRecord && screen.previewRowCount) {
      mainHint.textContent = screen.previewRowCount < screen.declaredPreviewRowCount
        ? 'Previewing ' + screen.previewRowCount + ' of ' + screen.declaredPreviewRowCount + ' SFLPAG rows (capped to fit the ' + screen.lines + '-line screen). Drag any field to move the whole row - they all come from the same template.'
        : 'Previewing ' + screen.previewRowCount + ' subfile rows (SFLPAG). Drag any field to move the whole row - they all come from the same template.';
    } else if (screen.subfilePreview) {
      let sflEndNote = '';
      if (screen.subfilePreview.scrollbar) {
        const sbr = screen.subfilePreview.scrollbar;
        sflEndNote += sbr.rightOfChoices
          ? ' A scroll bar (SFLEND(*SCRBAR)) sits to the right of the selection-list choices, positions ' + sbr.col + '-' + (sbr.col + sbr.width - 1) + (sbr.fitsDisplay ? '.' : ' - past the right edge of the display, so the choices need to be narrower.')
          : sbr.atDisplayEdge
          ? ' A scroll bar (SFLEND(*SCRBAR)) reserves positions ' + sbr.col + '-' + (sbr.col + sbr.width - 1) + ' of every subfile line.'
          : ' A scroll bar (SFLEND(*SCRBAR)) reserves the subfile\\'s own last 3 columns.';
      }
      if (screen.subfilePreview.moreLine) sflEndNote += ' A "More.../Bottom" line (SFLEND(*MORE)) is reserved just below it' + (screen.subfilePreview.moreLine.rightOfChoices ? ', to the right of the choices' + (screen.subfilePreview.moreLine.fitsDisplay ? '.' : ' (past the right edge of the display).') : '.');
      if (screen.subfilePreview.selectionList && screen.subfilePreview.plusMark) sflEndNote += ' The "+" follows the last choice.';
      if (screen.subfilePreview.plusMark && screen.subfilePreview.plusMark.inputOverlap && screen.subfilePreview.plusMark.inputOverlap.length) {
        sflEndNote += ' ' + screen.subfilePreview.plusMark.inputOverlap.map(function (o) { return o.field; }).join(', ') +
          " occupies the plus sign's columns - if changed, the plus sign is returned as data in the field (DDS Reference, SFLEND).";
      }
      const sfe = screen.subfilePreview.sflEnd;
      if (sfe) {
        const shows = [];
        if (sfe.plus) shows.push(sfe.state === 'bottom' ? 'the "+" is hidden' : 'a "+" shows on the last line');
        if (sfe.more) shows.push(sfe.state === 'bottom' ? 'the text reads "Bottom"' : 'the text reads "More..."');
        if (sfe.scrbar) shows.push(sfe.state === 'bottom' ? 'the scroll box sits on the bottom button' : 'the scroll box sits one page above the bottom button');
        sflEndNote += ' SFLEND ' + (sfe.viaIndicator ? '(end-of-subfile indicator ' + (sfe.state === 'bottom' ? 'ON' : 'OFF') + ')' : (sfe.lastPage ? '(system-paged; last page shown)' : '(system-paged; first page shown - the end state is not knowable at design time)')) + ': ' + shows.join(', ') + '.';
      }
      mainHint.textContent = 'Showing ' + screen.subfilePreview.pageRows + ' subfile rows from ' + screen.subfilePreview.sflRecordName +
        '. Drag any field here to move the whole row template - edits apply to ' + screen.subfilePreview.sflRecordName + ', not this control record.' + sflEndNote;
      // Task P6 - SFLDROP/SFLFOLD: say which form is drawn and, when the key
      // has an effect, offer a button that simulates pressing it.
      const fd = screen.subfilePreview.foldDrop;
      if (fd) {
        let fdText = ' ' + fd.keyword + (fd.key ? '(' + fd.key + ')' : '') + ': ';
        if (fd.ignoredReason) fdText += fd.ignoredReason + '.';
        else fdText += 'shown ' + fd.state + (fd.state === 'truncated' ? ' (one line per record, ' + fd.truncatedRows + ' records)' : ' (' + fd.foldedRows + ' records, each on its own lines)') + '.';
        if (fd.notes.length) fdText += ' ' + fd.notes.join(' ');
        mainHint.textContent += fdText;
        if (fd.canToggle) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.id = 'sflFoldToggleBtn';
          btn.textContent = 'Press ' + (fd.key || 'key') + ': ' + (fd.state === 'truncated' ? 'fold' : 'truncate');
          btn.style.marginLeft = '8px';
          btn.title = 'Design-time only - simulates the user pressing the ' + fd.keyword + ' key';
          btn.addEventListener('click', () => { sflFoldFlipped = !sflFoldFlipped; render(); });
          mainHint.appendChild(btn);
        }
      }
      // Task P11 - unconditioned SFLEND: a toggle to preview the last page (Bottom).
      // Appended AFTER the P6 text: assigning mainHint.textContent above would drop an earlier button.
      if (sfe && sfe.canShowLastPage) {
        const lpBtn = document.createElement('button');
        lpBtn.type = 'button';
        lpBtn.id = 'sflEndLastPageBtn';
        lpBtn.textContent = sfe.lastPage ? 'Show first page' : 'Show last page';
        lpBtn.style.marginLeft = '8px';
        lpBtn.title = 'Design-time only - previews the subfile after the user has paged to its end (Bottom text, no plus sign, scroll box on the bottom button)';
        lpBtn.addEventListener('click', () => { sflEndLastPage = !sflEndLastPage; render(); });
        mainHint.appendChild(lpBtn);
      }
    }
    screenOutput.innerHTML = DspfEngine.renderScreenHtml(screen);
    updateRuler(screen);
    updateOverlapWarning(screen);
    renderCompareBackdrop(recordName);
    // Every wiring call below is scoped to primaryScreenEl (the FIRST
    // .dspf-screen in the DOM - see renderCompareBackdrop's own comment on
    // why it's always appended after, never before) rather than the whole
    // screenOutput subtree, specifically so none of it accidentally wires
    // click/drag/title-edit interactivity onto the dimmed backdrop layer's
    // own (structurally identical) .dspf-field/.dspf-window-title/etc divs -
    // that layer must stay purely a read-only visual reference.
    const primaryScreenEl = screenOutput.querySelector('.dspf-screen');
    if (placementMode) {
      primaryScreenEl.classList.add('placing');
      // Task L68: #placementHint (the "Click anywhere..." message) only
      // ever lived in the aside, which P5i now hides entirely under modern
      // UI - so arming placement mode from the toolbox fab (+Field,
      // +Constant, Window, or the DB-fields picker) armed it silently,
      // with no on-screen indication of what to do next. #mainHint already
      // sits right above the canvas in BOTH UI styles (see
      // renderFullOverlay's own identical pattern above for full-overlay
      // mode), so it's reused here instead of duplicating a second hint
      // element - this single change fixes the message for modern AND
      // restates it more prominently, right at the canvas, for classic.
      mainHint.classList.add('hint-readonly');
      mainHint.textContent = 'Click anywhere on the screen preview to place it there (Esc to cancel).';
    }

    // Task L10: maps a field's sourceLine to its rendered canvas element,
    // filled in as the forEach below resolves each element's 'underlying'
    // field - used by the group-drag branch in the mousedown handler below
    // to find every OTHER currently-selected field's element for a
    // multi-select block move, since canvas elements only carry
    // data-line/-column/-field (source-position/name), not a field's
    // sourceLine, unlike the Hidden-fields sidebar rows (data-source-line).
    // Safe to read from any mousedown handler below even though it's still
    // being populated during this same forEach pass, since listeners only
    // ever FIRE later, after the forEach (and this map) is already complete.
    const fieldElBySourceLine = {};
    primaryScreenEl.querySelectorAll('.dspf-field').forEach((el) => {
      const tag = el.getAttribute('data-tag') || '';
      const isPulldownField = tag === 'pulldown';

      const name = el.getAttribute('data-field');
      const anchorLine = parseInt(el.getAttribute('data-line'), 10);
      const anchorColumn = el.getAttribute('data-column') === '' ? null : parseInt(el.getAttribute('data-column'), 10);
      // data-line/data-column are the ANCHOR (source) coordinates set by resolveScreen -
      // for a plain field these equal field.location.line/.column; for a windowed field
      // or a repeated subfile row they're the window-relative / template-row source
      // position, which is what matching against field.location must use. A subfile
      // row's fields belong to the PAIRED SFL record, not the previewed SFLCTL record
      // (or vice versa), and a pulldown field belongs to the PULLDOWN record, not
      // whatever record has the MNUBARCHC that opened it - so the lookup searches
      // every record, primary one first.
      const primaryRec = model.records.find((r) => r.name === recordName);
      // A CONSTANT's DDS name column is always blank (data-field=""), so
      // for constants 'name' here is '' - guarding this branch on 'name'
      // truthy forces every constant straight to the line+column match
      // below. Without the guard, f.name === name ('' === '') matched
      // the FIRST constant .find() happened to hit on that anchor line,
      // regardless of which constant was actually clicked, whenever two or
      // more constants shared a screen row - a real bug, not a stylistic
      // choice; a genuinely named field still matches by name first below.
      let underlying = primaryRec && (
        (name && primaryRec.fields.find((f) => f.name === name && f.location.line === anchorLine)) ||
        primaryRec.fields.find((f) => f.location.line === anchorLine && f.location.column === anchorColumn)
      );
      let ownerRecordName = recordName;
      if (!underlying) {
        for (const r of model.records) {
          const found = (name && r.fields.find((f) => f.name === name && f.location.line === anchorLine)) ||
                        r.fields.find((f) => f.location.line === anchorLine && f.location.column === anchorColumn);
          if (found) { underlying = found; ownerRecordName = r.name; break; }
        }
      }
      if (!underlying) return;
      const editable = DspfWriter.isEditable(underlying);
      if (!editable) el.classList.add('locked');
      if (selectedKeys.some((k) => k.sourceLine === underlying.sourceLine)) el.classList.add('selected');
      fieldElBySourceLine[underlying.sourceLine] = el;
      if (sourceKind === 'sfgr') sfgrAddResizeHandle(el, underlying, ownerRecordName);

      const isEditableSflPreviewRow = tag.indexOf('subfile-edit-row-') === 0;
      const ownerRecord = model.records.find((r) => r.name === ownerRecordName);

      el.addEventListener('click', (e) => {
        // A pulldown field's click would otherwise bubble up to
        // screenOutput's own "click anywhere closes the pulldown" listener
        // (wired below, near activePulldown) and immediately undo the
        // selection this click was trying to make - stop it there, same as
        // the menu-bar choice's own click handler already does for the
        // same reason.
        if (isPulldownField) e.stopPropagation();
        if (dragState) return;
        // Task L10: shift-click or ctrl/cmd-click (mirroring both common
        // multi-select conventions rather than picking just one) toggles
        // this field into/out of the current multi-select instead of
        // replacing it - real SDA's own block-select is a two-corner line
        // command on the Design Image screen ('- -'/'= ='), which has no
        // direct mouse-driven equivalent, so shift/ctrl-click plus the
        // rubber-band drag-select below (see the screenOutput mousedown
        // handler) are the mouse-native ways of building the same kind of
        // multi-field block iSDA didn't have before this task.
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
          toggleMultiSelection(underlying.sourceLine);
        } else {
          setSingleSelection(underlying.sourceLine);
        }
        selectedHelpSourceLine = null;
        showFileProps = false;
        render();
      });
      el.addEventListener('mousedown', (e) => {
        if (isPulldownField) e.stopPropagation();
        if (!editable) return;
        // A modifier mousedown is about TOGGLING selection (handled by the
        // click listener above, which fires right after this on mouseup) -
        // never about starting a drag, so bail out here without
        // preventDefault so a plain click still lands normally.
        if (e.shiftKey || e.ctrlKey || e.metaKey) return;
        e.preventDefault();
        if (isEditableSflPreviewRow && ownerRecord) {
          // Multi-row SFLPAG preview (either the SFLCTL-side preview, or the
          // SFL record's own "Preview SFLPAG rows" toggle): every rendered
          // row instance is the SAME template, so every field visible in
          // THIS row instance moves together, and every NAMED field of the
          // record is batch-committed together - see commitGroupEdit.
          const siblingEls = Array.from(primaryScreenEl.querySelectorAll('[data-tag="' + tag.replace(/"/g, '\\\\"') + '"]'));
          startGroupDrag(siblingEls, ownerRecord.fields.filter((f) => f.name), ownerRecordName, e);
        } else if (selectedKeys.length > 1 && selectedKeys.some((k) => k.sourceLine === underlying.sourceLine)) {
          // Task L10: dragging a field that's already part of a multi-select
          // (built via shift/ctrl-click or rubber-band drag-select above)
          // moves the WHOLE block together by the same delta - real SDA's
          // own block-move convention (see this task's LIMITATIONS-PLAN.md
          // entry), reusing the exact same startGroupDrag/commitGroupEdit
          // "move N fields by one delta, one batched source edit" machinery
          // the SFLPAG preview-row branch above already established, just
          // triggered from an arbitrary multi-select instead of a repeated
          // row template. Scoped to fields owned by THIS SAME record - a
          // block select never spans records (see selectedKeys' own doc
          // comment) - so any stray cross-record entry is simply dropped.
          const selectedFields = getSelectedFields().filter((sf) => sf.record.name === ownerRecordName);
          const selectedEls = selectedFields.map((sf) => fieldElBySourceLine[sf.field.sourceLine]).filter(Boolean);
          if (selectedEls.length > 1) startGroupDrag(selectedEls, selectedFields.map((sf) => sf.field), ownerRecordName, e);
          else startDrag(el, underlying, ownerRecordName, e);
        } else {
          // Also the pulldown-field path: unlike a subfile row, a PULLDOWN
          // record's fields aren't a repeated template - it's an ordinary
          // record shown as an overlay - so a plain single-field drag,
          // writing back to its own PULLDOWN record via ownerRecordName, is
          // the correct model here, not a group drag.
          startDrag(el, underlying, ownerRecordName, e);
        }
      });
    });

    // Menu-bar choices: clicking one simulates the real trigger, opening its
    // linked PULLDOWN record as an overlay anchored just below the choice.
    // Clicking the currently-open choice again, or clicking anywhere else on
    // the screen background, closes it.
    primaryScreenEl.querySelectorAll('.dspf-menubar-choice').forEach((el) => {
      const pulldownRecord = el.getAttribute('data-pulldown-record');
      const choiceKey = pulldownRecord + '#' + el.getAttribute('data-choice-id');
      if (activePulldown && activePulldown.choiceKey === choiceKey) el.classList.add('dspf-menubar-open');

      el.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!pulldownRecord) return;
        if (activePulldown && activePulldown.choiceKey === choiceKey) {
          activePulldown = null;
        } else {
          activePulldown = {
            pulldownRecord: pulldownRecord,
            line: parseInt(el.getAttribute('data-anchor-line'), 10),
            col: parseInt(el.getAttribute('data-anchor-col'), 10),
            choiceKey: choiceKey,
          };
        }
        render();
      });
    });

    if (activePulldown && !pulldownCloserAttached) {
      pulldownCloserAttached = true;
      screenOutput.addEventListener('click', () => { activePulldown = null; pulldownCloserAttached = false; render(); }, { once: true });
    }
    if (!activePulldown) pulldownCloserAttached = false;

    // "Change Window Title" by clicking it directly on the preview - WDWTITLE
    // is read/rendered already (resolveWindowTitle), this just adds the
    // click. Navigates to the record's own Properties panel (which is where
    // the dedicated Window title field lives - see renderRecordProps) and
    // focuses that input, rather than a true inline floating editor: the
    // title div's rendered text is actually a mix of the record name, the
    // WDWTITLE text, and status hints (see renderScreenHtml), so it isn't
    // safe to edit that text directly in place.
    primaryScreenEl.querySelectorAll('.dspf-window-title').forEach((el) => {
      el.classList.add('dspf-window-title-editable');
      el.title = 'Click to edit the window title';
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        clearSelection();
        selectedHelpSourceLine = null;
        showFileProps = false;
        render();
        const input = document.getElementById('p-window-title');
        if (input) { input.focus(); input.select(); }
      });
    });

    // Window move/resize: only ever ONE interactive window border - the
    // primary's own (scoped via primaryScreenEl, same reasoning as above;
    // a dimmed backdrop record's window border, if it has one, must never
    // get move/resize handles wired). Disabled - handles rendered but
    // non-interactive - when the record's own conditioning is too complex
    // to safely reserialize (isEditable, same gate every other
    // record-level edit already uses) or when the WINDOW keyword itself has
    // no fixed geometry of its own to rewrite (inherited from another
    // record, or a runtime *DFT/field-name position - setWindowGeometry
    // is the final authority on exactly which operations that allows; this
    // client-side check only decides whether to attach a move handle vs. a
    // resize-only one, not whether the write itself will succeed).
    const windowEl = primaryScreenEl.querySelector('.dspf-window-border');
    if (windowEl && currentRecord) {
      const windowEditable = DspfWriter.isEditable(currentRecord) && !windowEl.getAttribute('data-window-inherited');
      // E8d: a runtime-valued window (*DFT / &field start) is movable too, but a drag then changes only the stored
      // preview position (never the source) and only on the coordinates that are runtime-valued.
      const startInfo = !windowEl.getAttribute('data-window-inherited') ? DspfEngine.windowStartParts(currentRecord) : null;
      const previewMovable = !!(startInfo && startInfo.runtime.length > 0);
      const windowMovable = previewMovable || (windowEditable && !windowEl.getAttribute('data-window-position-default'));
      if (!windowEditable) windowEl.classList.add('dspf-window-locked');
      const moveHandle = windowEl.querySelector('.dspf-window-move-handle');
      const resizeHandle = windowEl.querySelector('.dspf-window-resize-handle');
      if (moveHandle && windowMovable) {
        moveHandle.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); startWindowMove(windowEl, currentRecord, e, previewMovable ? startInfo : null); });
        if (previewMovable) moveHandle.title = 'Drag to move the preview position (the source is not changed)';
      }
      if (resizeHandle && windowEditable) {
        resizeHandle.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); startWindowResize(windowEl, currentRecord); });
      }
    }

    renderProps(recordName);
    markCompileFields();
  }

  let dragState = null;
  // In-memory clipboard for Cut/Copy/Paste (Ctrl+X/C/V) - deliberately NOT
  // the OS clipboard (navigator.clipboard is unreliable/permission-gated
  // inside a VS Code webview, and there's no need for cross-window paste
  // here anyway). Holds a plain-data snapshot of one or more fields/
  // constants - { fields: [...], recordName } (Task L10: always an ARRAY,
  // even for a single field, so commitPaste/pasteFieldsBlock have exactly
  // one path regardless of how many fields were copied/cut) - decoupled
  // from the live model so it survives edits made to the original field(s)
  // after copying, and so DspfWriter.copyField (which only reads a field's
  // own plain properties, not any live model reference - see its own doc
  // comment) can insert them into ANY record, not just the one they were
  // copied from. This is what makes Paste different from the existing
  // Ctrl+D "duplicate in place": Ctrl+D always inserts into the SAME record
  // immediately; Copy+Paste can move a field's definition across records.
  let clipboardField = null;
  let placementMode = null; // null | 'FIELD' | 'CONSTANT' | 'COPY' | 'DBFIELDS' - set by the
                             // "+ Field"/"+ Constant" buttons (or by "Copy field"/"Copy constant" -
                             // Task L36, or by "Add fields" in the database-fields picker - Task L53);
                             // the next click on the screen preview background becomes the new (or
                             // copied, or database-sourced) field/constant's starting position.
  let pendingPlacement = null; // null | { kind, line, column } - set once that click lands,
                                // and cleared once the placement form commits or is cancelled.
  // Task L36: the field/constant being duplicated once 'COPY' placement mode is active - a
  // plain-data snapshot (decoupled from the live model, same reasoning as clipboardField's
  // own doc comment above) captured when "Copy field"/"Copy constant" is clicked, consumed by
  // renderPlacementProps once the user picks where it goes. Cleared whenever COPY placement
  // mode ends (commit, cancel, Escape, or switching to a different placement mode).
  let pendingCopySource = null; // null | { recordName, field }
  // Task L53: the batch of database fields waiting to be placed once 'DBFIELDS' placement mode
  // is active - set by beginDbFieldsPlacement (called when "Add fields" is confirmed in the
  // database-fields picker, see showDatabaseFieldsPicker's own doc comment) and consumed by
  // renderDbFieldsPlacementProps once the user picks a starting Line/Column, same "snapshot,
  // then let the canvas click decide where it lands" flow beginCopyPlacement already uses for a
  // single copied field. Deliberately doesn't carry a recordName the way pendingCopySource does -
  // the target record is always whichever one is CURRENTLY being previewed at the moment the
  // canvas click lands (renderPlacementProps' own recordName argument), same as Copy/Paste's own
  // "target is wherever the click happened, not necessarily where it came from" reasoning (see
  // renderCopyPlacementProps' own doc comment) - a database field list was never tied to one
  // particular record to begin with. Cleared whenever DBFIELDS placement mode ends (commit,
  // cancel, Escape, or switching to a different placement mode).
  let pendingDbFieldsSource = null; // null | { library, file, fields }

  function gridMetrics() {
    const screenEl = screenOutput.querySelector('.dspf-screen');
    const rect = screenEl.getBoundingClientRect();
    const colMatch = screenEl.style.gridTemplateColumns.match(/repeat\\(([0-9]+)/);
    const rowMatch = screenEl.style.gridTemplateRows.match(/repeat\\(([0-9]+)/);
    const colWidth = rect.width / (colMatch ? parseInt(colMatch[1], 10) : 80);
    const rowHeight = rect.height / (rowMatch ? parseInt(rowMatch[1], 10) : 24);
    return { rect, colWidth, rowHeight };
  }

  // Dragging moves the field by a DELTA, not to an absolute grid position -
  // this is what makes it correct for windowed fields (only the window-relative
  // source position changes, the WINDOW keyword's own placement is untouched)
  // and for subfile rows (dragging any visible row instance moves the one
  // template row that actually exists in the DDS source, shifting every
  // rendered row together).
  //
  // Task L33 fix - the identical absolute-snap-to-cursor bug L30 fixed for
  // window-dragging: the old 'onMove' here snapped the field's rendered
  // origin straight to the raw mouse position ('newCol = round((mouseX -
  // rect.left) / colWidth) + 1'), as if the cursor itself WAS the field's
  // own top-left cell - so grabbing a field anywhere other than its exact
  // top-left pixel jumped it the instant the drag started, aligning that
  // grabbed point with the field's new left edge instead of preserving
  // wherever within the field it was actually grabbed. Fixed the same way
  // startWindowMove already was: capture the mouse's own starting point at
  // mousedown ('startEvent', now threaded through from the mousedown
  // listener above) and compute every subsequent 'onMove' as how far the
  // MOUSE itself has moved, applied as a delta onto the field's original
  // rendered origin - not a fresh absolute position derived from the
  // cursor each time.
  /**
   * Task L39/L40: geometric limits a field/constant drag (or nudge) must respect,
   * matching real SDA's own Design Image screen: a field inside a WINDOW record
   * can't be dropped on or outside the window's own border (L39), and a field
   * belonging to either half of a paired SFL/SFLCTL subfile can't be dropped
   * onto a line the OTHER half's own fields occupy (L40) - the two "regions"
   * (SFLCTL's own header/footer rows vs the SFL detail record's own declared
   * row(s), later replayed SFLPAG times at runtime) stay strictly apart.
   *
   * Deliberately returns raw bounds/exclusion data rather than a single
   * clamp() function - startDrag's single-field footprint and
   * startGroupDrag's combined group footprint clamp differently (a group
   * clamps its own bounding box's edges, not each field's own footprint one
   * by one), so each caller applies these numbers its own way.
   *
   * @returns {{minCol:number, maxCol:number, minLine:number, maxLine:number,
   *   sflForbidden: {min:number, max:number} | null}} maxCol/maxLine are
   *   already footprint-length/-height aware (the LAST valid position for
   *   the footprint's own top-left corner, not the window's own edge).
   */
  function computeDragBounds(recordName, footprintLength, footprintHeight) {
    let minCol = 1, maxCol = Infinity, minLine = 1, maxLine = Infinity;

    // L39: window interior only - excludes the border ring. The border is
    // ALWAYS drawn (default period/colon chars when no WDWBORDER *CHAR is
    // given - see Task L29/L32), so the outermost row/col of the window's
    // own {line,col,height,width} box is never usable field space, whether
    // or not a visible border character happens to be showing there.
    // lastScreen.window reflects whatever window is in effect for the
    // CURRENTLY VIEWED record - correct even when recordName is a paired
    // SFL record's own preview row rather than lastScreen.recordName
    // itself, since resolveSubfilePreview positions those rows using that
    // SAME window's lineOffset/colOffset (see dspfEngine.js resolveScreen).
    const windowBox = lastScreen && lastScreen.window;
    if (windowBox) {
      minCol = windowBox.col + 1;
      maxCol = windowBox.col + windowBox.width - 2 - (footprintLength - 1);
      minLine = windowBox.line + 1;
      maxLine = windowBox.line + windowBox.height - 2 - (footprintHeight - 1);
      // Guard a window too small to have any real interior (height/width < 3) -
      // not expected from valid DDS, but never let max end up below min.
      if (maxCol < minCol) maxCol = minCol;
      if (maxLine < minLine) maxLine = minLine;
    }

    // L40: SFL/SFLCTL own-region separation. Reads the OTHER record's own
    // declared field lines straight from the model (not the rendered
    // screen - the paired record's fields aren't part of lastScreen.fields
    // at all, only the CURRENT record's own are), offset by the same
    // window lineOffset both sides share when a window is in effect.
    let sflForbidden = null;
    const pairing = DspfEngine.findSflPairing(model, recordName);
    if (pairing && pairing.sflRecord && pairing.sflCtlRecord) {
      const isCtl = pairing.sflCtlRecord.name === recordName;
      const otherRecord = isCtl ? pairing.sflRecord : pairing.sflCtlRecord;
      const lineOffset = windowBox ? windowBox.line - 1 : 0;
      const lines = otherRecord.fields
        .filter((f) => f.location && f.location.line != null)
        .map((f) => f.location.line + lineOffset);
      if (lines.length > 0) {
        sflForbidden = { min: Math.min.apply(null, lines), max: Math.max.apply(null, lines) };
      }
    }

    return { minCol, maxCol, minLine, maxLine, sflForbidden };
  }

  function startDrag(el, field, recordName, startEvent) {
    if (sourceKind === 'sfgr') { startSfgrDrag([el], [field], recordName, startEvent); return; } // E11h3
    const { colWidth, rowHeight } = gridMetrics();
    const origRenderLine = parseInt(el.getAttribute('data-render-line'), 10);
    const origRenderColumn = parseInt(el.getAttribute('data-render-column'), 10);
    const renderLength = parseInt(el.getAttribute('data-length'), 10) || field.length || 1;
    const renderHeight = parseInt(el.getAttribute('data-height'), 10) || 1;
    const origSourceLine = field.location.line != null ? field.location.line : 1;
    // Baseline for the column: exact if the field has an absolute column, otherwise
    // fall back to the rendered position (see buildWebviewTemplate.js comment near
    // commitEdit for the known limitation this implies for relative-offset columns
    // inside a window).
    const origSourceColumn = field.location.column != null ? field.location.column : origRenderColumn;
    const startX = startEvent.clientX, startY = startEvent.clientY;
    el.classList.add('dragging');

    const bounds = computeDragBounds(recordName, renderLength, renderHeight);
    let lastValidLine = origRenderLine; // L40: held here whenever a candidate line would
                                         // land the field's own footprint on a line the
                                         // OTHER half of an SFL/SFLCTL pair owns - the drag
                                         // "resists" crossing into that region rather than
                                         // snapping to a computed nearest-legal line, same
                                         // reject-and-hold feel a physical boundary has.

    function onMove(e) {
      dragState = dragState || {};
      const deltaCol = Math.round((e.clientX - startX) / colWidth);
      const deltaLine = Math.round((e.clientY - startY) / rowHeight);
      const newCol = Math.min(bounds.maxCol, Math.max(bounds.minCol, origRenderColumn + deltaCol));
      let newLine = Math.min(bounds.maxLine, Math.max(bounds.minLine, origRenderLine + deltaLine));
      if (bounds.sflForbidden) {
        const occTop = newLine, occBottom = newLine + renderHeight - 1;
        const overlapsForbidden = occTop <= bounds.sflForbidden.max && occBottom >= bounds.sflForbidden.min;
        newLine = overlapsForbidden ? lastValidLine : newLine;
      }
      lastValidLine = newLine;
      el.style.gridColumn = newCol + ' / span ' + renderLength;
      el.style.gridRow = newLine + (renderHeight > 1 ? ' / span ' + renderHeight : '');
      dragState.renderLine = newLine; dragState.renderColumn = newCol;
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      el.classList.remove('dragging');
      if (dragState && (dragState.renderLine !== origRenderLine || dragState.renderColumn !== origRenderColumn)) {
        const deltaLine = dragState.renderLine - origRenderLine;
        const deltaColumn = dragState.renderColumn - origRenderColumn;
        commitEdit(recordName, field, { line: origSourceLine + deltaLine, column: origSourceColumn + deltaColumn });
      }
      setTimeout(() => { dragState = null; }, 0);
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  // Drags the whole window frame by a delta - same delta-not-absolute
  // approach startDrag above uses, and for the same reason: only the
  // WINDOW keyword's own row/col changes, nothing about the record's
  // fields (which stay window-relative). Uses the window's OWN data-*
  // attributes (baked in by dspfEngine.js) as the drag's starting point,
  // not field-drag's data-render-line/-column, since a window has no
  // field-style anchor of its own.
  //
  // Task L30 fix - reported as "when dragging windows I feel like it is
  // jumping to the right side": .dspf-window-move-handle spans the
  // window's ENTIRE top edge (left:0; right:0 in the CSS above - see
  // its own rule), not a small corner grip like the resize handle, so a
  // grab virtually never lands exactly on the window's own leftmost
  // pixel. The old 'onMove' snapped the window's ORIGIN straight to the
  // raw mouse position on every move ('newCol = round((mouseX-rect.left)
  // / colWidth) + 1'), as if the cursor itself WAS the window's top-left
  // corner - so the instant a drag started, the window jumped so that
  // grabbed point became its new left edge, shifting the whole window
  // right by exactly how far into the title strip it was grabbed (grab
  // the middle of a 30-wide window, the window jumps ~15 columns right).
  // Resize never had this problem since it already computed width/height
  // as a DIFFERENCE from the window's fixed, unmoving origin rather than
  // an absolute position. Fixed the same way here: capture the mouse's
  // own starting point at mousedown ('startEvent', now threaded through
  // from the moveHandle listener below) and the window's starting
  // origin, then every subsequent 'onMove' computes how far the MOUSE
  // itself has moved and applies that same delta to the original origin -
  // preserving wherever within the strip it was grabbed, the same
  // grab-offset-preserving idea 'startDrag' already gets right for fields
  // via its own onUp delta. 'startDrag'/'startGroupDrag' had this
  // identical absolute-snap pattern in their own 'onMove' too - not
  // touched here since fields weren't part of this report and
  // field-dragging has extensive existing test coverage keyed to the
  // current behavior; fixed later as its own task - see Task L33.
  function startWindowMove(windowEl, record, startEvent, previewInfo) {
    const { colWidth, rowHeight } = gridMetrics();
    const origLine = parseInt(windowEl.getAttribute('data-window-line'), 10);
    const origCol = parseInt(windowEl.getAttribute('data-window-col'), 10);
    const height = parseInt(windowEl.getAttribute('data-window-height'), 10);
    const width = parseInt(windowEl.getAttribute('data-window-width'), 10);
    const startX = startEvent.clientX, startY = startEvent.clientY;
    let newLine = origLine, newCol = origCol;
    windowEl.classList.add('dragging');

    function onMove(e) {
      const deltaCol = Math.round((e.clientX - startX) / colWidth);
      const deltaLine = Math.round((e.clientY - startY) / rowHeight);
      newCol = Math.max(1, origCol + deltaCol);
      newLine = Math.max(1, origLine + deltaLine);
      if (previewInfo) {
        // E8d: only the runtime-valued coordinates move, and never past where the whole window still fits.
        newLine = previewInfo.runtime.indexOf('line') < 0 ? origLine : Math.min(newLine, Math.max(1, windowPreviewStartFits(record, previewInfo, 'line').max));
        newCol = previewInfo.runtime.indexOf('position') < 0 ? origCol : Math.min(newCol, Math.max(1, windowPreviewStartFits(record, previewInfo, 'position').max));
      }
      windowEl.style.gridColumn = newCol + ' / span ' + width;
      windowEl.style.gridRow = newLine + ' / span ' + height;
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      windowEl.classList.remove('dragging');
      if (newLine !== origLine || newCol !== origCol) {
        if (previewInfo) {
          // E8d: preview value only - nothing is posted to the document.
          windowStartMessage = '';
          if (newLine !== origLine) setFieldValue('windowStart', DspfEngine.windowStartKey(record.name, 'line'), newLine);
          if (newCol !== origCol) setFieldValue('windowStart', DspfEngine.windowStartKey(record.name, 'position'), newCol);
          return;
        }
        commitSourceChange((lines) => DspfWriter.setWindowGeometry(record, lines, { row: newLine, col: newCol }));
      }
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  // Resizes from the bottom-right corner only (row/col - the window's own
  // origin - never change here, only height/width grow or shrink toward/away
  // from that fixed corner). Clamped to a 2x2 minimum so a window can never
  // be dragged down to something DDS wouldn't accept anyway.
  function startWindowResize(windowEl, record) {
    const { rect, colWidth, rowHeight } = gridMetrics();
    const line = parseInt(windowEl.getAttribute('data-window-line'), 10);
    const col = parseInt(windowEl.getAttribute('data-window-col'), 10);
    const origHeight = parseInt(windowEl.getAttribute('data-window-height'), 10);
    const origWidth = parseInt(windowEl.getAttribute('data-window-width'), 10);
    let newHeight = origHeight, newWidth = origWidth;
    windowEl.classList.add('dragging');

    function onMove(e) {
      newWidth = Math.max(2, Math.round((e.clientX - rect.left) / colWidth) + 1 - col);
      newHeight = Math.max(2, Math.round((e.clientY - rect.top) / rowHeight) + 1 - line);
      windowEl.style.gridColumn = col + ' / span ' + newWidth;
      windowEl.style.gridRow = line + ' / span ' + newHeight;
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      windowEl.classList.remove('dragging');
      if (newHeight !== origHeight || newWidth !== origWidth) {
        commitSourceChange((lines) => DspfWriter.setWindowGeometry(record, lines, { height: newHeight, width: newWidth }));
      }
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  // Multi-row SFLPAG preview drag: moves every field of the record by the same
  // delta, visually together and as one batched source edit - every rendered row
  // instance corresponds to the SAME template, so this is really just "move the
  // template" with N visual copies following along, not N independent edits.
  //
  // Task L33 fix - the same absolute-snap-to-cursor pattern startDrag above
  // had (see its own comment): 'onMove' used to derive the reference field's
  // new position directly from the raw cursor position, jumping the whole
  // group so the grabbed point aligned with the reference field's left edge
  // rather than preserving the actual click offset. Fixed identically:
  // capture the mouse's starting point at mousedown and apply how far the
  // MOUSE has moved as a delta onto the reference field's original position.
  function startGroupDrag(els, fields, recordName, startEvent) {
    if (sourceKind === 'sfgr') { startSfgrDrag(els, fields, recordName, startEvent); return; } // E11h3
    const { colWidth, rowHeight } = gridMetrics();
    const originals = els.map((el) => ({
      el,
      origRenderLine: parseInt(el.getAttribute('data-render-line'), 10),
      origRenderColumn: parseInt(el.getAttribute('data-render-column'), 10),
      renderLength: parseInt(el.getAttribute('data-length'), 10) || 1,
      renderHeight: parseInt(el.getAttribute('data-height'), 10) || 1,
    }));
    const ref = originals[0];
    if (!ref) return;
    const startX = startEvent.clientX, startY = startEvent.clientY;
    els.forEach((el) => el.classList.add('dragging'));

    // L39/L40: same boundary rules as single-field startDrag, applied to the
    // GROUP's own combined bounding box rather than each field's individual
    // footprint - a group can't be dragged so ANY member ends up on/outside a
    // window's border, or so the group's own line-span invades the other
    // half of an SFL/SFLCTL pair's region.
    const minOrigCol = Math.min.apply(null, originals.map((o) => o.origRenderColumn));
    const maxOrigColEnd = Math.max.apply(null, originals.map((o) => o.origRenderColumn + o.renderLength - 1));
    const minOrigLine = Math.min.apply(null, originals.map((o) => o.origRenderLine));
    const maxOrigLineEnd = Math.max.apply(null, originals.map((o) => o.origRenderLine + o.renderHeight - 1));
    const groupWidth = maxOrigColEnd - minOrigCol + 1;
    const groupHeight = maxOrigLineEnd - minOrigLine + 1;
    const bounds = computeDragBounds(recordName, groupWidth, groupHeight);
    let lastValidDeltaLine = 0; // see startDrag's own lastValidLine comment - same reject-and-hold idea

    function onMove(e) {
      dragState = dragState || {};
      const deltaCol = Math.round((e.clientX - startX) / colWidth);
      const deltaLine = Math.round((e.clientY - startY) / rowHeight);
      const newMinCol = Math.min(bounds.maxCol, Math.max(bounds.minCol, minOrigCol + deltaCol));
      let newMinLine = Math.min(bounds.maxLine, Math.max(bounds.minLine, minOrigLine + deltaLine));
      let deltaLineFromOrig = newMinLine - minOrigLine;
      if (bounds.sflForbidden) {
        const occTop = minOrigLine + deltaLineFromOrig, occBottom = maxOrigLineEnd + deltaLineFromOrig;
        const overlapsForbidden = occTop <= bounds.sflForbidden.max && occBottom >= bounds.sflForbidden.min;
        deltaLineFromOrig = overlapsForbidden ? lastValidDeltaLine : deltaLineFromOrig;
      }
      lastValidDeltaLine = deltaLineFromOrig;
      const deltaColumnFromOrig = newMinCol - minOrigCol;
      originals.forEach((o) => {
        o.el.style.gridColumn = (o.origRenderColumn + deltaColumnFromOrig) + ' / span ' + o.renderLength;
        o.el.style.gridRow = (o.origRenderLine + deltaLineFromOrig) + (o.renderHeight > 1 ? ' / span ' + o.renderHeight : '');
      });
      dragState.deltaLine = deltaLineFromOrig;
      dragState.deltaColumn = deltaColumnFromOrig;
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      els.forEach((el) => el.classList.remove('dragging'));
      if (dragState && (dragState.deltaLine || dragState.deltaColumn)) {
        commitGroupEdit(recordName, fields, dragState.deltaLine, dragState.deltaColumn);
      }
      setTimeout(() => { dragState = null; }, 0);
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  // Task L10: stable cross-reparse field IDENTITY - name for a named field;
  // nameType/location/constantValue for an unnamed constant, which has
  // nothing else stable to key off of (a constant's own DDS name column is
  // always blank). Used by any multi-field commit that needs to re-find the
  // SAME logical field after re-parsing the document mid-batch (a keyword
  // or position edit can change the source's line count, shifting every
  // later field's sourceLine - see commitGroupEdit's own doc comment, the
  // first caller this was factored out of). A field's own name/location/
  // constantValue don't change until THAT field's own turn in a batch, so
  // identity captured once at the start of a batch stays valid for finding
  // any field not yet processed.
  function identityOf(f) {
    return {
      name: f.name || null,
      nameType: f.nameType,
      constantValue: f.constantValue != null ? f.constantValue : null,
      line: f.location.line != null ? f.location.line : 1,
      column: f.location.column != null ? f.location.column : 1,
    };
  }
  function findByIdentity(rec, id) {
    if (id.name) return rec.fields.find((f) => f.name === id.name);
    return rec.fields.find((f) => f.nameType === 'CONSTANT' && f.constantValue === id.constantValue &&
      f.location.line === id.line && f.location.column === id.column);
  }

  function commitGroupEdit(recordName, fields, deltaLine, deltaColumn) {
    if (sfgrReadOnlyBlocks()) return;
    try {
      // Pre-L10 this only ever tracked named fields (the SFLPAG-preview
      // group-drag caller already filters to '.filter((f) => f.name)'), so
      // the name-only path in identityOf/findByIdentity above is exactly
      // the old behavior for that caller; the constant path only matters
      // for Task L10's own arbitrary multi-select group-drag/Style, which
      // can include constants.
      const identities = fields.map(identityOf);
      const wasSelected = fields.map((f) => selectedKeys.some((k) => k.sourceLine === f.sourceLine));

      let lines = sourceText.split(/\\r\\n|\\r|\\n/);
      let currentModel = model;

      // Each field is re-fetched from the freshly re-parsed model on every iteration,
      // since editing one field shifts source line numbers for everything after it -
      // a stale field reference from before this loop started would write to the wrong line.
      identities.forEach((id) => {
        const rec = currentModel.records.find((r) => r.name === recordName);
        const f = rec && findByIdentity(rec, id);
        if (!f) return;
        const newLine = (f.location.line != null ? f.location.line : 1) + deltaLine;
        // Baseline column: exact if absolute, otherwise 1 - known limitation for
        // relative-offset (+n) columns within a subfile row, same as single-field drag.
        const baseColumn = f.location.column != null ? f.location.column : 1;
        const newColumn = baseColumn + deltaColumn;
        lines = DspfWriter.applyFieldUpdate(f, lines, { line: newLine, column: newColumn });
        currentModel = parseSource(lines.join('\\n'));
      });

      if (scrbarGuardBlocks(lines)) { render(); return; }
      sourceText = lines.join('\\n');
      model = currentModel;

      // Re-select whichever of the moved fields were selected before the
      // move - by their EXPECTED post-move identity (original line/column
      // + the same delta everything just moved by) - so a multi-select
      // block move leaves the SAME set of fields selected afterward, not
      // just the single previously-primary one. Same "the edit shouldn't
      // silently drop the selection" guarantee the pre-L10 single-
      // selectedKey path already had.
      const rec = model.records.find((r) => r.name === recordName);
      const newSelected = [];
      identities.forEach((id, i) => {
        if (!wasSelected[i] || !rec) return;
        const expected = { name: id.name, constantValue: id.constantValue, line: id.line + deltaLine, column: id.column + deltaColumn };
        const found = findByIdentity(rec, expected);
        if (found) newSelected.push({ sourceLine: found.sourceLine });
      });
      selectedKeys = newSelected;
      selectedKey = newSelected.length ? newSelected[newSelected.length - 1] : null;

      activePulldown = null;
      suppressNextExternalUpdate = true;
      vscode.postMessage({ type: 'applyEdit', text: sourceText });
      render();
    } catch (err) {
      vscode.postMessage({ type: 'error', message: err.message });
    }
  }

  // Suggestion B - align/distribute a multi-select group, each field to
  // its OWN target line/column (not a uniform delta like commitGroupEdit
  // above) - the align/distribute counterpart, built on the exact same
  // identity-tracking reparse loop (see identityOf/findByIdentity's own
  // doc comment) since repositioning one field can shift every later
  // field's sourceLine, same as a delta move can. 'targets' is an array
  // parallel to a fields list, each entry { field, newLine, newColumn } -
  // computed ONCE up front from the group's ORIGINAL positions (by each
  // align/distribute button's own click handler below), not recomputed
  // mid-loop, so e.g. "align left" targets the group's own original
  // leftmost column, not a column that's already shifted by an earlier
  // field in this same batch. Re-selects whichever targets were selected
  // beforehand, same as commitGroupEdit - by each field's own NEW
  // (post-align) identity, since unlike a delta move the exact new
  // position differs per field.
  function commitAlignEdit(recordName, targets) {
    if (sfgrReadOnlyBlocks()) return;
    try {
      const identities = targets.map((t) => identityOf(t.field));
      const wasSelected = targets.map((t) => selectedKeys.some((k) => k.sourceLine === t.field.sourceLine));

      let lines = sourceText.split(/\\r\\n|\\r|\\n/);
      let currentModel = model;

      identities.forEach((id, i) => {
        const rec = currentModel.records.find((r) => r.name === recordName);
        const f = rec && findByIdentity(rec, id);
        if (!f) return;
        lines = DspfWriter.applyFieldUpdate(f, lines, { line: targets[i].newLine, column: targets[i].newColumn });
        currentModel = parseSource(lines.join('\\n'));
      });

      if (scrbarGuardBlocks(lines)) { render(); return; }
      sourceText = lines.join('\\n');
      model = currentModel;

      const rec = model.records.find((r) => r.name === recordName);
      const newSelected = [];
      identities.forEach((id, i) => {
        if (!wasSelected[i] || !rec) return;
        const expected = { name: id.name, constantValue: id.constantValue, line: targets[i].newLine, column: targets[i].newColumn };
        const found = findByIdentity(rec, expected);
        if (found) newSelected.push({ sourceLine: found.sourceLine });
      });
      selectedKeys = newSelected;
      selectedKey = newSelected.length ? newSelected[newSelected.length - 1] : null;

      activePulldown = null;
      suppressNextExternalUpdate = true;
      vscode.postMessage({ type: 'applyEdit', text: sourceText });
      render();
    } catch (err) {
      vscode.postMessage({ type: 'error', message: err.message });
    }
  }

  // Task L10: batch-applies a PER-FIELD keyword transform across every
  // field in 'fields', in one source edit/one undo step - the keyword
  // counterpart to commitGroupEdit's position delta above, built on the
  // exact same identity-tracking reparse loop (see identityOf/
  // findByIdentity's own doc comment) since a keyword rewrite can add or
  // remove condition lines and shift every later field's sourceLine, same
  // as a position edit can. 'computeNewKeywords(field)' receives each
  // field freshly re-fetched from the live re-parsed model (its CURRENT
  // keywords, not a stale pre-batch snapshot) and returns that field's own
  // new keyword array - this is what lets the Style panel below apply the
  // SAME target color/attribute state to every selected field while still
  // preserving each field's own OTHER keywords (VALUES, EDTCDE, REFFLD,
  // etc.), rather than overwriting one field's keyword list onto another's.
  // Re-selects whichever of 'fields' were selected beforehand, same as
  // commitGroupEdit.
  function commitMultiFieldKeywordEdit(recordName, fields, computeNewKeywords) {
    if (sfgrReadOnlyBlocks()) return;
    try {
      const identities = fields.map(identityOf);
      const wasSelected = fields.map((f) => selectedKeys.some((k) => k.sourceLine === f.sourceLine));

      let lines = sourceText.split(/\\r\\n|\\r|\\n/);
      let currentModel = model;

      identities.forEach((id) => {
        const rec = currentModel.records.find((r) => r.name === recordName);
        const f = rec && findByIdentity(rec, id);
        if (!f) return;
        const newKeywords = computeNewKeywords(f);
        lines = DspfWriter.applyFieldUpdate(f, lines, { keywords: newKeywords });
        currentModel = parseSource(lines.join('\\n'));
      });

      if (scrbarGuardBlocks(lines)) { render(); return; }
      sourceText = lines.join('\\n');
      model = currentModel;

      const rec = model.records.find((r) => r.name === recordName);
      const newSelected = [];
      identities.forEach((id, i) => {
        if (!wasSelected[i] || !rec) return;
        const found = findByIdentity(rec, id);
        if (found) newSelected.push({ sourceLine: found.sourceLine });
      });
      selectedKeys = newSelected;
      selectedKey = newSelected.length ? newSelected[newSelected.length - 1] : null;

      activePulldown = null;
      suppressNextExternalUpdate = true;
      vscode.postMessage({ type: 'applyEdit', text: sourceText });
      render();
    } catch (err) {
      vscode.postMessage({ type: 'error', message: err.message });
    }
  }

  function findFieldBySourceLine(sourceLine) {
    for (const r of model.records) {
      const f = r.fields.find((x) => x.sourceLine === sourceLine);
      if (f) return { record: r, field: f };
    }
    return null;
  }

  // Task L10 selection helpers - see selectedKeys' own doc comment above for why
  // every selection site goes through these instead of assigning selectedKey
  // directly. Deliberately record-agnostic here (a block select never crosses
  // records on screen, since only one record is ever shown at a time - see
  // recordSelect's own change handler clearing the selection).
  function clearSelection() {
    selectedKey = null;
    selectedKeys = [];
  }
  function setSingleSelection(sourceLine) {
    selectedKey = sourceLine != null ? { sourceLine } : null;
    selectedKeys = sourceLine != null ? [{ sourceLine }] : [];
  }
  function toggleMultiSelection(sourceLine) {
    const idx = selectedKeys.findIndex((k) => k.sourceLine === sourceLine);
    if (idx === -1) selectedKeys = selectedKeys.concat([{ sourceLine }]);
    else selectedKeys = selectedKeys.filter((k) => k.sourceLine !== sourceLine);
    // Primary stays the most-recently-toggled-ON field; if the toggle just
    // removed the primary, fall back to whatever's left (or null if empty) -
    // same "last one standing" rule a rubber-band selection's own anchor uses.
    selectedKey = selectedKeys.length ? selectedKeys[selectedKeys.length - 1] : null;
  }
  // Adds every field under 'sourceLines' to the selection (used by rubber-band
  // drag-select) without disturbing fields already selected from a prior
  // shift/ctrl-click or an earlier drag pass over a different area.
  function addToMultiSelection(sourceLines) {
    sourceLines.forEach((sl) => {
      if (!selectedKeys.some((k) => k.sourceLine === sl)) selectedKeys = selectedKeys.concat([{ sourceLine: sl }]);
    });
    if (selectedKeys.length) selectedKey = selectedKeys[selectedKeys.length - 1];
  }
  // Resolves selectedKeys against the CURRENT model, same staleness guard
  // findFieldBySourceLine's own callers already need after any edit - dropping
  // (not erroring on) any sourceLine that no longer resolves, since a group
  // delete/move can legitimately shrink the live selection out from under a
  // still-open multi-select. Every returned entry belongs to the SAME record
  // (a block select never spans records - see this function's own callers).
  function getSelectedFields() {
    const seen = {};
    const out = [];
    selectedKeys.forEach((k) => {
      if (seen[k.sourceLine]) return;
      seen[k.sourceLine] = true;
      const found = findFieldBySourceLine(k.sourceLine);
      if (found) out.push(found);
    });
    return out;
  }

  // E11g1: the Properties panel for System/36 DSPF36 (SFGR) source, read-only until the panels that write it arrive
  // (E11g2 format, E11g3 field, E11g4 help). Shows what the source says, column numbers included, so the person can
  // check an entry against the manual while the preview is open.
  const SFGR_S_LABELS = [
    ['lowercase', 'Lowercase (format default)', '21'], ['returnInput', 'Return input', '22'], ['alarm', 'Sound alarm', '25 - 26'],
    ['enableFunctionKeys', 'Enable function keys', '27'], ['enableCommandKeys', 'Enable command keys', '28'],
    ['blinkCursor', 'Blink cursor', '29 - 30'], ['eraseInput', 'Erase input fields', '31 - 32'],
    ['overrideFields', 'Override fields', '33 - 34'], ['suppressInput', 'Suppress input', '35 - 36'],
    ['nullFill', 'Null fill', '37 - 38'], ['rightToLeft', 'Right-to-left display', '40']
  ];

  function sfgrRowsHtml(rows) {
    const esc = DspfEngine.escapeHtml;
    return '<table>' + rows.map((r) => '<tr><td>' + esc(r[0]) + '</td><td>' + (r[2] ? r[1] : esc(String(r[1]))) + '</td></tr>').join('') + '</table>';
  }

  function sfgrConditionText(kw) {
    return (kw.conditions || []).map((c) => c.indicators.map((i) => (i.not ? 'N' : '') + i.number).join(' ')).filter(Boolean).join(' / ');
  }

  // E11g2: the one way an SFGR edit reaches the source. apply(text) calls an SfgrWriter operation and returns its
  // result ({ ok, text, changed } or { ok: false, reason }); on success the new text replaces sourceText, is read again
  // and posted to the host like every other edit (the text editor's own undo and redo then cover it). Nothing here
  // goes through dspfWriter.js. Returns true when the edit was accepted (or changed nothing).
  function commitSfgrChange(apply, afterReparse, onRefused) {
    let result;
    try { result = apply(sourceText); } catch (err) { result = { ok: false, reason: err.message }; }
    if (!result || !result.ok) { if (onRefused) onRefused(result && result.reason ? result.reason : 'The edit was refused.'); return false; }
    if (!result.changed) return true;
    sourceText = result.text;
    model = parseSource(sourceText);
    activePulldown = null;
    suppressNextExternalUpdate = true;
    vscode.postMessage({ type: 'applyEdit', text: sourceText });
    if (afterReparse) afterReparse(result);
    render();
    return true;
  }

  const SFGR_FUNCTION_KEYS = [['1', 'Print'], ['2', 'Page Down'], ['3', 'Page Up'], ['4', 'Clear'], ['5', 'Help'], ['6', 'Home']];
  const SFGR_COMMAND_KEYS = 'ABCDEFGHIJKLMNPQRSTUVWXY'.split('');
  const SFGR_ENABLE_OPTIONS = [['', 'All keys (blank)'], ['Y', 'Only the keys in the mask (Y)'], ['N', 'All except the keys in the mask (N)'], ['R', 'Keep the previous setting (R)']];
  const SFGR_ENABLE_MEANING = {
    '': 'All of these keys are enabled; the mask is ignored.',
    Y: 'Only the keys marked below are enabled.',
    N: 'All keys are enabled except the ones marked below.',
    R: 'The setting of the previous format is kept; the mask is ignored.'
  };
  const SFGR_NAME_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#$@_';

  function sfgrColLabel(label, cols) {
    return DspfEngine.escapeHtml(label) + ' <span class="sfgr-col">(' + cols + ')</span>';
  }
  function sfgrSelectRow(key, label, cols, options, value) {
    const opts = options.map((o) => '<option value="' + DspfEngine.escapeHtml(o[0]) + '"' + (o[0] === value ? ' selected' : '') + '>' + DspfEngine.escapeHtml(o[1]) + '</option>').join('');
    return '<div class="field-row"><label>' + sfgrColLabel(label, cols) + '</label><select data-sfgr-key="' + key + '" data-sfgr-kind="select">' + opts + '</select></div>';
  }
  function sfgrCheckRow(key, label, cols, on) {
    return '<div class="field-row"><label><input type="checkbox" data-sfgr-key="' + key + '" data-sfgr-kind="check"' + (on ? ' checked' : '') + ' /> ' + sfgrColLabel(label, cols) + '</label></div>';
  }
  function sfgrTextRow(key, label, cols, value, width, hint) {
    return '<div class="field-row"><label>' + sfgrColLabel(label, cols) + '</label><input type="text" data-sfgr-key="' + key + '" data-sfgr-kind="text" maxlength="' + width + '" value="' + DspfEngine.escapeHtml(value) + '" />' + (hint ? '<div class="hint-small">' + DspfEngine.escapeHtml(hint) + '</div>' : '') + '</div>';
  }
  // A Y / N / indicator column: No (blank), Yes (Y) or an indicator 01 - 99. opts (E11g4, the help columns): yes and no
  // are what Yes and No write and read back (default Y and blank), noLabel / yesLabel rename them, noYes leaves Yes out
  // (a column where Y is an error).
  function sfgrIndicatorRow(key, label, cols, value, opts) {
    const o = opts || {};
    const yesWrites = o.yes === undefined ? 'Y' : o.yes;
    const noWrites = o.no === undefined ? '' : o.no;
    const v = (value || '').trim();
    let mode;
    if (v === '') mode = yesWrites === '' ? 'yes' : 'no';
    else if (v === yesWrites || (yesWrites === '' && v === 'Y')) mode = 'yes';
    else if (v === noWrites || (noWrites === '' && v === 'N')) mode = 'no';
    else mode = 'ind';
    if (o.noYes && mode === 'yes') mode = 'no';
    const box = mode === 'ind' ? v : '';
    const choices = [['no', o.noLabel || 'No']];
    if (!o.noYes) choices.push(['yes', o.yesLabel || 'Yes']);
    choices.push(['ind', 'Indicator']);
    const opt = choices.map((c) => '<option value="' + c[0] + '"' + (c[0] === mode ? ' selected' : '') + '>' + c[1] + '</option>').join('');
    return '<div class="field-row"><label>' + sfgrColLabel(label, cols) + '</label><div class="sfgr-ind-row">' +
      '<select data-sfgr-key="' + key + '" data-sfgr-kind="ind" data-sfgr-part="mode" data-sfgr-yes="' + DspfEngine.escapeHtml(yesWrites) + '" data-sfgr-no="' + DspfEngine.escapeHtml(noWrites) + '">' + opt + '</select>' +
      '<input type="text" maxlength="2" data-sfgr-key="' + key + '" data-sfgr-kind="ind" data-sfgr-part="box" value="' + DspfEngine.escapeHtml(box) + '" placeholder="01"' + (mode === 'ind' ? '' : ' style="display:none"') + ' /></div></div>';
  }
  function sfgrKeyButtons(maskText, fixed) {
    const present = new Set(maskText.split(''));
    return fixed.map((k) => {
      const ch = Array.isArray(k) ? k[0] : k;
      const title = Array.isArray(k) ? k[1] + ' key' : 'Command key ' + (SFGR_COMMAND_KEYS.indexOf(ch) + 1) + ' (CF' + (SFGR_COMMAND_KEYS.indexOf(ch) + 1 < 10 ? '0' : '') + (SFGR_COMMAND_KEYS.indexOf(ch) + 1) + ')';
      const small = Array.isArray(k) ? k[1] : 'CF' + (SFGR_COMMAND_KEYS.indexOf(ch) + 1);
      return '<button type="button" class="sfgr-key-btn' + (present.has(ch) ? ' on' : '') + '" data-sfgr-mask-char="' + ch + '" title="' + title + '" aria-pressed="' + (present.has(ch) ? 'true' : 'false') + '">' + ch + '<small>' + DspfEngine.escapeHtml(small) + '</small></button>';
    }).join('');
  }

  function renderSfgrFormatProps(rec) {
    const r = rec.sfgr;
    const v = r.values || {};
    const mask = ((r.keyMask && r.keyMask.text) || '').replace(/ /g, '');
    // E13c: a WSU key mask has only the Roll Up and Roll Down function keys
    const isWsu = r.dialect === 'wsu';
    const functionKeys = isWsu ? SFGR_FUNCTION_KEYS.filter((k) => k[0] === '2' || k[0] === '3') : SFGR_FUNCTION_KEYS;
    const known = new Set(functionKeys.map((k) => k[0]).concat(SFGR_COMMAND_KEYS));
    const stray = mask.split('').filter((c) => !known.has(c));
    const startText = r.startLineVariable ? 'V' : (r.startLine == null ? '' : String(r.startLine));
    const clearText = r.linesToClear == null ? '' : String(r.linesToClear);
    const fkMeaning = SFGR_ENABLE_MEANING[(v.enableFunctionKeys || '').trim()] || SFGR_ENABLE_MEANING[''];
    const ckMeaning = SFGR_ENABLE_MEANING[(v.enableCommandKeys || '').trim()] || SFGR_ENABLE_MEANING[''];
    let html = '<div class="sfgr-format-panel" data-sfgr-format="' + DspfEngine.escapeHtml(rec.name) + '">';
    html += '<div class="rename-error" id="sfgrFormatError"></div>';
    const fIndex = model.records.indexOf(rec);
    html += sfgrActionsHtml([
      ['duplicate', 'Duplicate format', false, 'Copy this format, with its fields, to just after it'],
      ['up', 'Move up', fIndex <= 0, 'Move this format before the previous one in the source'],
      ['down', 'Move down', fIndex >= model.records.length - 1, 'Move this format after the next one in the source'],
      ['paste', 'Paste', false, 'Paste the copied fields, constants or help areas into this format (Ctrl+V)'],
      ['addHelp', 'Add help area', false, 'Add a help area (H specification) to this format'],
      ['delete', 'Delete format', false, 'Delete this format and everything in it']
    ]);
    html += '<h3>Format</h3>';
    html += sfgrTextRow('name', 'Name', '7 - 14', rec.name, 8, 'Up to 8 characters: A - Z, 0 - 9, # $ @ _ ; the first not a digit.');
    html += sfgrTextRow('startLine', 'Start line', '17 - 18', startText, 2, 'Blank = line 1, 1 - ' + (r.columns132 ? '27' : '24') + ', or V = set by the program.');
    html += sfgrTextRow('linesToClear', 'Lines to clear', '19 - 20', clearText, 2, 'Blank = clear all, or 0 - ' + (r.columns132 ? '27' : '24') + ' lines from the start line.');
    if (!isWsu) {
      html += sfgrCheckRow('columns132', '132 columns', '39', !!r.columns132);
      html += sfgrCheckRow('rightToLeft', 'Right-to-left display', '40', (v.rightToLeft || '').trim() === 'Y');
    } else {
      html += sfgrTextRow('formatId', 'Format ID', '15 - 16', (v.formatId || '').trim(), 2, 'Two letters or digits the operator selects the display by; IJ, IW, EW, EJ for start and end displays.');
    }
    html += '<h3>Display control</h3>';
    html += sfgrSelectRow('lowercase', 'Lowercase (format default)', '21', [['', 'Uppercase only (blank)'], ['N', 'Uppercase only (N)'], ['Y', 'Lowercase allowed (Y)']], (v.lowercase || '').trim());
    html += sfgrSelectRow('returnInput', 'Return input', '22', [['', 'Always (blank)'], ['Y', 'Always (Y)'], ['N', 'Only if data was typed (N)']], (v.returnInput || '').trim());
    html += sfgrIndicatorRow('alarm', 'Sound alarm', '25 - 26', v.alarm);
    html += sfgrIndicatorRow('blinkCursor', 'Blink cursor', '29 - 30', v.blinkCursor);
    if (!isWsu) {
      html += sfgrIndicatorRow('eraseInput', 'Erase input fields', '31 - 32', v.eraseInput);
      html += sfgrIndicatorRow('overrideFields', 'Override fields', '33 - 34', v.overrideFields);
      html += sfgrIndicatorRow('suppressInput', 'Suppress input', '35 - 36', v.suppressInput);
    }
    html += sfgrIndicatorRow('nullFill', 'Null fill', '37 - 38', v.nullFill);
    if (isWsu) {
      const yn = (key, label, column, blank) => sfgrSelectRow(key, label, column, [['', blank], ['Y', 'Yes (Y)'], ['N', 'No (N)']], (v[key] || '').trim());
      html += yn('resetKeyboard', 'Reset keyboard', '23 - 24', 'Yes (blank)');
      html += '<h3>Sequence and modes</h3>';
      html += yn('start', 'Start of a sequence', '41', 'Default (blank)');
      html += yn('end', 'End of a sequence', '42', 'No (blank)');
      html += yn('entryRequired', 'Entry required', '43', 'No (blank)');
      html += yn('repeat', 'Repeat', '44', 'No (blank)');
      html += sfgrSelectRow('priority', 'Priority', '46', [['', '0 (blank)'], ['0', '0 - least often'], ['1', '1'], ['2', '2'], ['3', '3 - most often']], (v.priority || '').trim());
      html += yn('preprocess', 'Preprocess', '47', 'No (blank)');
      html += sfgrTextRow('reviewIndicators', 'Review mode indicators', '48 - 53', (v.reviewIndicators || '').trim(), 6, 'Up to three indicators 01 - 89, typed together, for example 0102.');
      html += sfgrTextRow('insertIndicators', 'Insert mode indicators', '54 - 59', (v.insertIndicators || '').trim(), 6, 'Each must also be a review mode indicator.');
    }
    html += '<h3>Keys</h3>';
    html += sfgrSelectRow('enableFunctionKeys', 'Enable function keys', '27', SFGR_ENABLE_OPTIONS, (v.enableFunctionKeys || '').trim());
    html += '<div class="hint-small">' + DspfEngine.escapeHtml(fkMeaning) + '</div>';
    html += '<div class="sfgr-key-grid" id="sfgrFunctionKeys">' + sfgrKeyButtons(mask, functionKeys) + '</div>';
    html += sfgrSelectRow('enableCommandKeys', 'Enable command keys', '28', SFGR_ENABLE_OPTIONS, (v.enableCommandKeys || '').trim());
    html += '<div class="hint-small">' + DspfEngine.escapeHtml(ckMeaning) + '</div>';
    html += '<div class="sfgr-key-grid" id="sfgrCommandKeys">' + sfgrKeyButtons(mask, SFGR_COMMAND_KEYS) + '</div>';
    if (stray.length) html += '<div class="sfgr-key-grid"><span class="hint-small">Not a key (kept as written): </span>' + stray.map((c) => '<button type="button" class="sfgr-key-btn invalid on" data-sfgr-mask-char="' + DspfEngine.escapeHtml(c) + '" title="Click to remove">' + DspfEngine.escapeHtml(c) + '</button>').join('') + '</div>';
    if (mask.length > 1) {
      html += '<div class="hint-small">Order in the mask (it carries no meaning for the display; drag a key, or Shift+Left / Shift+Right on it):</div>';
      html += '<div class="sfgr-mask-order" id="sfgrMaskOrder">' + mask.split('').map((c, i) =>
        '<button type="button" class="sfgr-mask-chip' + (known.has(c) ? '' : ' invalid') + '" draggable="true" data-sfgr-chip="' + i + '" title="Drag to reorder, or Shift+Left / Shift+Right">' + DspfEngine.escapeHtml(c) + '</button>').join('') + '</div>';
    }
    html += '<div class="hint-small">Key mask (64 - 79): <code id="sfgrMaskText">' + DspfEngine.escapeHtml(mask || '(empty)') + '</code></div>';
    html += '<h3>Help areas (H)</h3>';
    if ((r.help || []).length) {
      html += (r.help || []).map((h) => {
        const hv = h.values || {};
        const area = h.upperLeft && h.lowerRight ? 'row ' + h.upperLeft.row + ' col ' + h.upperLeft.column + ' to row ' + h.lowerRight.row + ' col ' + h.lowerRight.column : 'null area';
        return '<div class="sfgr-help-row" role="button" tabindex="0" data-sfgr-help-line="' + h.line + '"><b>' + DspfEngine.escapeHtml(hv.name || '(no name)') + '</b> <span class="hint-small">' + DspfEngine.escapeHtml((hv.onlineDocument === 'Y' ? 'online document' : 'help format') + ', ' + area) + '</span></div>';
      }).join('');
    } else html += '<div class="hint-small">None. This format has no H specification.</div>';
    if ((r.passThrough || []).length) {
      html += '<h3>*DDS blocks (locked)</h3><div class="hint-small">User DDS passed to the generated display file. Kept exactly as written; the designer does not edit it.</div>';
      html += (r.passThrough || []).map((b) => '<div class="sfgr-dds-block" data-sfgr-dds-line="' + b.line + '"><span class="sfgr-lock" aria-hidden="true">&#128274;</span> lines ' + b.line + (b.endLine > b.line ? ' - ' + b.endLine : '') + '<pre>' + DspfEngine.escapeHtml((b.ddsLines || []).join(String.fromCharCode(10))) + '</pre></div>').join('');
    }
    html += '<h3>Source</h3><table><tr><td>Source lines</td><td>' + r.sourceLine + (r.endLine > r.sourceLine ? ' - ' + r.endLine : '') + '</td></tr><tr><td>Help areas (H)</td><td>' + (r.help || []).length + '</td></tr><tr><td>*DDS blocks</td><td>' + (r.passThrough || []).length + '</td></tr></table>';
    html += '</div>';
    propsBody.innerHTML = html;
    wireSfgrFormatProps(rec);
    wireSfgrActions(propsBody.querySelector('.sfgr-format-panel'), {
      duplicate: () => sfgrDuplicateFormat(rec),
      up: () => sfgrMoveFormat(rec, -1),
      down: () => sfgrMoveFormat(rec, 1),
      addHelp: () => sfgrAddHelpArea(rec),
      paste: () => sfgrPasteEntries('sfgrFormatError'),
      delete: () => sfgrDeleteFormat(rec)
    });
  }

  // The value to write for a format column from what the person typed, or { error }.
  function sfgrFormatValue(rec, key, raw) {
    const maxLine = rec.sfgr.columns132 ? 27 : 24;
    if (key === 'name') {
      const name = String(raw).trim().toUpperCase();
      if (!name) return { error: 'Enter a format name.' };
      if (name.length > 8) return { error: 'A format name is up to 8 characters.' };
      if (name.split('').some((c) => SFGR_NAME_CHARS.indexOf(c) < 0)) return { error: 'A format name uses A - Z, 0 - 9, # $ @ and _ only.' };
      if ('0123456789'.indexOf(name.charAt(0)) >= 0 || name.charAt(0) === '_') return { error: 'A format name starts with A - Z, # $ or @.' };
      if (model.records.some((o) => o !== rec && o.name === name)) return { error: 'A format named ' + name + ' already exists.' };
      return { value: name };
    }
    if (key === 'startLine') {
      const t = String(raw).trim().toUpperCase();
      if (t === '' || t === 'V') return { value: t };
      const n = Number(t);
      if (!/^[0-9]+$/.test(t) || n < 1 || n > maxLine) return { error: 'Start line is blank, V, or 1 - ' + maxLine + '.' };
      return { value: n };
    }
    if (key === 'formatId') {
      const t = String(raw).trim().toUpperCase();
      if (t !== '' && (t === 'ES' || t.length !== 2 || t.split('').some((c) => SFGR_NAME_CHARS.indexOf(c) < 0 || c === '_'))) return { error: 'A format ID is blank or two letters or digits (not ES).' };
      return { value: t };
    }
    if (key === 'reviewIndicators' || key === 'insertIndicators') {
      const t = String(raw).split(' ').join('');
      const pairs = t.match(/../g) || [];
      if (t.length > 6 || t.length % 2 || pairs.some((p) => !(Number(p) >= 1 && Number(p) <= 89) || p.split('').some((c) => '0123456789'.indexOf(c) < 0))) {
        return { error: 'Up to three indicators 01 - 89, two digits each.' };
      }
      return { value: t };
    }
    if (key === 'linesToClear') {
      const t = String(raw).trim();
      if (t === '') return { value: '' };
      const n = Number(t);
      if (!/^[0-9]+$/.test(t) || n > maxLine) return { error: 'Lines to clear is blank, or 0 - ' + maxLine + '.' };
      return { value: n };
    }
    return { value: raw };
  }

  function sfgrSetFormatValue(rec, key, raw) {
    const errorEl = document.getElementById('sfgrFormatError');
    if (errorEl) errorEl.textContent = '';
    const checked = sfgrFormatValue(rec, key, raw);
    if (checked.error) { if (errorEl) errorEl.textContent = checked.error; return false; }
    const ok = commitSfgrChange(
      (text) => SfgrWriter.setValue(text, { line: rec.sfgr.sourceLine }, key, checked.value),
      () => { if (key === 'name') { rebuildRecordSelect(); recordSelect.value = checked.value; } },
      (reason) => { if (errorEl) errorEl.textContent = reason; }
    );
    return ok;
  }

  // One change handler for the controls of an SFGR panel (check, indicator, select, text, textarea): each reports its
  // column key and the value to write to setValue(key, value). Used by the format panel and the field panel.
  function wireSfgrControls(root, errorId, setValue) {
    const indicatorValue = (key) => {
      const mode = root.querySelector('[data-sfgr-key="' + key + '"][data-sfgr-part="mode"]');
      const box = root.querySelector('[data-sfgr-key="' + key + '"][data-sfgr-part="box"]');
      if (mode.value === 'no') return mode.getAttribute('data-sfgr-no') || '';
      if (mode.value === 'yes') { const y = mode.getAttribute('data-sfgr-yes'); return y === null ? 'Y' : y; }
      const t = box.value.trim();
      const errorEl = document.getElementById(errorId);
      if (!/^[0-9]{1,2}$/.test(t) || Number(t) < 1) { if (errorEl) errorEl.textContent = 'Type an indicator 01 - 99.'; return undefined; }
      return Number(t);
    };
    root.addEventListener('change', (e) => {
      const el = e.target;
      const key = el.getAttribute && el.getAttribute('data-sfgr-key');
      if (!key) return;
      const kind = el.getAttribute('data-sfgr-kind');
      if (kind === 'check') { setValue(key, el.checked ? 'Y' : ''); return; }
      if (kind === 'ind') {
        if (el.getAttribute('data-sfgr-part') === 'mode') {
          const box = root.querySelector('[data-sfgr-key="' + key + '"][data-sfgr-part="box"]');
          box.style.display = el.value === 'ind' ? '' : 'none';
          if (el.value === 'ind') { box.focus(); return; }
        }
        const value = indicatorValue(key);
        if (value !== undefined) setValue(key, value);
        return;
      }
      setValue(key, el.value);
    });
  }

  let sfgrMaskFocus = -1;   // the key chip to focus after a reorder re-renders the panel (E12g)

  function wireSfgrFormatProps(rec) {
    const root = propsBody.querySelector('.sfgr-format-panel');
    if (!root) return;
    sfgrAttachRawSection(root, rec.sfgr.sourceLine);
    sfgrAttachRawFormatSection(root, rec);
    wireSfgrControls(root, 'sfgrFormatError', (key, value) => sfgrSetFormatValue(rec, key, value));
    root.querySelectorAll('[data-sfgr-help-line]').forEach((row) => {
      const open = () => { selectedHelpSourceLine = parseInt(row.getAttribute('data-sfgr-help-line'), 10); renderProps(rec.name); };
      row.addEventListener('click', open);
      row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    });
    // E12g: reorder the keys of the mask by drag or Shift+Left / Shift+Right; one setValue, one undo step
    const order = root.querySelector('#sfgrMaskOrder');
    if (order) {
      const chips = Array.from(order.querySelectorAll('[data-sfgr-chip]'));
      const maskNow = () => ((rec.sfgr.keyMask && rec.sfgr.keyMask.text) || '').replace(/ /g, '');
      const moveKey = (from, to) => {
        const chars = maskNow().split('');
        if (from === to || from < 0 || to < 0 || from >= chars.length || to >= chars.length) return false;
        const moved = chars.splice(from, 1)[0];
        chars.splice(to, 0, moved);
        sfgrMaskFocus = to;
        return sfgrSetFormatValue(rec, 'keyMask', chars.join(''));
      };
      let dragFrom = -1;
      chips.forEach((chip) => {
        const i = parseInt(chip.getAttribute('data-sfgr-chip'), 10);
        chip.addEventListener('dragstart', (e) => {
          dragFrom = i;
          chip.classList.add('dragging');
          if (e.dataTransfer) { try { e.dataTransfer.setData('text/plain', String(i)); e.dataTransfer.effectAllowed = 'move'; } catch (err) { /* a drag without data is fine */ } }
        });
        chip.addEventListener('dragend', () => { dragFrom = -1; chips.forEach((c) => c.classList.remove('dragging', 'over')); });
        chip.addEventListener('dragover', (e) => { if (dragFrom >= 0) { e.preventDefault(); chip.classList.add('over'); } });
        chip.addEventListener('dragleave', () => chip.classList.remove('over'));
        chip.addEventListener('drop', (e) => {
          e.preventDefault();
          const from = dragFrom;
          dragFrom = -1;
          chips.forEach((c) => c.classList.remove('dragging', 'over'));
          if (from >= 0) moveKey(from, i);
        });
        chip.addEventListener('keydown', (e) => {
          if (!e.shiftKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
          e.preventDefault();
          moveKey(i, i + (e.key === 'ArrowLeft' ? -1 : 1));
        });
      });
      if (sfgrMaskFocus >= 0 && chips[sfgrMaskFocus]) chips[sfgrMaskFocus].focus();
      sfgrMaskFocus = -1;
    }
    root.addEventListener('click', (e) => {
      const btn = e.target.closest ? e.target.closest('[data-sfgr-mask-char]') : null;
      if (!btn) return;
      const ch = btn.getAttribute('data-sfgr-mask-char');
      const current = ((rec.sfgr.keyMask && rec.sfgr.keyMask.text) || '').replace(/ /g, '');
      let next;
      if (current.indexOf(ch) >= 0) next = current.split('').filter((c) => c !== ch).join('');
      else next = current + ch;
      const errorEl = document.getElementById('sfgrFormatError');
      if (errorEl) errorEl.textContent = '';
      if (next.length > 16) { if (errorEl) errorEl.textContent = 'The key mask holds up to 16 characters (columns 64 - 79).'; return; }
      sfgrSetFormatValue(rec, 'keyMask', next);
    });
  }

  // ---- E11g3: the field and constant (D specification) panel --------------------------------------------------------

  const SFGR_DATA_TYPES = [
    ['', 'Any (blank)'], ['B', 'Any (B)'], ['A', 'Alphabetic (A)'], ['M', 'Alphabetic, numeric shift (M)'], ['N', 'Numeric (N)'],
    ['S', 'Signed numeric (S)'], ['R', 'Magnetic stripe (R)'], ['Z', 'Right-to-left (Z)'], ['D', 'Digits only (D)'], ['K', 'Katakana (K)'],
    ['E', 'DBCS (E)'], ['F', 'DBCS (F)'], ['O', 'DBCS (O)'], ['X', 'DBCS (X)']
  ];
  const SFGR_MESSAGE_MEMBERS = [['', 'U1 (blank)'], ['U1', 'U1'], ['U2', 'U2'], ['P1', 'P1'], ['P2', 'P2'], ['M1', 'M1'], ['M2', 'M2']];
  const SFGR_CONSTANT_FIRST = 23, SFGR_CONSTANT_NEXT = 73;

  // The D entry of the source that starts at line, read from the page's own text.
  function sfgrDEntry(line) {
    const parsed = SfgrParser.parse(sourceText);
    for (let i = 0; i < parsed.entries.length; i++) if (parsed.entries[i].kind === 'D' && parsed.entries[i].line === line) return parsed.entries[i];
    return null;
  }

  // The value to write for a D column from what the person typed, or { error }. columns132: the format's width.
  function sfgrFieldValue(columns132, key, raw) {
    const t = String(raw == null ? '' : raw).trim();
    if (key === 'name') {
      const name = t.toUpperCase();
      if (name.length > 8) return { error: 'A field name is up to 8 characters.' };
      if (name.indexOf(' ') >= 0) return { error: 'A field name has no blanks in it.' };
      return { value: name };
    }
    if (key === 'length') {
      if (t === '') return { value: '' };
      const max = columns132 ? 3563 : 1919;
      if (!/^[0-9]+$/.test(t) || Number(t) < 1 || Number(t) > max) return { error: 'Length is blank, or 1 - ' + max + '.' };
      return { value: Number(t) };
    }
    if (key === 'line') {
      const max = columns132 ? 27 : 24;
      if (!/^[0-9]+$/.test(t) || Number(t) < 1 || Number(t) > max) return { error: 'Line is 1 - ' + max + ' (relative to the start line).' };
      return { value: Number(t) };
    }
    if (key === 'column') {
      const max = columns132 ? 132 : 80;
      let n = null;
      if (/^[0-9]+$/.test(t)) n = Number(t);
      else if (/^[A-Da-d][0-9]$/.test(t)) n = 100 + (t.toUpperCase().charCodeAt(0) - 65) * 10 + Number(t.charAt(1));
      if (n === null || n < 1 || n > max) return { error: 'Column is 1 - ' + max + (columns132 ? ' (100 and over may be typed as A0 - D2).' : '.') };
      return { value: n };
    }
    if (key === 'dataType') {
      if (!SFGR_DATA_TYPES.some((o) => o[0] === t)) return { error: 'That is not a data type SFGR defines.' };
      return { value: t };
    }
    if (key === 'selfCheck') {
      if (['', 'T', 'E'].indexOf(t) < 0) return { error: 'Self-check is blank, T (modulus 10) or E (modulus 11).' };
      return { value: t };
    }
    if (key === 'adjustFill') {
      if (['', 'Z', 'B'].indexOf(t) < 0) return { error: 'Adjust/fill is blank, Z or B.' };
      return { value: t };
    }
    // E13f: the array columns of a WSU D specification, each with a fixed width
    if (key === 'elements') {
      if (!/^[0-9]{1,2}$/.test(t) || Number(t) < 1) return { error: 'Elements per row or column is 1 - 99.' };
      return { value: t.length < 2 ? '0' + t : t };
    }
    if (key === 'fill') {
      if (t !== 'R' && t !== 'C') return { error: 'Fill direction is R or C.' };
      return { value: t };
    }
    if (key === 'skip') {
      if (!/^[0-9]$/.test(t)) return { error: 'Line skip is one digit.' };
      return { value: t };
    }
    if (key === 'space') {
      if (!/^[0-9]{1,2}$/.test(t)) return { error: 'Column space is 0 - 99.' };
      return { value: t.length < 2 ? '0' + t : t };
    }
    if (key === 'constantType') {
      if (['', 'C', 'M'].indexOf(t) < 0) return { error: 'Constant type is blank, C or M.' };
      return { value: t };
    }
    return { value: raw };
  }

  // Advisory notes from the combinations the manual states (not refusals: E11j owns the rule checks).
  function sfgrFieldNotes(v) {
    const on = (x) => (x || '').trim() !== '' && (x || '').trim() !== 'N';
    const notes = [];
    const input = (v.inputAllowed || '').trim() === 'Y';
    if (on(v.nondisplay) && (on(v.highIntensity) || on(v.reverseImage) || on(v.underline))) notes.push('Nondisplay with high intensity, reverse image or underline is nondisplay only.');
    else if (on(v.highIntensity) && on(v.reverseImage) && on(v.underline)) notes.push('High intensity, reverse image and underline together draw the field as nondisplay.');
    if (on(v.protect) && !input) notes.push('Protect applies to input fields only.');
    if ((v.lowercase || '').trim() === 'Y' && !input) notes.push('Lowercase applies to input fields only.');
    if ((v.lowercase || '').trim() === 'Y' && ['N', 'S', 'D'].indexOf((v.dataType || '').trim()) >= 0) notes.push('Lowercase does not apply to a numeric field.');
    if ((v.adjustFill || '').trim() !== '' && (v.mandatoryFill || '').trim() === 'Y') notes.push('Adjust/fill is not allowed with mandatory fill.');
    if ((v.adjustFill || '').trim() !== '' && (v.controlledExit || '').trim() !== 'Y') notes.push('Adjust/fill implies controlled field exit.');
    return notes;
  }

  // E13b: the constant types of a WSU D specification
  const SFGR_WSU_CONSTANT_TYPES = [['', 'None (blank)'], ['C', 'Initial value (C)'], ['D', 'Initial value, name as prompt (D)'],
    ['P', 'Prompt in apostrophes (P)'], ['F', 'Name as prompt (F)'], ['M', 'Message (M)']];

  function renderSfgrFieldProps(found) {
    const esc = DspfEngine.escapeHtml;
    const f = found.field;
    const sf = f.sfgr;
    const rf = found.record.sfgr || {};
    const entry = sfgrDEntry(sf.line);
    if (!entry) { propsBody.innerHTML = '<div class="empty-state">This entry is no longer in the source.</div>'; return; }
    const v = entry.values;
    const isConstant = entry.role === 'constant';
    const isMessage = (v.constantType || '').trim() === 'M';
    const startLine = rf.startLine == null ? 1 : rf.startLine;
    const maxLine = rf.columns132 ? 27 : 24;
    const maxColumn = rf.columns132 ? 132 : 80;
    const rawConstant = entry.constantText || '';
    const hasShift = /[\u000e\u000f]/.test(rawConstant) || !!entry.shiftJoins;
    const text = rawConstant.replace(/[\u000e\u000f]/g, ' ');
    const pieces = text.length <= SFGR_CONSTANT_FIRST ? 1 : 1 + Math.ceil((text.length - SFGR_CONSTANT_FIRST) / SFGR_CONSTANT_NEXT);
    const usageWords = [];
    if ((v.inputAllowed || '').trim() === 'Y') usageWords.push('input');
    if ((v.output || '').trim() !== '' && (v.output || '').trim() !== 'N') usageWords.push('output');
    let html = '<div class="sfgr-field-panel" data-sfgr-line="' + sf.line + '">';
    html += '<div class="rename-error" id="sfgrFieldError"></div>';
    const siblings = sfgrSiblingsOf(found.record);
    const at = siblings.findIndex((x) => x.line === sf.line);
    html += sfgrActionsHtml([
      ['duplicate', 'Duplicate', false, 'Copy this entry to just after it (Ctrl+D)'],
      ['copy', 'Copy', false, 'Copy this entry to paste into a format (Ctrl+C)'],
      ['cut', 'Cut', false, 'Copy this entry and remove it (Ctrl+X)'],
      ['earlier', 'Move earlier', at <= 0, 'Move this entry before the previous one in the source'],
      ['later', 'Move later', at < 0 || at >= siblings.length - 1, 'Move this entry after the next one in the source'],
      ['delete', 'Delete', false, 'Delete this entry (Delete key)']
    ]);
    html += '<h3>' + (isConstant ? 'Constant' : 'Field') + '</h3>';
    const isWsu = entry.dialect === 'wsu';
    html += sfgrTextRow('name', 'Name', isWsu ? '7 - 12' : '7 - 14', v.name || '', isWsu ? 6 : 8, isWsu ? 'WSU: up to 6 characters.' : 'Up to 8 characters; a reference for the program only.');
    if (entry.array) {
      // E13a: a WSU array has no length on its D specification; it is read from the E specification
      // E13f: the array columns; the element length is on the E specification of the program
      html += '<h3>Array</h3>';
      html += sfgrTextRow('elements', 'Elements per row or column', '13 - 14', v.elements || '', 2, '1 - 99.');
      html += sfgrSelectRow('fill', 'Fill direction', '15', [['R', 'Across the rows (R)'], ['C', 'Down the columns (C)']], v.fill || '');
      html += sfgrTextRow('skip', 'Line skip', '16', v.skip || '', 1, 'Lines between the rows, 0 - 9.');
      html += sfgrTextRow('space', 'Column space', '17 - 18', v.space || '', 2, 'Columns between elements, 0 - 99.');
      html += '<div class="sfgr-note">The element length comes from the E specification of ' + esc(v.name || 'the array') + '.</div>';
    } else if (isWsu && !v.length) {
      // E13e: where the length of a WSU field comes from
      const size = sf.size;
      html += '<div class="sfgr-note" id="sfgrWsuLength">' + (!v.name ? 'A WSU constant is as long as its text.'
        : size ? 'Length ' + size.length + (size.decimals === null ? '' : ', ' + size.decimals + ' decimals') + ', from ' +
          (size.from === 'C' ? 'a C specification.' : size.from === 'I' ? 'an I specification.' : 'the reserved field.')
        : 'Length not known: no C specification here and no I specification in a file definition member next to this file gives it.') + '</div>';
    } else {
      html += sfgrTextRow('length', 'Length', '15 - 18', v.length || '', 4, 'Blank, or 1 - ' + (rf.columns132 ? '3563' : '1919') + '.');
    }
    html += sfgrTextRow('line', 'Line', '19 - 20', v.line || '', 2, '1 - ' + maxLine + ', relative to the start line (screen row ' + (startLine + (entry.numbers.line || 1) - 1) + ').');
    html += sfgrTextRow('column', 'Column', '21 - 22', v.column || '', 2, '1 - ' + maxColumn + (rf.columns132 ? ' (100 and over as A0 - D2)' : '') + '. Leave a blank before each field for its attribute byte.');
    html += sfgrIndicatorRow('output', 'Output data', '23 - 24', v.output);
    html += sfgrCheckRow('inputAllowed', 'Input allowed', '26', (v.inputAllowed || '').trim() === 'Y');
    html += '<div class="hint-small">Usage: ' + (usageWords.length ? usageWords.join(' and ') : 'neither (no output, no input)') + '</div>';
    // E13d: WSU has an edit code, fewer data types and no Dup key
    if (isWsu) html += sfgrSelectRow('editCode', 'Edit code', '25', [['', 'None (blank)'], ['J', 'Commas, point, minus (J)'], ['Y', 'Date slashes (Y)'], ['Z', 'Zero suppress (Z)']], (v.editCode || '').trim());
    html += sfgrSelectRow('dataType', 'Data type', '27', isWsu ? SFGR_DATA_TYPES.filter((o) => ['M', 'R', 'Z'].indexOf(o[0]) < 0) : SFGR_DATA_TYPES, (v.dataType || '').trim());
    html += '<h3>Input checks</h3>';
    html += sfgrCheckRow('mandatoryFill', 'Mandatory fill', '28', (v.mandatoryFill || '').trim() === 'Y');
    html += sfgrCheckRow('mandatoryEntry', 'Mandatory entry', '29', (v.mandatoryEntry || '').trim() === 'Y');
    html += sfgrSelectRow('selfCheck', 'Self-check', '30', [['', 'None (blank)'], ['T', 'Modulus 10 (T)'], ['E', 'Modulus 11 (E)']], (v.selfCheck || '').trim());
    html += sfgrSelectRow('adjustFill', 'Adjust / fill', '31', [['', 'None (blank)'], ['Z', 'Right-justify, zero fill (Z)'], ['B', 'Right-justify, blank fill (B)']], (v.adjustFill || '').trim());
    if (!isWsu) html += sfgrCheckRow('dupKey', 'Enable Dup key', '34', (v.dupKey || '').trim() === 'Y');
    html += sfgrCheckRow('controlledExit', 'Controlled field exit', '35', (v.controlledExit || '').trim() === 'Y');
    html += sfgrCheckRow('autoAdvance', 'Automatic record advance', '36', (v.autoAdvance || '').trim() === 'Y');
    html += '<h3>Attributes</h3>';
    html += sfgrIndicatorRow('positionCursor', 'Position cursor', '32 - 33', v.positionCursor);
    html += sfgrIndicatorRow('protect', 'Protect', '37 - 38', v.protect);
    html += sfgrIndicatorRow('highIntensity', 'High intensity', '39 - 40', v.highIntensity);
    html += sfgrIndicatorRow('blink', 'Blink', '41 - 42', v.blink);
    html += sfgrIndicatorRow('nondisplay', 'Nondisplay', '43 - 44', v.nondisplay);
    html += sfgrIndicatorRow('reverseImage', 'Reverse image', '45 - 46', v.reverseImage);
    html += sfgrIndicatorRow('underline', 'Underline', '47 - 48', v.underline);
    html += sfgrCheckRow('columnSeparators', 'Column separators', '49', (v.columnSeparators || '').trim() === 'Y');
    html += sfgrCheckRow('lowercase', 'Lowercase', '51', (v.lowercase || '').trim() === 'Y');
    const notes = sfgrFieldNotes(v);
    if (notes.length) html += notes.map((n) => '<div class="sfgr-note">' + esc(n) + '</div>').join('');
    html += '<h3>Constant</h3>';
    html += sfgrSelectRow('constantType', 'Constant type', '56', isWsu ? SFGR_WSU_CONSTANT_TYPES : [['', 'None - a field (blank)'], ['C', 'Constant text (C)'], ['M', 'Message (M)']], (v.constantType || '').trim());
    if (isMessage) {
      const id = (v.constantData || '').slice(0, 4).trim();
      html += '<div class="field-row"><label>' + sfgrColLabel('Message id', '57 - 60') + '</label><input type="text" maxlength="4" data-sfgr-key="messageId" data-sfgr-kind="message" value="' + esc(id) + '" /></div>';
      const member = (v.constantData || '').slice(4, 6).trim();
      html += sfgrSelectRow('messageMember', 'Message member', '61 - 62', SFGR_MESSAGE_MEMBERS, member);
    } else {
      html += '<div class="field-row"><label>' + sfgrColLabel('Constant text', isWsu ? '57 - 79, then 7 - 79 on one continuation line' : '57 - 79, then 7 - 79 on each continuation line') + '</label><textarea data-sfgr-key="constantText" data-sfgr-kind="constant" rows="3"' + (hasShift ? ' readonly' : '') + '>' + esc(text) + '</textarea>' +
        (hasShift ? '<div class="hint-small" id="sfgrShiftNote">This constant holds DBCS shift characters (SO / SI), shown here as blanks. Edit it in Raw source below, where they are kept as written.</div>' : '') +
        '<div class="hint-small" id="sfgrConstantCount">' + text.length + ' character' + (text.length === 1 ? '' : 's') + ' on ' + pieces + ' source line' + (pieces === 1 ? '' : 's') + ' (the first holds ' + SFGR_CONSTANT_FIRST + (isWsu ? ', the one continuation ' : ', each continuation ') + SFGR_CONSTANT_NEXT + ').</div></div>';
    }
    html += '<h3>Source</h3>';
    html += sfgrRowsHtml([
      ['Source lines', sf.endLine > sf.line ? sf.line + ' - ' + sf.endLine + ' (continued)' : String(sf.line)],
      ['Line / column', 'line ' + f.location.line + ', column ' + f.location.column + ' (row ' + (startLine + f.location.line - 1) + ' on the screen)'],
      ['DDS data type', f.dataType || '(none)']
    ]);
    html += '</div>';
    propsBody.innerHTML = html;
    wireSfgrFieldProps(found.record.sfgr.columns132, sf.line, entry);
    const panel = propsBody.querySelector('.sfgr-field-panel');
    wireSfgrActions(panel, {
      duplicate: () => sfgrDuplicateEntry(sf.line, 'sfgrFieldError', false),
      copy: () => sfgrCopyEntries(false),
      cut: () => sfgrCopyEntries(true),
      earlier: () => { if (at > 0) sfgrMoveEntry(sf.line, { before: { line: siblings[at - 1].line } }, 'sfgrFieldError'); },
      later: () => { if (at >= 0 && at < siblings.length - 1) sfgrMoveEntry(sf.line, { after: { line: siblings[at + 1].endLine } }, 'sfgrFieldError'); },
      delete: () => sfgrDeleteEntries([sf.line], 'sfgrFieldError')
    });
  }

  function sfgrSetFieldValue(columns132, line, key, raw) {
    const errorEl = document.getElementById('sfgrFieldError');
    if (errorEl) errorEl.textContent = '';
    const refused = (reason) => { if (errorEl) errorEl.textContent = reason; };
    const checked = sfgrFieldValue(columns132, key, raw);
    if (checked.error) { refused(checked.error); return false; }
    const entry = sfgrDEntry(line);
    if (!entry) { refused('This entry is no longer in the source.'); return false; }
    if (key === 'constantType' && checked.value === '' && (entry.constantText || '') !== '') {
      refused('Clear the constant text first: a field has nothing in columns 57 - 79.');
      return false;
    }
    return commitSfgrChange((text) => SfgrWriter.setValue(text, { line: line }, key, checked.value), null, refused);
  }

  function sfgrSetConstantText(line, value) {
    const errorEl = document.getElementById('sfgrFieldError');
    if (errorEl) errorEl.textContent = '';
    const refused = (reason) => { if (errorEl) errorEl.textContent = reason; };
    if (value.indexOf(String.fromCharCode(10)) >= 0 || value.indexOf(String.fromCharCode(13)) >= 0) { refused('A constant is one line of text; line breaks are not allowed.'); return false; }
    return commitSfgrChange((text) => SfgrWriter.setConstant(text, { line: line }, value), null, refused);
  }

  // A message constant: columns 57 - 60 hold the id, 61 - 62 the member; both go through setConstant as one text.
  function sfgrSetMessage(line, part, value) {
    const errorEl = document.getElementById('sfgrFieldError');
    if (errorEl) errorEl.textContent = '';
    const refused = (reason) => { if (errorEl) errorEl.textContent = reason; };
    const entry = sfgrDEntry(line);
    if (!entry) { refused('This entry is no longer in the source.'); return false; }
    const data = entry.values.constantData || '';
    let id = data.slice(0, 4).trim();
    let member = data.slice(4, 6).trim();
    if (part === 'id') {
      id = String(value).trim().toUpperCase();
      if (id === '') { refused('Enter a message id (up to 4 characters).'); return false; }
      if (id.length > 4 || id.indexOf(' ') >= 0) { refused('A message id is up to 4 characters, no blanks.'); return false; }
    } else {
      if (!SFGR_MESSAGE_MEMBERS.some((o) => o[0] === value)) { refused('The member is U1, U2, P1, P2, M1 or M2.'); return false; }
      member = value;
    }
    const composed = member ? id + new Array(5 - id.length).join(' ') + member : id;
    return commitSfgrChange((text) => SfgrWriter.setConstant(text, { line: line }, composed), null, refused);
  }

  function wireSfgrFieldProps(columns132, line, entry) {
    const root = propsBody.querySelector('.sfgr-field-panel');
    if (!root) return;
    sfgrAttachRawSection(root, line);
    wireSfgrControls(root, 'sfgrFieldError', (key, value) => {
      if (key === 'constantText') return sfgrSetConstantText(line, value);
      if (key === 'messageId') return sfgrSetMessage(line, 'id', value);
      if (key === 'messageMember') return sfgrSetMessage(line, 'member', value);
      return sfgrSetFieldValue(columns132, line, key, value);
    });
  }

  // ---- E12b: the panel for several fields and constants selected together --------------------------------------------
  // One edit for the whole selection (one applyEdit, one undo step); a row shows (mixed) where the entries differ, and a
  // change writes the same value to every entry it applies to. The data columns apply to fields only (a constant is
  // output text, its length follows its text); the display attributes apply to constants too.

  const SFGR_MULTI_FIELD_ONLY = ['output', 'inputAllowed', 'dataType', 'length', 'positionCursor', 'protect', 'lowercase'];

  // The selected D entries of this format, read from the source once: [{ field, entry, line, constant }].
  function sfgrMultiItems(recordName) {
    const parsed = SfgrParser.parse(sourceText);
    const seen = {};
    const out = [];
    getSelectedFields().forEach((x) => {
      if (x.record.name !== recordName || !x.field.sfgr || seen[x.field.sfgr.line]) return;
      seen[x.field.sfgr.line] = true;
      const entry = parsed.entries.find((e) => e.kind === 'D' && e.line === x.field.sfgr.line);
      if (entry) out.push({ field: x.field, entry: entry, line: x.field.sfgr.line, constant: entry.role === 'constant' });
    });
    return out;
  }

  // The value the entries share for a column, normalised the way the row controls read it, or mixed.
  function sfgrMultiCommon(items, key, kind) {
    const norm = (v) => {
      const t = (v == null ? '' : String(v)).trim();
      if (kind === 'ind') return t === 'N' ? '' : t;
      if (kind === 'check') return t === 'Y' ? 'Y' : '';
      return t;
    };
    const first = norm(items[0].entry.values[key]);
    return { value: first, mixed: items.some((it) => norm(it.entry.values[key]) !== first) };
  }

  function sfgrMultiMarkMixed(root, key, kind) {
    const q = (extra) => root.querySelector('[data-sfgr-key="' + key + '"]' + extra);
    if (kind === 'check') {
      const el = q('[data-sfgr-kind="check"]');
      if (el) { el.checked = false; el.indeterminate = true; el.setAttribute('data-sfgr-mixed', '1'); }
      return;
    }
    if (kind === 'text') {
      const el = q('[data-sfgr-kind="text"]');
      if (el) { el.value = ''; el.placeholder = '(mixed)'; el.setAttribute('data-sfgr-mixed', '1'); }
      return;
    }
    const sel = kind === 'ind' ? q('[data-sfgr-part="mode"]') : q('[data-sfgr-kind="select"]');
    if (!sel) return;
    const opt = document.createElement('option');
    opt.value = '__mixed__';
    opt.textContent = '(mixed)';
    opt.disabled = true;
    sel.insertBefore(opt, sel.firstChild);
    opt.selected = true;
    sel.setAttribute('data-sfgr-mixed', '1');
    if (kind === 'ind') { const box = q('[data-sfgr-part="box"]'); if (box) box.style.display = 'none'; }
  }

  // The width and height an entry takes on the screen (what the preview drew, else its length).
  function sfgrOccupied(field) {
    const resolved = lastScreen && lastScreen.fields && lastScreen.fields.find((rf) => rf.sourceLine === field.sourceLine);
    return { width: (resolved && resolved.length) || field.length || 1, height: (resolved && resolved.height) || 1 };
  }

  function renderSfgrMultiProps(recordName) {
    const rec = model.records.find((r) => r.name === recordName);
    if (!rec || !rec.sfgr) return false;
    const items = sfgrMultiItems(recordName);
    if (items.length < 2) return false;
    const fieldItems = items.filter((it) => !it.constant);
    const constants = items.length - fieldItems.length;
    let html = '<div class="sfgr-field-panel sfgr-multi-panel" data-sfgr-multi="' + items.length + '">';
    html += '<div class="rename-error" id="sfgrFieldError"></div>';
    html += '<div class="status" style="margin-bottom:12px;">' + items.length + ' entries selected (' + fieldItems.length + ' field' + (fieldItems.length === 1 ? '' : 's') + ', ' + constants + ' constant' + (constants === 1 ? '' : 's') + '). A value that differs between them shows (mixed); changing a row writes it to all of them in one edit.</div>';
    html += sfgrActionsHtml([
      ['copy', 'Copy', false, 'Copy the selected entries to paste into a format (Ctrl+C)'],
      ['cut', 'Cut', false, 'Copy the selected entries and remove them (Ctrl+X)'],
      ['delete', 'Delete', false, 'Delete the selected entries (Delete key)']
    ]);
    html += '<div class="section-label">Align</div>' +
      '<div class="align-btn-row">' +
      '<button type="button" class="secondary align-btn" data-sfgr-align="left" title="Align the left edges to the leftmost entry">&#8676; Left</button>' +
      '<button type="button" class="secondary align-btn" data-sfgr-align="right" title="Align the right edges to the rightmost entry">Right &#8677;</button>' +
      '<button type="button" class="secondary align-btn" data-sfgr-align="top" title="Align the top edges to the topmost entry">&#8593; Top</button>' +
      '<button type="button" class="secondary align-btn" data-sfgr-align="bottom" title="Align the bottom edges to the bottommost entry">&#8595; Bottom</button>' +
      '</div>' +
      '<div class="align-btn-row">' +
      '<button type="button" class="secondary align-btn" data-sfgr-align="distribute-h" title="Space the entries evenly between the leftmost and the rightmost"' + (items.length < 3 ? ' disabled' : '') + '>&#8596; Distribute horiz.</button>' +
      '<button type="button" class="secondary align-btn" data-sfgr-align="distribute-v" title="Space the entries evenly between the topmost and the bottommost"' + (items.length < 3 ? ' disabled' : '') + '>&#8597; Distribute vert.</button>' +
      '</div>';
    const mixed = [];
    const rowFor = (key, kind, source, build) => {
      const c = sfgrMultiCommon(source, key, kind);
      if (c.mixed) mixed.push([key, kind]);
      return build(c.value);
    };
    if (fieldItems.length) {
      html += '<h3>Fields' + (constants ? ' (the ' + constants + ' constant' + (constants === 1 ? ' is' : 's are') + ' left as ' + (constants === 1 ? 'it is' : 'they are') + ')' : '') + '</h3>';
      html += rowFor('output', 'ind', fieldItems, (v) => sfgrIndicatorRow('output', 'Output data', '23 - 24', v));
      html += rowFor('inputAllowed', 'check', fieldItems, (v) => sfgrCheckRow('inputAllowed', 'Input allowed', '26', v === 'Y'));
      html += rowFor('dataType', 'select', fieldItems, (v) => sfgrSelectRow('dataType', 'Data type', '27', SFGR_DATA_TYPES, v));
      html += rowFor('length', 'text', fieldItems, (v) => sfgrTextRow('length', 'Length', '15 - 18', v, 4, 'Blank, or 1 - ' + (rec.sfgr.columns132 ? '3563' : '1919') + '.'));
      html += rowFor('positionCursor', 'ind', fieldItems, (v) => sfgrIndicatorRow('positionCursor', 'Position cursor', '32 - 33', v));
      html += rowFor('protect', 'ind', fieldItems, (v) => sfgrIndicatorRow('protect', 'Protect', '37 - 38', v));
      html += rowFor('lowercase', 'check', fieldItems, (v) => sfgrCheckRow('lowercase', 'Lowercase', '51', v === 'Y'));
    }
    html += '<h3>Attributes</h3>';
    html += rowFor('highIntensity', 'ind', items, (v) => sfgrIndicatorRow('highIntensity', 'High intensity', '39 - 40', v));
    html += rowFor('blink', 'ind', items, (v) => sfgrIndicatorRow('blink', 'Blink', '41 - 42', v));
    html += rowFor('nondisplay', 'ind', items, (v) => sfgrIndicatorRow('nondisplay', 'Nondisplay', '43 - 44', v));
    html += rowFor('reverseImage', 'ind', items, (v) => sfgrIndicatorRow('reverseImage', 'Reverse image', '45 - 46', v));
    html += rowFor('underline', 'ind', items, (v) => sfgrIndicatorRow('underline', 'Underline', '47 - 48', v));
    html += rowFor('columnSeparators', 'check', items, (v) => sfgrCheckRow('columnSeparators', 'Column separators', '49', v === 'Y'));
    html += '</div>';
    propsBody.innerHTML = html;
    const root = propsBody.querySelector('.sfgr-multi-panel');
    mixed.forEach((m) => sfgrMultiMarkMixed(root, m[0], m[1]));
    wireSfgrControls(root, 'sfgrFieldError', (key, value) => sfgrSetMultiValue(recordName, key, value));
    wireSfgrActions(root, {
      copy: () => sfgrCopyEntries(false),
      cut: () => sfgrCopyEntries(true),
      delete: () => sfgrDeleteEntries(sfgrMultiItems(recordName).map((it) => it.line), 'sfgrFieldError')
    });
    root.querySelectorAll('[data-sfgr-align]').forEach((btn) => {
      btn.addEventListener('click', () => sfgrAlignEntries(recordName, btn.getAttribute('data-sfgr-align')));
    });
    return true;
  }

  // One value to every entry it applies to, as one edit; any refusal leaves the source as it was.
  function sfgrSetMultiValue(recordName, key, raw) {
    const errorEl = document.getElementById('sfgrFieldError');
    if (errorEl) errorEl.textContent = '';
    const refused = (reason) => { if (errorEl) errorEl.textContent = reason; };
    const rec = model.records.find((r) => r.name === recordName);
    if (!rec || !rec.sfgr) return false;
    const checked = sfgrFieldValue(rec.sfgr.columns132, key, raw);
    if (checked.error) { refused(checked.error); return false; }
    const fieldOnly = SFGR_MULTI_FIELD_ONLY.indexOf(key) >= 0;
    const targets = sfgrMultiItems(recordName).filter((it) => !(fieldOnly && it.constant));
    if (!targets.length) { refused('None of the selected entries has this column.'); return false; }
    return commitSfgrChange((text) => {
      let current = text;
      let changed = false;
      for (let i = 0; i < targets.length; i++) {
        const r = SfgrWriter.setValue(current, { line: targets[i].line }, key, checked.value);
        if (!r.ok) return r;
        current = r.text;
        changed = changed || r.changed;
      }
      return { ok: true, text: current, changed: changed, touched: null };
    }, null, refused);
  }

  // Align or distribute the selected entries: each gets its own new line and column, all written as one edit. The
  // targets are worked out first from where the entries are now, then held inside the screen (column 2 or more).
  function sfgrAlignEntries(recordName, how) {
    const rec = model.records.find((r) => r.name === recordName);
    if (!rec || !rec.sfgr) return;
    const items = sfgrMultiItems(recordName);
    if (items.length < 2) return;
    const start = rec.sfgr.startLine == null ? 1 : rec.sfgr.startLine;
    const maxLine = (rec.sfgr.columns132 ? 27 : 24) - start + 1;
    const maxCol = rec.sfgr.columns132 ? 132 : 80;
    const info = items.map((it) => {
      const o = sfgrOccupied(it.field);
      return { line: it.line, row: it.field.location.line, col: it.field.location.column, w: o.width, h: o.height };
    });
    const target = info.map((i) => ({ row: i.row, col: i.col }));
    if (how === 'left') { const m = Math.min.apply(null, info.map((i) => i.col)); target.forEach((t) => { t.col = m; }); }
    else if (how === 'right') { const m = Math.max.apply(null, info.map((i) => i.col + i.w - 1)); target.forEach((t, k) => { t.col = m - info[k].w + 1; }); }
    else if (how === 'top') { const m = Math.min.apply(null, info.map((i) => i.row)); target.forEach((t) => { t.row = m; }); }
    else if (how === 'bottom') { const m = Math.max.apply(null, info.map((i) => i.row + i.h - 1)); target.forEach((t, k) => { t.row = m - info[k].h + 1; }); }
    else if (how === 'distribute-h' || how === 'distribute-v') {
      if (info.length < 3) return;
      const horizontal = how === 'distribute-h';
      const centre = (i) => horizontal ? i.col + i.w / 2 : i.row + i.h / 2;
      const order = info.map((i, k) => k).sort((a, b) => centre(info[a]) - centre(info[b]));
      const first = centre(info[order[0]]);
      const step = (centre(info[order[order.length - 1]]) - first) / (order.length - 1);
      order.forEach((k, n) => {
        const place = Math.round(first + step * n - (horizontal ? info[k].w : info[k].h) / 2);
        if (horizontal) target[k].col = place; else target[k].row = place;
      });
    } else return;
    const moves = [];
    const movedArrays = {};
    info.forEach((i, k) => {
      let newLine = Math.min(Math.max(1, target[k].row), Math.max(1, maxLine));
      let newColumn = Math.min(Math.max(2, target[k].col), Math.max(2, maxCol - i.w + 1));
      let oldLine = i.row, oldColumn = i.col;
      if (items[k].field.sfgr.linked) {
        // E13a: the D specification holds the start of the array, not this element; move the start by the same amount
        const entry = sfgrDEntry(i.line);
        if (!entry || movedArrays[i.line]) return;
        movedArrays[i.line] = true;
        oldLine = entry.numbers.line;
        oldColumn = entry.numbers.column;
        newLine = Math.max(1, oldLine + newLine - i.row);
        newColumn = Math.max(2, oldColumn + newColumn - i.col);
      }
      if (newLine !== oldLine || newColumn !== oldColumn) moves.push({ line: i.line, newLine: newLine, newColumn: newColumn, oldLine: oldLine, oldColumn: oldColumn });
    });
    if (moves.length) sfgrApplyMoves(moves);
  }

  // ---- E11h1: delete, duplicate and reorder (field, constant, help area, format) -------------------------------------
  // Each is one SfgrWriter call inside one commitSfgrChange, so each is one applyEdit and one undo step of the editor.

  function sfgrActionsHtml(list) {
    return '<div class="sfgr-actions">' + list.map((a) => '<button type="button" class="secondary" data-sfgr-action="' + a[0] + '"' + (a[2] ? ' disabled' : '') + ' title="' + DspfEngine.escapeHtml(a[3] || '') + '">' + a[1] + '</button>').join('') + '</div>';
  }

  function wireSfgrActions(root, handlers) {
    root.querySelectorAll('[data-sfgr-action]').forEach((btn) => {
      btn.addEventListener('click', () => { const fn = handlers[btn.getAttribute('data-sfgr-action')]; if (fn) fn(); });
    });
  }

  // The entries of a format in source order, as { line, endLine } (fields and constants).
  function sfgrSiblingsOf(rec) {
    const seen = {};
    const out = [];
    rec.fields.forEach((f) => { if (f.sfgr && !seen[f.sfgr.line]) { seen[f.sfgr.line] = true; out.push({ line: f.sfgr.line, endLine: f.sfgr.endLine }); } });
    out.sort((a, b) => a.line - b.line);
    return out;
  }

  function sfgrReport(errorId, reason) {
    const el = document.getElementById(errorId);
    if (el) el.textContent = reason;
    else if (reason) window.alert(reason);
  }

  // Deletes the entries starting at the given source lines, last first so the earlier line numbers stay valid; one edit.
  function sfgrDeleteEntries(lines, errorId) {
    const ordered = lines.slice().sort((a, b) => b - a);
    return commitSfgrChange((text) => {
      let current = text;
      let changed = false;
      for (let i = 0; i < ordered.length; i++) {
        const r = SfgrWriter.deleteEntry(current, { line: ordered[i] });
        if (!r.ok) return r;
        current = r.text;
        changed = changed || r.changed;
      }
      return { ok: true, text: current, changed: changed };
    }, () => { clearSelection(); selectedHelpSourceLine = null; }, (reason) => sfgrReport(errorId, reason));
  }

  function sfgrDuplicateEntry(line, errorId, helpArea) {
    return commitSfgrChange((text) => SfgrWriter.duplicateEntry(text, { line: line }), (result) => {
      const at = result && result.touched ? result.touched.from : null;
      if (at == null) return;
      if (helpArea) { clearSelection(); selectedHelpSourceLine = at; } else { setSingleSelection(at); selectedHelpSourceLine = null; }
    }, (reason) => sfgrReport(errorId, reason));
  }

  function sfgrMoveEntry(line, position, errorId) {
    return commitSfgrChange((text) => SfgrWriter.moveEntry(text, { line: line }, position), (result) => {
      if (result && result.touched) setSingleSelection(result.touched.from);
    }, (reason) => sfgrReport(errorId, reason));
  }

  function sfgrFreeFormatName(base) {
    const used = {};
    model.records.forEach((r) => { used[r.name] = true; });
    for (let n = 1; n < 1000; n++) {
      const suffix = String(n);
      const name = base.slice(0, 8 - suffix.length) + suffix;
      if (!used[name]) return name;
    }
    return base;
  }

  function sfgrSelectFormat(name) {
    if (model.records.some((r) => r.name === name)) { recordSelect.value = name; render(); }
  }

  function sfgrDuplicateFormat(rec) {
    const index = model.records.indexOf(rec);
    const newName = sfgrFreeFormatName(rec.name);
    const ok = commitSfgrChange((text) => {
      const copied = SfgrWriter.duplicateFormat(text, index);
      if (!copied.ok) return copied;
      const renamed = SfgrWriter.setValue(copied.text, { line: copied.touched.from }, 'name', newName);
      return renamed.ok ? { ok: true, text: renamed.text, changed: true, touched: copied.touched } : renamed;
    }, () => { clearSelection(); selectedHelpSourceLine = null; showFileProps = false; }, (reason) => sfgrReport('sfgrFormatError', reason));
    if (ok) sfgrSelectFormat(newName);
  }

  function sfgrMoveFormat(rec, delta) {
    const index = model.records.indexOf(rec);
    const ok = commitSfgrChange((text) => SfgrWriter.moveFormat(text, index, index + delta), null, (reason) => sfgrReport('sfgrFormatError', reason));
    if (ok) sfgrSelectFormat(rec.name);
  }

  function sfgrDeleteFormat(rec) {
    if (model.records.length < 2) { sfgrReport('sfgrFormatError', 'A file keeps at least one format.'); return; }
    const index = model.records.indexOf(rec);
    const span = rec.sfgr.endLine - rec.sfgr.sourceLine + 1;
    const next = model.records[index + 1] || model.records[index - 1];
    showConfirmDialog('Delete format ' + rec.name + '?', 'Its ' + span + ' source line' + (span === 1 ? '' : 's') + ' (S, H and D specifications and any *DDS block) are removed. Undo in the editor brings them back.', 'Delete format', () => {
      const ok = commitSfgrChange((text) => SfgrWriter.deleteFormat(text, index), () => { clearSelection(); selectedHelpSourceLine = null; showFileProps = false; }, (reason) => sfgrReport('sfgrFormatError', reason));
      if (ok) sfgrSelectFormat(next.name);
    });
  }

  // ---- E11h2: add (format, field, constant, help area) ---------------------------------------------------------------
  // Each add writes a ready-made entry through one SfgrWriter call inside one commitSfgrChange (one applyEdit, one undo
  // step) and selects it, so the panel is open for the person to fill in. Nothing asks first: a name, a length and a
  // place are all there, and the panel's own checks cover any change.

  function sfgrUsedNames(kind) {
    const used = {};
    model.records.forEach((r) => {
      if (kind === 'format') used[r.name] = true;
      else r.fields.forEach((f) => { used[f.name] = true; });
    });
    return used;
  }

  // E13a: a WSU field name is up to 6 characters
  function sfgrNameWidth() { return model.sfgr && model.sfgr.dialect === 'wsu' ? 6 : 8; }

  function sfgrFreeName(base, used, width) {
    for (let n = 1; n < 1000; n++) {
      const suffix = n < 10 ? '0' + n : String(n);
      const name = base.slice(0, width - suffix.length) + suffix;
      if (!used[name]) return name;
    }
    return base;
  }

  // The current format (the one the preview shows), or null.
  function sfgrCurrentFormat() {
    return model.records.find((r) => r.name === recordSelect.value) || model.records[0] || null;
  }

  // A click on screen row (row), column (col) of the current format: the entry's line is relative to the format's
  // start line, and column 1 never holds a field (the attribute byte sits in front of it).
  function sfgrPlaceEntry(kind, row, col) {
    const rec = sfgrCurrentFormat();
    if (!rec || !rec.sfgr) return;
    const index = model.records.indexOf(rec);
    const start = rec.sfgr.startLine == null ? 1 : rec.sfgr.startLine;
    const maxRow = rec.sfgr.columns132 ? 27 : 24;
    const maxCol = rec.sfgr.columns132 ? 132 : 80;
    const line = Math.max(1, Math.min(row - start + 1, maxRow - start + 1));
    const column = Math.max(2, Math.min(col, maxCol));
    const isConstant = kind === 'CONSTANT';
    const name = sfgrFreeName(isConstant ? 'CONST' : 'FIELD', sfgrUsedNames('field'), sfgrNameWidth());
    let spec = isConstant
      ? { type: 'D', values: { name: name, length: 4, line: line, column: column, output: 'Y' }, constant: 'Text' }
      : { type: 'D', values: { name: name, length: 10, line: line, column: column, inputAllowed: 'Y' } };
    // E13b: WSU has no length column, and a constant of its own is a prompt with no field name
    if (model.sfgr && model.sfgr.dialect === 'wsu') {
      spec = isConstant
        ? { type: 'D', values: { line: line, column: column, constantType: 'P' }, constant: 'Text' }
        : { type: 'D', values: { name: name, line: line, column: column, inputAllowed: 'Y' } };
    }
    commitSfgrChange((text) => SfgrWriter.insertSpec(text, { format: index, at: 'end' }, spec), (result) => {
      selectedHelpSourceLine = null;
      showFileProps = false;
      if (result && result.touched) setSingleSelection(result.touched.from);
    }, (reason) => sfgrReport('sfgrFormatError', reason));
  }

  // A new empty format after the current one (at the end when it is the last); it is selected.
  function sfgrAddFormat() {
    const rec = sfgrCurrentFormat();
    const index = rec ? model.records.indexOf(rec) : model.records.length - 1;
    const name = sfgrFreeName('FORMAT', sfgrUsedNames('format'), 8);
    const position = index >= 0 && index + 1 < model.records.length ? { beforeFormat: index + 1 } : { atEnd: true };
    const ok = commitSfgrChange((text) => SfgrWriter.insertFormat(text, position, { s: { name: name }, help: [], fields: [] }), () => {
      clearSelection();
      selectedHelpSourceLine = null;
      showFileProps = false;
    }, (reason) => sfgrReport('sfgrFormatError', reason));
    if (ok) sfgrSelectFormat(name);
  }

  // A help area with no corners (a null area, reached by Page Down and Page Up) after the format's last one; the help
  // panel opens on it for the name, corners and file.
  function sfgrAddHelpArea(rec) {
    const index = model.records.indexOf(rec);
    const used = {};
    model.records.forEach((r) => { (r.sfgr.help || []).forEach((h) => { used[h.values.name] = true; }); });
    const name = sfgrFreeName('HELP00', used, 8);
    commitSfgrChange((text) => SfgrWriter.insertSpec(text, { format: index, at: 'end' }, { type: 'H', values: { name: name } }), (result) => {
      clearSelection();
      showFileProps = false;
      selectedHelpSourceLine = result && result.touched ? result.touched.from : null;
    }, (reason) => sfgrReport('sfgrFormatError', reason));
  }

  // ---- E11h3: move, nudge and resize on the canvas ---------------------------------------------------------------------
  // A move changes the line and column of one or more D specifications by one delta; a resize changes a field's
  // length. Both go through SfgrWriter.setValue inside one commitSfgrChange, so a drag, a group drag and an arrow-key
  // nudge are each one edit and one undo step, and a refusal leaves the source as it was.

  // The deltas the block of fields can move by without leaving the screen: the line stays within the format's lines
  // (relative to its start line), the column stays 2 or more, and a field that fits on a row stays on it.
  function sfgrClampDelta(rec, fields, dLine, dCol) {
    const start = rec.sfgr.startLine == null ? 1 : rec.sfgr.startLine;
    const maxRel = (rec.sfgr.columns132 ? 27 : 24) - start + 1;
    const maxCol = rec.sfgr.columns132 ? 132 : 80;
    let minLineDelta = -Infinity, maxLineDelta = Infinity, minColDelta = -Infinity, maxColDelta = Infinity;
    // E13a: moving one element of a WSU array (or a prompt or its field) moves them all: all are held inside the screen
    const lines = fields.filter((f) => f.sfgr && f.sfgr.linked).map((f) => f.sfgr.line);
    const all = lines.length ? fields.concat(rec.fields.filter((f) => f.sfgr && lines.indexOf(f.sfgr.line) >= 0)) : fields;
    all.forEach((f) => {
      const line = f.location.line, col = f.location.column, len = f.length || 1;
      minLineDelta = Math.max(minLineDelta, 1 - line);
      maxLineDelta = Math.min(maxLineDelta, maxRel - line);
      minColDelta = Math.max(minColDelta, 2 - col);
      const lastStart = len <= maxCol - 1 ? maxCol - len + 1 : maxCol;
      maxColDelta = Math.min(maxColDelta, Math.max(lastStart, col) - col);
    });
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    return { line: clamp(dLine, Math.min(minLineDelta, 0), Math.max(maxLineDelta, 0)), column: clamp(dCol, Math.min(minColDelta, 0), Math.max(maxColDelta, 0)) };
  }

  // Move the D specifications of these fields (one spec can carry two model fields) by a delta, as one edit.
  function sfgrMoveEntries(fields, dLine, dCol) {
    const seen = {};
    const moves = [];
    fields.forEach((f) => {
      if (!f.sfgr || seen[f.sfgr.line]) return;
      seen[f.sfgr.line] = true;
      // E13a: an array element or a prompted field sits away from the start the D specification holds; the start moves
      const entry = f.sfgr.linked ? sfgrDEntry(f.sfgr.line) : null;
      const at = entry ? entry.numbers : f.location;
      moves.push({ line: f.sfgr.line, newLine: at.line + dLine, newColumn: at.column + dCol, oldLine: at.line, oldColumn: at.column });
    });
    if (moves.length === 0 || (!dLine && !dCol)) return;
    sfgrApplyMoves(moves);
  }

  // E12b: the moves ({ line, newLine, newColumn, oldLine, oldColumn }) as one edit and one undo step.
  function sfgrApplyMoves(moves) {
    commitSfgrChange((text) => {
      let current = text;
      for (let i = 0; i < moves.length; i++) {
        const m = moves[i];
        if (m.newLine !== m.oldLine) {
          const r = SfgrWriter.setValue(current, { line: m.line }, 'line', m.newLine);
          if (!r.ok) return r;
          current = r.text;
        }
        if (m.newColumn !== m.oldColumn) {
          const r = SfgrWriter.setValue(current, { line: m.line }, 'column', m.newColumn);
          if (!r.ok) return r;
          current = r.text;
        }
      }
      return { ok: true, text: current, changed: current !== text, touched: null };
    }, null, (reason) => sfgrReport('sfgrFieldError', reason));
  }

  // A drag of one or more field elements: the delta follows the mouse in whole cells, held inside the screen.
  function startSfgrDrag(els, fields, recordName, startEvent) {
    const rec = model.records.find((r) => r.name === recordName);
    if (!rec || !rec.sfgr || els.length === 0) return;
    const { colWidth, rowHeight } = gridMetrics();
    const originals = els.map((el) => ({
      el,
      line: parseInt(el.getAttribute('data-render-line'), 10),
      column: parseInt(el.getAttribute('data-render-column'), 10),
      length: parseInt(el.getAttribute('data-length'), 10) || 1,
      height: parseInt(el.getAttribute('data-height'), 10) || 1
    }));
    const startX = startEvent.clientX, startY = startEvent.clientY;
    els.forEach((el) => el.classList.add('dragging'));
    let delta = { line: 0, column: 0 };
    function onMove(e) {
      dragState = dragState || {};
      delta = sfgrClampDelta(rec, fields, Math.round((e.clientY - startY) / rowHeight), Math.round((e.clientX - startX) / colWidth));
      originals.forEach((o) => {
        o.el.style.gridColumn = (o.column + delta.column) + ' / span ' + o.length;
        o.el.style.gridRow = (o.line + delta.line) + (o.height > 1 ? ' / span ' + o.height : '');
      });
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      els.forEach((el) => el.classList.remove('dragging'));
      if (delta.line || delta.column) sfgrMoveEntries(fields, delta.line, delta.column);
      setTimeout(() => { dragState = null; }, 0);
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  // A handle on the right edge of the one selected field (a constant's length follows its text, and a field that
  // wraps onto more rows is resized in its panel).
  function sfgrAddResizeHandle(el, field, recordName) {
    if (selectedKeys.length !== 1 || !el.classList.contains('selected')) return;
    if (field.nameType !== 'FIELD' || !field.sfgr || field.sfgr.linked || (model.sfgr && model.sfgr.dialect === 'wsu') || field.lengthRaw == null) return;
    if ((parseInt(el.getAttribute('data-height'), 10) || 1) > 1) return;
    const handle = document.createElement('div');
    handle.className = 'sfgr-resize-handle';
    handle.title = 'Drag to change the length';
    handle.addEventListener('click', (e) => e.stopPropagation());
    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      startSfgrResize(el, field, recordName, e);
    });
    el.appendChild(handle);
  }

  function startSfgrResize(el, field, recordName, startEvent) {
    const rec = model.records.find((r) => r.name === recordName);
    if (!rec || !rec.sfgr) return;
    const { colWidth } = gridMetrics();
    const column = parseInt(el.getAttribute('data-render-column'), 10);
    const row = el.style.gridRow;
    const maxLength = Math.max(1, (rec.sfgr.columns132 ? 132 : 80) - column + 1);
    const startLength = field.length || 1;
    const startX = startEvent.clientX;
    let length = startLength;
    el.classList.add('dragging');
    function onMove(e) {
      dragState = dragState || {};
      length = Math.min(maxLength, Math.max(1, startLength + Math.round((e.clientX - startX) / colWidth)));
      el.style.gridColumn = column + ' / span ' + length;
      if (row) el.style.gridRow = row;
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      el.classList.remove('dragging');
      if (length !== startLength) {
        commitSfgrChange((text) => SfgrWriter.setValue(text, { line: field.sfgr.line }, 'length', length), null, (reason) => sfgrReport('sfgrFieldError', reason));
      }
      setTimeout(() => { dragState = null; }, 0);
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  // ---- E12a: cut, copy and paste -----------------------------------------------------------------------------------------
  // The clipboard holds each entry's own source lines (so every column is kept as found) with the place and name it had.
  // Paste puts them at the end of the format being shown with SfgrWriter.pasteEntries, then sets a free name and, for a
  // copy pasted into the format it came from, a place one line down (stays inside the screen); a cut, or a paste into
  // another format, keeps the place. One edit. It is in-memory like the DDS clipboard; the text is also offered to the
  // system clipboard when the page may write to it.
  let sfgrClipboard = null; // { format, cut, entries: [{ kind: 'D' | 'H', lines, name, line, column, length }] }

  function sfgrCopyEntries(cut) {
    const parsed = SfgrParser.parse(sourceText);
    const selected = getSelectedFields();
    const entries = [];
    const seen = {};
    let format = recordSelect.value;
    selected.forEach((x) => {
      const line = x.field.sfgr && x.field.sfgr.line;
      if (!line || seen[line]) return;
      seen[line] = true;
      const entry = parsed.entries.find((e) => e.line === line);
      if (!entry) return;
      format = x.record.name;
      entries.push({ kind: 'D', lines: entry.raw.slice(), name: x.field.name || '', line: x.field.location.line, column: x.field.location.column, length: x.field.length || 1, source: line });
    });
    if (!entries.length && selectedHelpSourceLine) {
      const entry = parsed.entries.find((e) => e.line === selectedHelpSourceLine && e.kind === 'H');
      if (entry) entries.push({ kind: 'H', lines: entry.raw.slice(), name: String((entry.values && entry.values.name) || '').trim(), line: 0, column: 0, length: 0, source: entry.line });
    }
    if (!entries.length) return;
    sfgrClipboard = { format: format, cut: !!cut, entries: entries };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        const p = navigator.clipboard.writeText(entries.map((e) => e.lines.join('\\n')).join('\\n'));
        if (p && p.catch) p.catch(() => {});
      }
    } catch (err) { /* the in-memory clipboard is what paste uses */ }
    if (cut) sfgrDeleteEntries(entries.map((e) => e.source), entries[0].kind === 'H' ? 'sfgrHelpError' : 'sfgrFieldError');
  }

  function sfgrPasteEntries(errorId) {
    const report = (reason) => sfgrReport(errorId || 'sfgrFormatError', reason);
    if (!sfgrClipboard || !sfgrClipboard.entries.length) { report('Nothing copied yet. Select a field, constant or help area and press Ctrl+C.'); return; }
    const rec = sfgrCurrentFormat();
    if (!rec || !rec.sfgr) return;
    const index = model.records.indexOf(rec);
    const items = sfgrClipboard.entries;
    const sameFormatCopy = !sfgrClipboard.cut && sfgrClipboard.format === rec.name;
    const fieldsOut = items.filter((x) => x.kind === 'D').map((x) => ({ location: { line: x.line, column: x.column }, length: x.length }));
    const delta = fieldsOut.length ? sfgrClampDelta(rec, fieldsOut, sameFormatCopy ? 1 : 0, 0) : { line: 0, column: 0 };
    const usedFields = sfgrUsedNames('field');
    const usedHelp = {};
    model.records.forEach((r) => { (r.sfgr.help || []).forEach((h) => { usedHelp[h.values.name] = true; }); });
    commitSfgrChange((text) => {
      const r = SfgrWriter.pasteEntries(text, index, items.map((x) => ({ kind: x.kind, lines: x.lines })));
      if (!r.ok) return r;
      let current = r.text;
      for (let i = 0; i < r.placed.length; i++) {
        const p = r.placed[i];
        const item = items[p.index];
        const used = p.kind === 'H' ? usedHelp : usedFields;
        let name = item.name;
        if (name && used[name]) name = sfgrFreeName(name, used, p.kind === 'D' ? sfgrNameWidth() : 8);
        if (name) used[name] = true;
        const steps = [];
        if (name && name !== item.name) steps.push(['name', name]);
        if (p.kind === 'D' && delta.line) steps.push(['line', item.line + delta.line]);
        if (p.kind === 'D' && delta.column) steps.push(['column', item.column + delta.column]);
        for (let k = 0; k < steps.length; k++) {
          const w = SfgrWriter.setValue(current, { line: p.line }, steps[k][0], steps[k][1]);
          if (!w.ok) return w;
          current = w.text;
        }
      }
      return { ok: true, text: current, changed: current !== text, touched: r.touched, placed: r.placed };
    }, (result) => {
      clearSelection();
      selectedHelpSourceLine = null;
      showFileProps = false;
      const placed = (result && result.placed) || [];
      const ds = placed.filter((p) => p.kind === 'D').map((p) => ({ sourceLine: p.line }));
      if (ds.length) { selectedKeys = ds; selectedKey = ds[ds.length - 1]; }
      else if (placed.length) selectedHelpSourceLine = placed[0].line;
      if (sfgrClipboard && sfgrClipboard.cut) sfgrClipboard.cut = false; // pasted once: a second paste is a copy
    }, report);
  }

  // ---- E11h4: the Raw section of the format, field and help panels -------------------------------------------------------
  // The entry's own source lines in a box of 80 columns under a ruler, and a legend of what the columns hold for that
  // kind of line. Apply writes the lines back with SfgrWriter.setRawLines as one edit; Revert shows the source again.

  let sfgrRawOpen = false;

  function sfgrRulerText() {
    let tens = '', units = '';
    for (let c = 1; c <= 80; c++) {
      units += String(c % 10);
      tens += c % 10 === 0 ? String(Math.floor(c / 10) % 10) : (c % 5 === 0 ? '+' : ' ');
    }
    return tens + '\\n' + units;
  }

  // The columns of one kind of line: 'range name' for each, from the parser's own tables.
  function sfgrZonesText(kind) {
    const table = kind === 'S' ? SfgrParser.S_COLUMNS : kind === 'H' ? SfgrParser.H_COLUMNS : SfgrParser.D_COLUMNS;
    return table.map((c) => (c.from === c.to ? c.from : c.from + '-' + c.to) + ' ' + c.key).join('  \\u00b7  ');
  }

  function sfgrAttachRawSection(root, line) {
    if (!root || root.querySelector('.sfgr-raw')) return;
    const parsed = SfgrParser.parse(sourceText);
    const entry = parsed.entries.find((e) => e.line === line);
    if (!entry) return;
    const esc = DspfEngine.escapeHtml;
    const rows = parsed.lines.slice(entry.line - 1, entry.endLine).map((l) => l.text);
    const kind = entry.kind === 'S' || entry.kind === 'H' || entry.kind === 'D' ? entry.kind : null;
    const section = document.createElement('details');
    section.className = 'sfgr-raw';
    section.id = 'sfgrRaw';
    section.open = sfgrRawOpen;
    section.addEventListener('toggle', () => { sfgrRawOpen = section.open; });
    section.innerHTML = '<summary>Raw source</summary>' +
      '<div class="sfgr-raw-wrap"><pre class="sfgr-ruler" aria-hidden="true">' + sfgrRulerText() + '</pre>' +
      '<textarea class="sfgr-raw-text" id="sfgrRawText" rows="' + Math.max(2, rows.length) + '" spellcheck="false" wrap="off" aria-label="The source lines of this entry, 80 columns">' + esc(rows.join('\\n')) + '</textarea></div>' +
      (kind ? '<div class="sfgr-raw-zones">' + esc(sfgrZonesText(kind)) + '</div>' : '') +
      '<div class="hint-small">Columns 1-5 are the sequence number, column 6 the form type (S, H or D). Nothing is padded or checked per column here; the whole entry is written as typed. Lines are at most 80 characters, no tabs.</div>' +
      '<div class="sfgr-actions"><button type="button" class="secondary" id="sfgrRawApply">Apply raw edit</button> <button type="button" class="secondary" id="sfgrRawRevert">Revert</button></div>' +
      '<div class="rename-error" id="sfgrRawError"></div>';
    root.appendChild(section);
    const area = section.querySelector('#sfgrRawText');
    const errorEl = section.querySelector('#sfgrRawError');
    section.querySelector('#sfgrRawRevert').addEventListener('click', () => { area.value = rows.join('\\n'); errorEl.textContent = ''; });
    section.querySelector('#sfgrRawApply').addEventListener('click', () => {
      errorEl.textContent = '';
      const keep = recordSelect.value;
      commitSfgrChange((text) => SfgrWriter.setRawLines(text, { line: line }, area.value), (result) => {
        selectedHelpSourceLine = null;
        showFileProps = false;
        clearSelection();
        if (result && result.touched) {
          const again = SfgrParser.parse(sourceText).entries.find((e) => e.line === result.touched.from);
          if (again && again.kind === 'D') setSingleSelection(again.line);
          else if (again && again.kind === 'H') selectedHelpSourceLine = again.line;
        }
        if (keep && model.records.some((r) => r.name === keep)) recordSelect.value = keep;
      }, (reason) => { errorEl.textContent = reason; });
    });
  }

  // ---- E12g: the Raw section of a whole format ------------------------------------------------------------------------------
  // The format's header comments, S, H and D lines, comments and *DDS lines in one box of 80 columns under the ruler,
  // written back with SfgrWriter.setRawFormat as one edit. The entry-level Raw section above it stays.

  let sfgrRawFormatOpen = false;

  function sfgrAttachRawFormatSection(root, rec) {
    if (!root || root.querySelector('.sfgr-rawfmt')) return;
    const parsed = SfgrParser.parse(sourceText);
    const formatIndex = parsed.formats.findIndex((f) => f.startLine === rec.sfgr.sourceLine);
    const span = formatIndex >= 0 ? SfgrWriter.formatSpan(parsed, formatIndex) : null;
    if (!span) return;
    const esc = DspfEngine.escapeHtml;
    const rows = parsed.lines.slice(span.first - 1, span.last).map((l) => l.text);
    const section = document.createElement('details');
    section.className = 'sfgr-raw sfgr-rawfmt';
    section.id = 'sfgrRawFormat';
    section.open = sfgrRawFormatOpen;
    section.addEventListener('toggle', () => { sfgrRawFormatOpen = section.open; });
    section.innerHTML = '<summary>Raw source of the whole format</summary>' +
      '<div class="hint-small">Lines ' + span.first + ' - ' + span.last + ' of the source: the comments above the S specification, the S, its H and D lines, comments and *DDS lines.</div>' +
      '<div class="sfgr-raw-wrap"><pre class="sfgr-ruler" aria-hidden="true">' + sfgrRulerText() + '</pre>' +
      '<textarea class="sfgr-raw-text" id="sfgrRawFormatText" rows="' + Math.min(40, Math.max(4, rows.length)) + '" spellcheck="false" wrap="off" aria-label="The source lines of this whole format, 80 columns">' + esc(rows.join('\\n')) + '</textarea></div>' +
      '<div class="sfgr-raw-zones">S: ' + esc(sfgrZonesText('S')) + '</div>' +
      '<div class="sfgr-raw-zones">H: ' + esc(sfgrZonesText('H')) + '</div>' +
      '<div class="sfgr-raw-zones">D: ' + esc(sfgrZonesText('D')) + '</div>' +
      '<div class="hint-small">Applied as one edit and one undo step. The box holds exactly one S specification, first (comments may come before it); to add or remove a format use + Format, Duplicate format or Delete format. Lines are at most 80 characters, no tabs.</div>' +
      '<div class="sfgr-actions"><button type="button" class="secondary" id="sfgrRawFormatApply">Apply format edit</button> <button type="button" class="secondary" id="sfgrRawFormatRevert">Revert</button></div>' +
      '<div class="rename-error" id="sfgrRawFormatError"></div>';
    root.appendChild(section);
    const area = section.querySelector('#sfgrRawFormatText');
    const errorEl = section.querySelector('#sfgrRawFormatError');
    section.querySelector('#sfgrRawFormatRevert').addEventListener('click', () => { area.value = rows.join('\\n'); errorEl.textContent = ''; });
    section.querySelector('#sfgrRawFormatApply').addEventListener('click', () => {
      errorEl.textContent = '';
      // the box has no final line end of its own; one is added so a blank last line of the format is not lost
      commitSfgrChange((text) => SfgrWriter.setRawFormat(text, formatIndex, area.value + '\\n'), (result) => {
        selectedHelpSourceLine = null;
        showFileProps = false;
        clearSelection();
        const again = SfgrParser.parse(sourceText);
        const from = result && result.touched ? result.touched.from : span.first;
        const to = result && result.touched ? result.touched.to : span.last;
        const s = again.entries.find((e) => e.kind === 'S' && e.line >= from && e.line <= to);
        rebuildRecordSelect();
        const now = s ? model.records.find((r) => r.sfgr && r.sfgr.sourceLine === s.line) : null;
        if (now) recordSelect.value = now.name;
      }, (reason) => { errorEl.textContent = reason; });
    });
  }

  const sfgrNewFormatBtn = document.getElementById('sfgrNewFormatBtn');
  if (sfgrNewFormatBtn) sfgrNewFormatBtn.addEventListener('click', () => { if (sourceKind === 'sfgr') sfgrAddFormat(); });

  // ---- E11g4: the help (H specification) panel ----------------------------------------------------------------------

  const SFGR_DOCUMENT_BAD_CHARS = "?'/.-=>,*";
  const SFGR_DOCUMENT_RESERVED = ['ALL', 'SYSTEM', 'NEW', 'DIR'];
  const SFGR_FOLDER_RESERVED = ['ALL', '#LIBRARY', 'F1', 'READER', 'PRINT', 'DISK'];

  function sfgrHEntry(line) {
    const parsed = SfgrParser.parse(sourceText);
    for (let i = 0; i < parsed.entries.length; i++) if (parsed.entries[i].kind === 'H' && parsed.entries[i].line === line) return parsed.entries[i];
    return null;
  }

  // The value to write for an H column, or { error }. online: the entry is an online document (column 53 is Y).
  function sfgrHelpValue(key, raw, online, values) {
    const t = String(raw == null ? '' : raw).trim().toUpperCase();
    const hasBad = (text, bad) => text.split('').some((c) => bad.indexOf(c) >= 0);
    if (key === 'name') {
      if (t === '') return { error: 'Enter a help format name or text label.' };
      if (online) {
        if (t.length > 8) return { error: 'A help text label is 1 - 8 characters.' };
        if ('ABCDEFGHIJKLMNOPQRSTUVWXYZ#$@'.indexOf(t.charAt(0)) < 0) return { error: 'A help text label starts with A - Z, # $ or @.' };
        if (hasBad(t, " ,'" + String.fromCharCode(34))) return { error: 'A help text label has no comma, quote or blank.' };
        return { value: t };
      }
      if (t.length !== 8 || 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.indexOf(t.charAt(0)) < 0 || !/^[0-9][0-9]$/.test(t.slice(6)) || t.indexOf(' ') >= 0) {
        return { error: 'A help format name is 8 characters: A - Z, five more characters, then 00 - 99.' };
      }
      return { value: t };
    }
    if (key === 'helpFile') {
      if (t === '') return { value: '' };
      if (t.length > 8 || t.indexOf(' ') >= 0) return { error: online ? 'A document name is 1 - 8 characters.' : 'A file name is up to 8 characters.' };
      if (online && hasBad(t, SFGR_DOCUMENT_BAD_CHARS)) return { error: 'A document name has none of the characters ? quote slash period hyphen = > comma *.' };
      if (online && SFGR_DOCUMENT_RESERVED.indexOf(t) >= 0) return { error: t + ' cannot be a document name.' };
      return { value: t };
    }
    if (key === 'helpLibrary') {
      if (t === '') return { value: '' };
      if (t.length > 8 || t.indexOf(' ') >= 0) return { error: online ? 'A folder name is up to 8 characters.' : 'A library name is up to 8 characters.' };
      if (online && SFGR_FOLDER_RESERVED.indexOf(t) >= 0) return { error: t + ' cannot be a folder name.' };
      if (!online && String(values.helpFile || '').trim() === '') return { error: 'A library goes with a file name; enter the file first.' };
      return { value: t };
    }
    return { value: raw };
  }

  function renderSfgrHelpProps(rec) {
    const esc = DspfEngine.escapeHtml;
    const entry = sfgrHEntry(selectedHelpSourceLine);
    if (!entry) { selectedHelpSourceLine = null; renderSfgrReadOnlyProps(rec.name); return; }
    const v = entry.values;
    const online = (v.onlineDocument || '').trim() === 'Y';
    const ul = entry.upperLeft, lr = entry.lowerRight;
    const maxRow = rec.sfgr.columns132 ? 27 : 24;
    const maxCol = rec.sfgr.columns132 ? 132 : 80;
    const cell = (key, label, value, max) => '<div class="sfgr-corner-cell"><span class="hint-small">' + label + '</span><input type="text" maxlength="2" data-sfgr-key="' + key + '" data-sfgr-kind="corner" value="' + (value == null ? '' : value) + '" /></div>';
    let html = '<div class="sfgr-help-panel sfgr-field-panel" data-sfgr-line="' + entry.line + '">';
    html += '<div class="props-back"><a href="#" id="sfgrHelpBack">&larr; Format ' + esc(rec.name) + '</a></div>';
    html += '<div class="rename-error" id="sfgrHelpError"></div>';
    html += sfgrActionsHtml([['duplicate', 'Duplicate', false, 'Copy this help area to just after it'], ['copy', 'Copy', false, 'Copy this help area to paste into a format (Ctrl+C)'], ['cut', 'Cut', false, 'Copy this help area and remove it (Ctrl+X)'], ['delete', 'Delete', false, 'Delete this help area']]);
    html += '<h3>' + (online ? 'Help text (online document)' : 'Help area (display format)') + '</h3>';
    html += sfgrCheckRow('onlineDocument', 'Online document', '53', online);
    html += sfgrTextRow('name', online ? 'Help text label' : 'Help format name', '7 - 14', v.name || '', 8, online ? '1 - 8 characters, A - Z # $ @ first, no comma, quote or blank.' : '8 characters: A - Z, five more, then 00 - 99 (up to 100 formats per help area).');
    html += sfgrTextRow('helpFile', online ? 'Document name' : 'Help display file', '16 - 23', v.helpFile || '', 8, online ? 'Not ALL, SYSTEM, NEW or DIR; none of the characters ? quote slash period hyphen = > comma *.' : 'Blank = the display file in use.');
    html += sfgrTextRow('helpLibrary', online ? 'Folder name' : 'Help library', '25 - 32', v.helpLibrary || '', 8, online ? 'Not ALL, #LIBRARY, F1, READER, PRINT or DISK.' : 'Only with a file name.');
    html += '<h3>Help area on the screen</h3><div class="hint-small">Rows count from the start line of the format. Fill all four boxes (rows 1 - ' + maxRow + ', columns 1 - ' + maxCol + '), or clear all four for a null help area (reached with Page Down or Page Up only).</div>';
    html += '<div class="sfgr-corner-row"><div class="hint-small">Upper left (34 - 37)</div>' + cell('ulRow', 'Row', ul && ul.row) + cell('ulColumn', 'Column', ul && ul.column) + '</div>';
    html += '<div class="sfgr-corner-row"><div class="hint-small">Lower right (39 - 42)</div>' + cell('lrRow', 'Row', lr && lr.row) + cell('lrColumn', 'Column', lr && lr.column) + '</div>';
    html += '<h3>Display</h3>';
    html += sfgrIndicatorRow('suppressSelection', 'Suppress selection', '44 - 45', v.suppressSelection, { noYes: true, noLabel: 'Never (blank)' });
    html += sfgrIndicatorRow('restoreFormat', 'Restore display format', '47 - 48', v.restoreFormat, { yes: '', no: 'N', yesLabel: 'Yes (blank)', noLabel: 'No (N)' });
    html += sfgrIndicatorRow('boundary', 'Boundary', '50 - 51', v.boundary, { no: 'N', noLabel: 'No (N)' });
    html += '<div class="hint-small">Restore display format is checked for syntax and ignored on the AS/400.</div>';
    html += '<h3>Source</h3>' + sfgrRowsHtml([['Source line', String(entry.line)], ['Format', rec.name]]);
    html += '</div>';
    propsBody.innerHTML = html;
    wireSfgrHelpProps(rec, entry.line);
  }

  function sfgrSetHelpValue(rec, line, key, raw) {
    const errorEl = document.getElementById('sfgrHelpError');
    if (errorEl) errorEl.textContent = '';
    const refused = (reason) => { if (errorEl) errorEl.textContent = reason; };
    const entry = sfgrHEntry(line);
    if (!entry) { refused('This entry is no longer in the source.'); return false; }
    let online = (entry.values.onlineDocument || '').trim() === 'Y';
    let value = raw;
    if (key === 'onlineDocument') {
      online = raw === 'Y';
      const named = sfgrHelpValue('name', entry.values.name, online, entry.values);
      if (named.error) { refused('Not changed: ' + named.error); return false; }
    } else if (key === 'name' || key === 'helpFile' || key === 'helpLibrary') {
      const checked = sfgrHelpValue(key, raw, online, entry.values);
      if (checked.error) { refused(checked.error); return false; }
      value = checked.value;
    }
    return commitSfgrChange((text) => SfgrWriter.setValue(text, { line: line }, key, value), null, refused);
  }

  // The four corner boxes are one edit: all blank (a null area) or all four filled and in order.
  function sfgrSetCorners(rec, line, root) {
    const errorEl = document.getElementById('sfgrHelpError');
    if (errorEl) errorEl.textContent = '';
    const refused = (reason) => { if (errorEl) errorEl.textContent = reason; };
    const box = (k) => root.querySelector('[data-sfgr-key="' + k + '"]').value.trim();
    const raw = { ulRow: box('ulRow'), ulColumn: box('ulColumn'), lrRow: box('lrRow'), lrColumn: box('lrColumn') };
    const filled = Object.keys(raw).filter((k) => raw[k] !== '');
    if (filled.length === 0) {
      return commitSfgrChange((text) => {
        const one = SfgrWriter.setValue(text, { line: line }, 'upperLeft', '');
        if (!one.ok) return one;
        const two = SfgrWriter.setValue(one.text, { line: line }, 'lowerRight', '');
        return two.ok ? { ok: true, text: two.text, changed: one.changed || two.changed } : two;
      }, null, refused);
    }
    if (filled.length < 4) { refused('Fill in all four boxes (row and column of both corners), or clear all four for a null help area.'); return false; }
    const maxRow = rec.sfgr.columns132 ? 27 : 24;
    const maxCol = rec.sfgr.columns132 ? 132 : 80;
    const n = {};
    for (const k of Object.keys(raw)) {
      if (!/^[0-9]+$/.test(raw[k])) { refused('The corner boxes take whole numbers.'); return false; }
      n[k] = Number(raw[k]);
      const isRow = k.slice(2) === 'Row';
      if (n[k] < 1 || n[k] > (isRow ? maxRow : maxCol)) { refused('A corner ' + (isRow ? 'row is 1 - ' + maxRow : 'column is 1 - ' + maxCol) + '.'); return false; }
    }
    if (n.lrRow < n.ulRow || n.lrColumn < n.ulColumn) { refused('The lower right corner is at or below and right of the upper left corner.'); return false; }
    return commitSfgrChange((text) => {
      const one = SfgrWriter.setValue(text, { line: line }, 'upperLeft', { row: n.ulRow, column: n.ulColumn });
      if (!one.ok) return one;
      const two = SfgrWriter.setValue(one.text, { line: line }, 'lowerRight', { row: n.lrRow, column: n.lrColumn });
      return two.ok ? { ok: true, text: two.text, changed: one.changed || two.changed } : two;
    }, null, refused);
  }

  function wireSfgrHelpProps(rec, line) {
    const root = propsBody.querySelector('.sfgr-help-panel');
    if (!root) return;
    sfgrAttachRawSection(root, line);
    const back = document.getElementById('sfgrHelpBack');
    if (back) back.addEventListener('click', (e) => { e.preventDefault(); selectedHelpSourceLine = null; renderProps(rec.name); });
    wireSfgrControls(root, 'sfgrHelpError', (key, value) => sfgrSetHelpValue(rec, line, key, value));
    wireSfgrActions(root, {
      duplicate: () => sfgrDuplicateEntry(line, 'sfgrHelpError', true),
      copy: () => sfgrCopyEntries(false),
      cut: () => sfgrCopyEntries(true),
      delete: () => sfgrDeleteEntries([line], 'sfgrHelpError')
    });
    root.addEventListener('change', (e) => {
      const el = e.target;
      if (el.getAttribute && el.getAttribute('data-sfgr-kind') === 'corner') sfgrSetCorners(rec, line, root);
    });
  }

  function renderSfgrReadOnlyProps(recordName) {
    const esc = DspfEngine.escapeHtml;
    const rec = model.records.find((r) => r.name === recordName);
    const found = selectedKey ? findFieldBySourceLine(selectedKey.sourceLine) : null;
    let html = '<div class="sfgr-props">';
    if (found && found.field && found.field.sfgr) {
      renderSfgrFieldProps(found);
      return;
    } else if (rec && rec.sfgr && selectedHelpSourceLine != null) {
      renderSfgrHelpProps(rec);
      return;
    } else if (found && found.field && found.field.sfgr && false) {
      const f = found.field;
      const sf = f.sfgr;
      const rf = found.record.sfgr || {};
      const startLine = rf.startLine == null ? 1 : rf.startLine;
      const isConstant = f.nameType === 'CONSTANT';
      const rows = [
        [isConstant ? 'Constant' : 'Field', '<code>' + esc(sf.specName || '(no name)') + '</code>', true],
        ['Source lines', sf.endLine > sf.line ? sf.line + ' - ' + sf.endLine + ' (continued)' : String(sf.line)],
        ['Line / column', 'line ' + f.location.line + ', column ' + f.location.column + ' (row ' + (startLine + f.location.line - 1) + ' on the screen)'],
        ['Length', f.length == null ? '' : f.length]
      ];
      if (!isConstant) rows.push(['Usage', f.usage || '']);
      rows.push(['Data type', (sf.sfgrDataType || '(any)') + (f.dataType ? '  (DDS ' + f.dataType + ')' : '')]);
      if (isConstant) rows.push(['Text', '<code>' + esc(f.constantValue == null ? '' : f.constantValue) + '</code>', true]);
      if (sf.message) rows.push(['Message', 'id ' + sf.message.id + (sf.message.member ? ', member ' + sf.message.member : '')]);
      html += '<h3>' + (isConstant ? 'Constant' : 'Field') + '</h3>' + sfgrRowsHtml(rows);
      const kws = (f.keywords || []).map((k) => {
        const cond = sfgrConditionText(k);
        return [k.name + (k.parameters ? '(' + k.parameters + ')' : ''), cond ? 'when ' + cond : 'always'];
      });
      if (kws.length) html += '<h3>Attributes</h3>' + sfgrRowsHtml(kws);
    } else if (rec && rec.sfgr) {
      renderSfgrFormatProps(rec);
      return;
    } else if (rec && rec.sfgr && false) {
      const r = rec.sfgr;
      const start = r.startLineVariable ? 'V (set by the program)' : (r.startLine == null ? 'blank (line 1)' : r.startLine);
      const rows = [
        ['Format', '<code>' + esc(rec.name) + '</code>', true],
        ['Source lines', r.sourceLine + ' - ' + r.endLine],
        ['Start line (17 - 18)', start],
        ['Lines to clear (19 - 20)', r.linesToClear == null ? 'blank (all)' : r.linesToClear],
        ['Screen width (39)', r.columns132 ? '132 columns' : '80 columns']
      ];
      html += '<h3>Format</h3>' + sfgrRowsHtml(rows);
      const other = SFGR_S_LABELS.map((l) => [l[1] + ' (' + l[2] + ')', (r.values && r.values[l[0]]) || '']);
      html += '<h3>Display control</h3>' + sfgrRowsHtml(other);
      const km = r.keyMask || { text: '', functionKeys: [], commandKeys: [], invalid: [] };
      html += '<h3>Key mask (64 - 79)</h3>' + sfgrRowsHtml([
        ['Mask', km.text || '(empty)'],
        ['Function keys', km.functionKeys.map((k) => k.char + ' ' + k.name).join(', ') || 'none'],
        ['Command keys', km.commandKeys.map((k) => k.char + ' (CF' + (k.number < 10 ? '0' : '') + k.number + ')').join(', ') || 'none'],
        ['Not a key', km.invalid.join(' ') || 'none']
      ]);
      html += '<h3>Other</h3>' + sfgrRowsHtml([['Help areas (H)', (r.help || []).length], ['*DDS blocks', (r.passThrough || []).length]]);
    } else {
      html += '<div class="empty-state">Select a format, field or constant.</div>';
    }
    html += '</div>';
    propsBody.innerHTML = html;
  }

  function renderProps(recordName) {
    renderBreadcrumb(recordName);
    if (sourceKind === 'sfgr') {
      if (selectedKeys.length > 1 && renderSfgrMultiProps(recordName)) return;
      renderSfgrReadOnlyProps(recordName);
      return;
    }
    if (pendingPlacement) { renderPlacementProps(recordName); return; }
    if (showFileProps) { renderFileProps(); return; }
    // Task L10: more than one field selected (shift/ctrl-click or
    // rubber-band drag-select on the canvas) shows a compact multi-field
    // panel instead of the single-field one - see renderMultiFieldProps' own
    // doc comment for why it only covers Style (Color & attributes) plus
    // delete/cut/copy/duplicate, not every single-field property.
    if (selectedKeys.length > 1) { renderMultiFieldProps(recordName); return; }
    if (selectedKey) { renderFieldProps(recordName); return; }
    if (selectedHelpSourceLine != null) { renderHelpProps(recordName); return; }
    renderRecordProps(recordName);
  }

  /**
   * Persistent "File > Record: X > Field: Y" trail above the props body -
   * lets you jump straight back to the record or file level without
   * deselecting on the canvas first. Rebuilt on every renderProps() call
   * (cheap - it's a handful of spans) so it always reflects current state.
   */
  function renderBreadcrumb(recordName) {
    const rec = model.records.find((r) => r.name === recordName);
    const atRecord = !showFileProps && !selectedKey && selectedHelpSourceLine == null && !pendingPlacement;
    let html = '<div class="props-breadcrumb">';
    html += '<span class="crumb' + (showFileProps ? ' current' : '') + '" id="crumb-file">File' + compileBadgeHtml(compileFileCounts()) + '</span>';
    if (rec) {
      html += '<span class="crumb-sep">&rsaquo;</span>';
      html += '<span class="crumb' + (atRecord ? ' current' : '') + '" id="crumb-record">' + (sourceKind === 'sfgr' ? 'Format: ' : 'Record: ') + DspfEngine.escapeHtml(rec.name) + compileBadgeHtml(compileIndex.byRecord[rec.name]) + '</span>';
    }
    if (selectedKeys.length > 1) {
      html += '<span class="crumb-sep">&rsaquo;</span><span class="crumb current">' + selectedKeys.length + ' fields selected</span>';
    } else if (selectedKey) {
      const found = findFieldBySourceLine(selectedKey.sourceLine);
      const field = found && found.field;
      const rawLabel = field ? (field.nameType === 'CONSTANT' ? (field.constantValue || '(constant)') : (field.name || '(field)')) : '';
      const label = rawLabel.length > 18 ? rawLabel.slice(0, 18) + '\u2026' : rawLabel;
      html += '<span class="crumb-sep">&rsaquo;</span><span class="crumb current">Field: ' + DspfEngine.escapeHtml(label) + compileBadgeHtml(compileCountsOf(compileIndex.byField[selectedKey.sourceLine])) + '</span>';
    } else if (selectedHelpSourceLine != null) {
      html += '<span class="crumb-sep">&rsaquo;</span><span class="crumb current">' + (sourceKind === 'sfgr' ? 'Help area' : 'Help entry') + '</span>';
    } else if (pendingPlacement) {
      let placementLabel;
      if (pendingPlacement.kind === 'COPY') placementLabel = 'Place copy';
      else if (pendingPlacement.kind === 'DBFIELDS') {
        const n = pendingDbFieldsSource ? pendingDbFieldsSource.fields.length : 0;
        placementLabel = 'Place ' + n + ' field' + (n === 1 ? '' : 's');
      } else placementLabel = 'New ' + (pendingPlacement.kind === 'CONSTANT' ? 'constant' : 'field');
      html += '<span class="crumb-sep">&rsaquo;</span><span class="crumb current">' + placementLabel + '</span>';
    }
    html += '</div>';
    html += compileMessagesBlockHtml(rec, atRecord);
    propsBreadcrumb.innerHTML = html;
    bindCompileRows(propsBreadcrumb);

    const fileCrumb = document.getElementById('crumb-file');
    if (fileCrumb) fileCrumb.addEventListener('click', () => {
      if (showFileProps || sourceKind === 'sfgr') return; // an SFGR file has no file-level keywords
      showFileProps = true;
      clearSelection();
      selectedHelpSourceLine = null;
      pendingPlacement = null;
      pendingCopySource = null;
      pendingDbFieldsSource = null;
      render();
    });
    const recordCrumb = document.getElementById('crumb-record');
    if (recordCrumb) recordCrumb.addEventListener('click', () => {
      if (atRecord) return;
      showFileProps = false;
      clearSelection();
      selectedHelpSourceLine = null;
      pendingPlacement = null;
      pendingCopySource = null;
      pendingDbFieldsSource = null;
      render();
    });
  }

  /** Builds a tab strip + its panels. tabs: [{id, label, content}]. */
  function tabsHtml(tabs, activeId) {
    let html = '<div class="props-tabs">';
    tabs.forEach((t) => { html += '<button type="button" class="props-tab' + (t.id === activeId ? ' active' : '') + '" data-tab="' + t.id + '">' + t.label + '</button>'; });
    html += '</div>';
    tabs.forEach((t) => { html += '<div class="props-tab-panel' + (t.id === activeId ? ' active' : '') + '" data-tab-panel="' + t.id + '">' + t.content + '</div>'; });
    return html;
  }

  /** Wires click handlers for a tabsHtml()-produced strip. onSwitch(id) fires after switching. */
  function wireTabs(root, onSwitch) {
    root.querySelectorAll('.props-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-tab');
        root.querySelectorAll('.props-tab').forEach((b) => b.classList.toggle('active', b === btn));
        root.querySelectorAll('.props-tab-panel').forEach((p) => p.classList.toggle('active', p.getAttribute('data-tab-panel') === id));
        if (onSwitch) onSwitch(id);
      });
    });
  }

  /** Same idea as tabsHtml() but with its own .props-subtab / .props-subtab-panel
   *  classes/attributes, so it can be nested INSIDE a single tabsHtml() panel
   *  (e.g. R1's 8 category panels living inside the record Properties
   *  panel's own Keywords tab) without wireTabs()'s querySelectorAll(root)
   *  also catching and mis-wiring these inner buttons. */
  function subtabsHtml(tabs, activeId) {
    let html = '<div class="props-subtabs">';
    tabs.forEach((t) => { html += '<button type="button" class="props-subtab' + (t.id === activeId ? ' active' : '') + '" data-subtab="' + t.id + '">' + t.label + '</button>'; });
    html += '</div>';
    tabs.forEach((t) => { html += '<div class="props-subtab-panel' + (t.id === activeId ? ' active' : '') + '" data-subtab-panel="' + t.id + '">' + t.content + '</div>'; });
    return html;
  }

  /** Wires click handlers for a subtabsHtml()-produced strip. Scope 'root' to
   *  just the subtabs' own container (not the whole propsBody) so an outer
   *  wireTabs() call sharing the same propsBody never sees these buttons. */
  function wireSubTabs(root, onSwitch) {
    root.querySelectorAll('.props-subtab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-subtab');
        root.querySelectorAll('.props-subtab').forEach((b) => b.classList.toggle('active', b === btn));
        root.querySelectorAll('.props-subtab-panel').forEach((p) => p.classList.toggle('active', p.getAttribute('data-subtab-panel') === id));
        if (onSwitch) onSwitch(id);
      });
    });
  }

  /**
   * Bug fix - every accordion (Color & attributes, Error messages, Keying
   * options, Advanced/raw keywords, etc.) used to snap back CLOSED on every
   * single edit inside it, because the props panel fully re-renders from
   * scratch on every commit (see commitSourceChange's own render() call)
   * and openByDefault was a fixed true/false with no memory of what the
   * person actually had open - e.g. picking a color from Color &
   * attributes' own dropdown would immediately re-collapse the very
   * accordion the person was still working in. accordionOpenState (a
   * plain Map, declared once below, never reset - it just accumulates one
   * entry per accordion the person has ever toggled this session) now
   * remembers each accordion's open/closed state across re-renders, keyed
   * by a caller-supplied key that must be unique across the WHOLE props
   * panel (not just within one call site) - e.g. 'field-42::keying-
   * options', so the same-labelled accordion on two different fields (or a
   * multi-select) tracks independently. A single delegated 'toggle'
   * listener (wired once, right below, NOT re-wired per render) keeps the
   * map in sync; native details toggle events don't bubble, but DO still
   * reach a capturing-phase listener on an ancestor regardless, which is
   * exactly what that listener uses.
   */
  function accordionHtml(key, label, bodyHtml, openByDefault) {
    const isOpen = accordionOpenState.has(key) ? accordionOpenState.get(key) : !!openByDefault;
    return '<details class="props-accordion" data-accordion-key="' + DspfEngine.escapeHtml(key) + '"' + (isOpen ? ' open' : '') + '><summary>' + label + '</summary><div class="props-accordion-body">' + bodyHtml + '</div></details>';
  }

  /**
   * File-level keywords (DSPSIZ, REF, CAxx, INDARA, PRINT, etc.) - the ones
   * that apply to the whole display file rather than any one record
   * format. Reuses the same generic keyword-chip editor every other panel
   * uses (keywordEditorHtml/wireKeywordEditor), applying immediately on
   * add/remove via DspfWriter.applyFileUpdate - same "no separate Apply
   * button, keywords commit themselves" pattern the Record and Help-entry
   * panels already use (they have nothing else to Apply either).
   *
   * Command keys (CAxx/CFxx) get their own "Cmd keys" tab here, the same
   * shape a record's own Command keys tab already uses (see
   * renderRecordProps) - this used to be a separate, always-visible panel
   * in the left-hand aside, independent of whether File attributes or
   * Record properties was showing on the right; moved here so File
   * attributes is the single place to find every file-level keyword,
   * command keys included, matching how record-level command keys already
   * live inside that record's own properties rather than somewhere else.
   * availableCommandKeyNumbers only needs the file's OWN keywords here - a
   * number already used by some record does NOT block adding it at the file
   * level too (that record's own definition simply keeps overriding the
   * file-level one it now shares a number with; see the comment above
   * DspfWriter.availableCommandKeyNumbers). Task L31: this now uses
   * DspfWriter.allCommandKeyNumbers() (always "01".."24") instead - a
   * number already used WITHIN this same scope no longer excludes it
   * either, since real SDA allows multiple independently-conditioned
   * instances of the same number (see setCommandKeyAt's own doc comment).
   */

  function renderFileProps() {
    const panels = WebviewClientHelpers.fileKeywordsPanelsHtml(model.fileKeywords, expandedKeywordConditioning, model);
    const availableForFile = DspfWriter.allCommandKeyNumbers();
    const commandKeysHtml = WebviewClientHelpers.commandKeysSectionHtml('file-level', model.fileKeywords, availableForFile, 'file', expandedKeywordConditioning);
    // Task L13 - file-level comment lines (the same "preamble" area file
    // keywords like DSPSIZ live in) get their own tab, same shape as the
    // record-level Structure tab's own Comments section below.
    const fileComments = DspfWriter.getFileComments(model);
    const fileCommentsHtml = commentsListHtml(fileComments, 'filecomments', true);
    let html = '<div class="status" style="margin-bottom:12px;">SDA-style keyword picker for the whole display file - not tied to any one record format.</div>';
    html += tabsHtml([
      { id: 'general', label: 'General', content: panels.general },
      { id: 'indicator', label: 'Indicator', content: panels.indicatorKeywords },
      { id: 'commandkeys', label: 'Cmd keys', content: commandKeysHtml },
      { id: 'print', label: 'Print', content: panels.print },
      { id: 'help', label: 'Help', content: panels.help },
      { id: 'sizes', label: 'Display sizes', content: panels.displaySizes },
      { id: 'dbcs', label: 'DBCS', content: panels.dbcsConversion },
      { id: 'alternate', label: 'Alternate', content: panels.alternate },
      { id: 'wdwborder', label: 'Window Border', content: panels.windowBorder },
      { id: 'menubar', label: 'Menu-bar', content: panels.menuBar },
      { id: 'comments', label: 'Comments', content: fileCommentsHtml },
    ], activeFileTab);
    html += accordionHtml('file::raw', 'Advanced / raw keywords', WebviewClientHelpers.keywordEditorHtml(model.fileKeywords, 'file', expandedKeywordConditioning), false);
    propsBody.innerHTML = html;
    wireTabs(propsBody, (id) => { activeFileTab = id; });

    WebviewClientHelpers.wireFileKeywordsPanels(() => model.fileKeywords, (newKeywords) => commitFileEdit(newKeywords), expandedKeywordConditioning, () => renderFileProps(), () => model);
    WebviewClientHelpers.wireCommandKeysSection('file', model.fileKeywords, (newKeywords) => commitFileEdit(newKeywords), expandedKeywordConditioning, () => renderFileProps(), (name) => DspfWriter.moubtnCommandKeyConflictReason({ name }, model.fileKeywords, model.records.map((r) => r.keywords || [])));
    WebviewClientHelpers.wireKeywordEditor(model.fileKeywords, (newKeywords) => commitFileEdit(newKeywords), 'file', expandedKeywordConditioning, () => renderFileProps());
    wireCommentsSection(
      'filecomments',
      () => DspfWriter.getFileComments(model),
      0,
      (comments, fallbackAfterLine, desiredLine, text) => commitSourceChange((lines) => DspfWriter.addComment(lines, comments, fallbackAfterLine, text, desiredLine, sourceLineMax)),
      (line, text) => commitSourceChange((lines) => DspfWriter.updateComment(lines, line, text, sourceLineMax)),
      (line) => commitSourceChange((lines) => DspfWriter.deleteComment(lines, line))
    );
  }

  function commitFileEdit(newKeywords) {
    commitSourceChange((lines) => DspfWriter.applyFileKeywordsUpdate(model, lines, newKeywords));
  }

  function renderFieldProps(recordName) {
    const found = findFieldBySourceLine(selectedKey.sourceLine);
    const field = found && found.field;
    const ownerRecordName = found && found.record.name;
    if (!field) { clearSelection(); renderRecordProps(recordName); return; }

    const editable = DspfWriter.isEditable(field);
    const isConstant = field.nameType === 'CONSTANT';
    // A "system value" constant (DATE/TIME/USER/SYSNAME) parses as a
    // plain CONSTANT (DDS leaves its name column blank, same as an ordinary
    // literal - see dspfParser.ts's nameTypeFor) but is fundamentally
    // different from one: its displayed value comes from the SYSTEM at
    // runtime, not from "constantValue" (which is null for these - there's
    // no literal text to store). Bug fixed here: this used to only
    // recognize DATE/TIME, silently missing USER and SYSNAME -
    // which meant editing OR adding a *USER/*SYSNAME placeholder fell
    // through to the plain-literal-text code path below. That path always
    // sends "updates.constantValue" on every Apply click (even one that
    // only touched Line/Column), and DspfWriter.buildFunctionAreaText
    // writes ANY non-null constantValue as a quoted literal regardless of
    // what keywords are also present - so simply opening a *USER field and
    // clicking Apply for an unrelated reason silently corrupted it into
    // invalid DDS carrying BOTH an empty '' literal AND the USER keyword
    // on the same line. Now consistently recognized (matching
    // DspfEngine.fieldDisplayText's own list below) and given its own
    // dedicated, non-destructive UI instead of the free-text Text input.
    //
    // I-33 finding: this list previously also included 'PAGNBR', which is
    // not a real DDS keyword at all - it does not appear anywhere in
    // docs/sda-reference/source/DDS_Keyword_V7r6.txt. IBM's own "Constant
    // fields" rules (~line 671) document only SIX ways to supply a
    // constant's value: explicit/implicit DFT, DATE, TIME, SYSNAME, USER,
    // or MSGCON. Writing a bare PAGNBR keyword (as this code previously
    // did, inherited from RPG's unrelated *PAGNBR special word) produced
    // invalid DDS that would fail a real CRTDSPF compile - the same class
    // of bug I-2 found in PRTFILE. Removed with no replacement (there is
    // no DDS mechanism for a display-file "page number" constant - page
    // numbering is a print/report-writer concern, not a display field
    // one). MSGCON is added below as its own dedicated form instead, since
    // unlike the other four it takes three parameters rather than none.
    const SYSTEM_VALUE_KEYWORD_NAMES = DspfWriter.systemValueConstantKeywords(); // Task I-121: KeywordSpec's own fact
    const isSystemValueConstant = isConstant && field.keywords.some((k) => SYSTEM_VALUE_KEYWORD_NAMES.indexOf(k.name) !== -1);
    // MSGCON(length message-ID [library-name/]message-file-name) is the
    // sixth documented way to supply a constant's value: its text comes
    // from a message description rather than a literal or a system value.
    // Mutually exclusive with DATE/DFT/EDTCDE/EDTWRD/TIME per its own
    // keyword text, so - like isSystemValueConstant above - this is its
    // own dedicated, non-destructive UI rather than falling through to the
    // plain-literal-text Text input.
    const isMsgConConstant = isConstant && field.keywords.some((k) => k.name === 'MSGCON');
    // HTML is a SEVENTH way to supply a constant's value, structurally
    // identical to MSGCON above (a keyword-driven, non-literal value)
    // even though IBM's own "Constant fields" rules list (~line 671)
    // only documents six - HTML was evidently added to the DDS language
    // after that enumeration was written. Same non-destructive
    // dedicated-UI treatment as isSystemValueConstant/ isMsgConConstant
    // above, reusing DspfWriter.getFileQuotedText/
    // setFileQuotedText/quoteDdsLiteral directly (HTML's own grammar -
    // HTML('value') - is a single quoted-literal parameter, the exact
    // shape those helpers already handle for HLPTITLE/TEXT/etc.) rather
    // than needing new parse/format functions the way MSGCON's own
    // 3-token grammar did.
    const isHtmlConstant = isConstant && field.keywords.some((k) => k.name === 'HTML');
    let html = '';
    if (!editable) html += '<div class="warn">Multi-group or &gt;3-indicator conditioning — editing this field is disabled to avoid corrupting it. Edit the source directly.</div>';

    // --- Basic tab: identity (name/text, length/decimals or fill, type/usage) ---
    let basicHtml = '';
    if (isSystemValueConstant) {
      // A system-value constant has no literal text at all - its whole
      // identity is WHICH system value it displays. Exactly one of these
      // four keywords is expected at a time (they're mutually exclusive
      // ways of filling in "the system supplies this"), so this is a
      // single-select dropdown, not a repeatable keyword list - switching
      // it removes whichever one was there and adds the newly chosen one
      // (see the Apply handler below). EDTCDE/EDTWRD (common on DATE/TIME -
      // e.g. inserting slashes into a date) still live in the Attributes
      // tab below, unaffected by this dropdown.
      const currentSysKw = field.keywords.find((k) => SYSTEM_VALUE_KEYWORD_NAMES.indexOf(k.name) !== -1);
      basicHtml += '<div class="field-row"><label>System value</label><select id="p-const-sysval">' +
        SYSTEM_VALUE_KEYWORD_NAMES.map((v) => '<option value="' + v + '"' + (currentSysKw && currentSysKw.name === v ? ' selected' : '') + '>' + DspfWriter.systemValueConstantLabel(v) + '</option>').join('') +
        '</select></div>';
      basicHtml += '<div class="hint-small">This field shows a system-supplied value, not literal text - the design preview shows a live placeholder (e.g. today\u2019s date), and the real value fills in at runtime.</div>';
    } else if (isMsgConConstant) {
      // A MSGCON constant, like a system-value one, has no literal text of
      // its own - its whole identity is the message it points to. Broken
      // out into the same structured Length/Message ID/Message file/
      // Library prompts real SDA uses for MSGID's own parameters (see
      // DspfWriter.parseMsgConParams/formatMsgConParams's own doc comment
      // for MSGCON's exact grammar).
      const msgConKw = field.keywords.find((k) => k.name === 'MSGCON');
      const parsed = DspfWriter.parseMsgConParams(msgConKw ? msgConKw.parameters : '');
      basicHtml += '<div class="field-row"><label>Length</label><input type="number" id="p-const-msgcon-length" min="' + DspfWriter.msgconLengthRange().min + '" max="' + DspfWriter.msgconLengthRange().max + '" value="' + DspfEngine.escapeHtml(parsed.length) + '" /></div>';
      basicHtml += '<div class="field-row"><label>Message ID</label><input type="text" id="p-const-msgcon-msgid" value="' + DspfEngine.escapeHtml(parsed.msgId) + '" placeholder="MSG0001" /></div>';
      // Advisory only - a message ID that is not the usual seven characters is not refused.
      const msgConIdNote = DspfWriter.msgconMessageIdAdvisory(parsed.msgId);
      if (msgConIdNote) basicHtml += '<div class="hint-small warn" id="p-const-msgcon-msgid-note">' + DspfEngine.escapeHtml(msgConIdNote) + '</div>';
      basicHtml += '<div class="two-col"><div class="field-row"><label>Message file</label><input type="text" id="p-const-msgcon-msgfile" value="' + DspfEngine.escapeHtml(parsed.msgFile) + '" /></div>';
      basicHtml += '<div class="field-row"><label>Library</label><input type="text" id="p-const-msgcon-library" value="' + DspfEngine.escapeHtml(parsed.library) + '" placeholder="*LIBL" /></div></div>';
      basicHtml += '<div class="hint-small">This field\u2019s text is pulled from a message description at run time, not typed in here - the design preview shows the message ID as a placeholder.</div>';
    } else if (isHtmlConstant) {
      // An HTML constant's "value" is the literal HTML tag text passed
      // to the keyword itself (HTML('<TITLE>')), not constantValue -
      // same non-literal-text posture as MSGCON above.
      // getFileQuotedText/quoteDdsLiteral already unquote/quote this
      // exactly the way HLPTITLE's own free-text field does.
      const htmlText = DspfWriter.getFileQuotedText(field.keywords, 'HTML');
      basicHtml += '<div class="field-row"><label>HTML tag</label><input type="text" id="p-const-html-text" value="' + DspfEngine.escapeHtml(htmlText) + '" placeholder="&lt;TITLE&gt;" /></div>';
      basicHtml += '<div class="hint-small">Sent as a Hypertext Markup Language tag alongside the 5250 data stream (only processed by a 5250 Workstation Gateway device) - the design preview shows the tag text itself, not rendered HTML.</div>';
    } else if (isConstant) {
      // A constant has no name/length/data type/usage of its own - its whole
      // identity IS its literal text, which was previously not editable
      // here at all (only its position, via drag). DspfWriter.applyFieldUpdate
      // already supported writing back a new constantValue; only the input
      // to drive it was missing.
      basicHtml += '<div class="field-row"><label>Text</label><input type="text" id="p-const-text" value="' + DspfEngine.escapeHtml(field.constantValue || '') + '" /></div>';
      // "Fill constant with characters" - repeats a single character across a
      // chosen length (e.g. a row of dashes as a visual divider). Populates
      // the Text input above rather than committing on its own, so it lines
      // up with "Center" below (Position tab) and the shared Apply changes
      // button - one commit for whatever combination of position/text/fill
      // was touched.
      basicHtml += '<div class="two-col"><div class="field-row"><label>Fill character</label><input type="text" id="p-fill-char" maxlength="1" value="." /></div>';
      basicHtml += '<div class="field-row"><label>Fill length</label><input type="number" id="p-fill-len" min="1" value="' + Math.max(1, (field.constantValue || '').length || 10) + '" /></div></div>';
      basicHtml += '<button id="p-fill" class="secondary" style="width:100%;margin-bottom:12px;">Fill</button>';
    } else {
      basicHtml += '<div class="field-row"><label>Name</label><input type="text" id="p-name" value="' + (field.name || '') + '" /></div>';
      // A reference field's length may be blank (use the referenced field's),
      // absolute, or +n/-n (increase/decrease it) - so it is a text box there; a
      // number box everywhere else.
      if (field.isReference) {
        basicHtml += '<div class="two-col"><div class="field-row"><label>Length</label><input type="text" id="p-length" placeholder="blank, n, +n or -n" title="Blank uses the length of the referenced field; +n / -n increases / decreases it." value="' + (field.lengthAdjust != null ? (field.lengthAdjust < 0 ? '-' : '+') + Math.abs(field.lengthAdjust) : (field.length != null ? field.length : '')) + '" /></div>';
      } else {
        basicHtml += '<div class="two-col"><div class="field-row"><label>Length</label><input type="number" id="p-length" value="' + (field.length != null ? field.length : '') + '" /></div>';
      }
      basicHtml += '<div class="field-row"><label>Decimals</label><input type="number" id="p-dec" value="' + (field.decimalPositions != null ? field.decimalPositions : '') + '" /></div></div>';
      basicHtml += '<div class="two-col"><div class="field-row"><label>Data type</label><select id="p-type">' +
        WebviewClientHelpers.fieldDataTypeChoices(true).map((t) => '<option value="' + t + '"' + (field.dataType === t || (!field.dataType && t === '') ? ' selected' : '') + '>' + (t || '(blank)') + '</option>').join('') + '</select></div>';
      basicHtml += '<div class="field-row"><label>Usage</label><select id="p-usage">' + ['O', 'I', 'B', 'H', 'M', 'P'].map((u) => '<option value="' + u + '"' + (field.usage === u ? ' selected' : '') + '>' + u + '</option>').join('') + '</select></div></div>';
    }

    // --- Position tab: line/col + center helper ---
    let positionHtml = '';
    positionHtml += '<div class="two-col"><div class="field-row"><label>Line</label><input type="number" id="p-line" value="' + (field.location.line != null ? field.location.line : '') + '" /></div>';
    positionHtml += '<div class="field-row"><label>Column</label><input type="number" id="p-col" value="' + (field.location.column != null ? field.location.column : '') + '" /></div></div>';
    // "Center field/constant on screen" - fills the Column input above with
    // the column that centers the current width within the record's screen,
    // same populate-then-Apply pattern as Fill above (and for the same
    // reason: centering AND retyping the text/length in the same visit
    // should commit as one edit, not two).
    positionHtml += '<button id="p-center" class="secondary" style="width:100%;margin-bottom:12px;">Center on screen</button>';

    // --- Attributes tab: display attributes / validity & edit keywords ---
    // D2: gate which of the D1 panels below even apply to this field's
    // CURRENT usage/data type, matching real SDA's own "For Field Type"
    // column (see WebviewClientHelpers.fieldKeywordCategoryVisibility's own
    // doc comment). Constants have no usage/dataType of their own
    // (undefined here), which the gate treats the same as blank - "show
    // everything except what's explicitly usage-restricted" - so this
    // doesn't change a constant's existing Color & attributes visibility.
    const catVis = WebviewClientHelpers.fieldKeywordCategoryVisibility(field.usage, field.dataType);
    let attrsHtml = '';
    if (catVis.colorAndAttributes) attrsHtml += WebviewClientHelpers.colorAttrStatesHtml(field.keywords, 'field-' + field.sourceLine, expandedKeywordConditioning, accordionOpenState);
    if (!isConstant && field.isReference) {
      // Position 29 'R' - this field's length/type/decimals come from a
      // referenced database field (REF/REFFLD - see DspfEngine.resolveReferenceTarget)
      // rather than being typed in here. Offer to fetch the real values from
      // a connected IBM i and fill them in, same as real SDA does the moment
      // you type R and press Enter - see extension.ts's
      // handleResolveReferencedField for the Code for i round-trip itself.
      attrsHtml += '<button id="p-resolve-ref" class="secondary" style="width:100%;margin-bottom:12px;">Resolve Referenced Field (Code for i)</button>';
      // The referenced field's other keywords (TEXT, ALIAS, CCSID, editing,
      // date/time formats) are listed read-only - inherited, not copied into the
      // source, so a +n/-n length keeps working.
      const refDefinition = DspfEngine.lookupResolvedReference(model, found.record, field);
      attrsHtml += accordionHtml('field-' + field.sourceLine + '::reference-inherited', 'Inherited from referenced field', WebviewClientHelpers.referenceInheritedHtml({
        field: field,
        definition: refDefinition,
        inherited: refDefinition ? DspfEngine.inheritedReferenceKeywords(field, refDefinition) : null,
        effectiveLength: refDefinition ? DspfEngine.effectiveReferenceLength(field, refDefinition) : null,
      }), true);
    }
    if (!isConstant) {
      attrsHtml += WebviewClientHelpers.validityAndEditHtml(field.keywords, 'field-' + field.sourceLine, { includeValidity: catVis.validityAndErrorMessage, includeEditKeyword: catVis.editingKeywords }, expandedKeywordConditioning, accordionOpenState);
      // DATFMT/DATSEP (data type L) and TIMFMT/TIMSEP (data type T) are
      // gated purely by dataType, not by any
      // fieldKeywordCategoryVisibility() category - see
      // WebviewClientHelpers.dateTimeFormatHtml's own doc comment. Only
      // ever renders something for L or T; '' for every other data type
      // (including Z, which has no DATFMT/TIMFMT customization at all).
      attrsHtml += WebviewClientHelpers.dateTimeFormatHtml(field.keywords, 'field-' + field.sourceLine, field.dataType, accordionOpenState);
    } else if (isSystemValueConstant) {
      attrsHtml += WebviewClientHelpers.validityAndEditHtml(field.keywords, 'field-' + field.sourceLine, { includeValidity: false }, expandedKeywordConditioning, accordionOpenState);
    }
    if (!isConstant && catVis.errorMessages) {
      attrsHtml += accordionHtml('field-' + field.sourceLine + '::error-messages', 'Error messages', WebviewClientHelpers.errorMessageInstancesHtml(field.keywords, 'field-' + field.sourceLine, expandedKeywordConditioning), false);
    }
    // Remaining SDA "Select Field Keywords" categories (docs/sda-reference/
    // task D1) - collapsed by default, same as the Keywords/Conditioning
    // accordions below, since these are reached far less often than
    // Color & attributes / Validity check. Each gated per D2's usage-based
    // applicability rules above.
    if (!isConstant && catVis.keyingOptions) {
      attrsHtml += accordionHtml('field-' + field.sourceLine + '::keying-options', 'Keying options', WebviewClientHelpers.keyingOptionsHtml(field.keywords, 'field-' + field.sourceLine, expandedKeywordConditioning, field.dataType), false);
    }
    if (!isConstant && catVis.inputKeywords) {
      attrsHtml += accordionHtml('field-' + field.sourceLine + '::input-keywords', 'Input keywords', WebviewClientHelpers.inputKeywordsHtml(field.keywords, 'field-' + field.sourceLine, expandedKeywordConditioning, field.dataType), false);
    }
    // ENTFLDATR is documented \"field-level, record-level, or file-level\"
    // (record and file were already offered); this is the field-level
    // form, reusing the same entFldAtrHtml/wireEntFldAtrEditor pair. IBM:
    // \"The field containing the ENTFLDATR keyword must be an
    // input-capable field\" - so it's gated the same way as the other
    // input-only categories (catVis.inputKeywords: usage I/B, blank usage
    // fails open) and never offered on constants. When defined at both
    // levels, the field-level spec wins (IBM), so no extra conflict rule.
    if (!isConstant && catVis.inputKeywords) {
      attrsHtml += accordionHtml('field-' + field.sourceLine + '::entry-field-attribute', 'Entry field attribute', WebviewClientHelpers.entFldAtrHtml(field.keywords, 'field-' + field.sourceLine + '-entfldatr', expandedKeywordConditioning, field.dataType), false);
    }
    if (catVis.generalKeywords) {
      attrsHtml += accordionHtml('field-' + field.sourceLine + '::general-keywords', 'General keywords', WebviewClientHelpers.generalFieldKeywordsHtml(field.keywords, 'field-' + field.sourceLine, expandedKeywordConditioning, field.dataType, field.usage, found.record.keywords, isConstant, field.decimalPositions), false);
    }
    if (!isConstant && catVis.databaseReference) {
      let dbRefBody = '';
      if (field.isReference) dbRefBody += '<div class="hint-small">Tip: the \u201cResolve Referenced Field\u201d button above loads length/type/decimals and the inherited keywords from a live IBM i connection once REFFLD/REF point somewhere real. They are held in the designer and shown in the preview - the DDS source is not changed.</div>';
      dbRefBody += WebviewClientHelpers.databaseReferenceHtml(field, 'field-' + field.sourceLine, expandedKeywordConditioning);
      attrsHtml += accordionHtml('field-' + field.sourceLine + '::database-reference', 'Database reference', dbRefBody, false);
    }
    // MSGID cannot be specified in a subfile (SFL) record format (DDS
    // Reference), so the Message ID panel is not offered for a field of an
    // SFL record - unless the field already carries MSGID (hand-edited), in
    // which case it is shown with a note so it can be removed.
    const msgidSflReason = DspfWriter.msgidSflRecordReason(found.record.keywords);
    const msgidOfferable = !msgidSflReason || DspfWriter.getMessageIdInstances(field.keywords).length > 0;
    if (!isConstant && catVis.messageId && msgidOfferable) {
      attrsHtml += accordionHtml('field-' + field.sourceLine + '::message-id', 'Message ID', WebviewClientHelpers.messageIdInstancesHtml(field.keywords, 'field-' + field.sourceLine, expandedKeywordConditioning, msgidSflReason), false);
    }
    // Task D3 - Subfile Keywords (SFLRCDNBR/SFLROLVAL/SFLSCROLL - I-26
    // added SFLSCROLL to this same screen), for a numeric field living
    // directly in an SFL or SFLCTL record - gated on the OWNING RECORD
    // (found.record, computed just below), same convention as D5's
    // MNUBARCHC/MNUBARSEP gate.
    const isSflOrSflCtlRecord = !isConstant && (WebviewClientHelpers.isSflRecord(found.record) || WebviewClientHelpers.isSflCtlRecord(found.record));
    if (isSflOrSflCtlRecord) {
      attrsHtml += accordionHtml('field-' + field.sourceLine + '::subfile-keywords', 'Subfile keywords (SFLRCDNBR/SFLROLVAL/SFLSCROLL)', WebviewClientHelpers.subfileFieldKeywordsHtml(field.keywords, 'field-' + field.sourceLine, found.record.keywords), false);
    }
    // D5 - Menu-bar choice fields (docs/sda-reference/ task D5). Two
    // distinct gates, since these serve two different field kinds:
    //   - MNUBARCHC/MNUBARSEP only make sense on a field OR CONSTANT that
    //     lives in a record carrying its own MNUBAR keyword (see the
    //     record-type wizard's MNUBAR/PULLDOWN/PDNSFL types) - gated on
    //     the OWNING RECORD, not the field itself, since a brand-new entry
    //     in that record hasn't been turned into the bar's own choice
    //     element yet. Constants ARE included here (task D4's own "Select
    //     Menu-Bar Keywords" screen shows the identical MNUBARCHC/
    //     MNUBARSEP/CHCAVAIL/CHCSLT set) - unlike Choice selection type
    //     below, MNUBARCHC/MNUBARSEP are valid DDS entries regardless of
    //     whether the entry has a name, so a constant serving as a
    //     menu-bar label/separator can carry them too.
    //   - Choice selection type is always offered for non-constant fields
    //     (it's the opt-in entry point, same spirit as D1's Keying options
    //     always being offered); the per-choice keyword list and the
    //     three color states only appear once a field IS already a
    //     SNGCHCFLD/MLTCHCFLD choice field, so a random unrelated field's
    //     Attributes tab doesn't get cluttered with an empty, confusing
    //     choice-list editor. These stay CONSTANT-EXCLUDED (unlike
    //     MNUBARCHC/MNUBARSEP above) because SNGCHCFLD/MLTCHCFLD are
    //     genuinely field semantics - a nameless constant structurally
    //     cannot be an interactive, indicator-controlled choice field.
    const ownerRecord = found.record;
    const isMenuBarRecord = ownerRecord.keywords.some((k) => k.name === 'MNUBAR');
    if (isMenuBarRecord) {
      attrsHtml += accordionHtml('field-' + field.sourceLine + '::menubar-choices', 'Menu-bar choices (MNUBARCHC)', WebviewClientHelpers.menuBarChoicesHtml(field.keywords, 'field-' + field.sourceLine, expandedKeywordConditioning), false);
      attrsHtml += accordionHtml('field-' + field.sourceLine + '::menubar-separator', 'Menu-bar separator (MNUBARSEP)', WebviewClientHelpers.menuBarSeparatorHtml(field.keywords, 'field-' + field.sourceLine, expandedKeywordConditioning), false);
    }
    if (!isConstant) {
      // Push-button field (PSHBTNFLD + PSHBTNCHC). Always offered for a
      // named field (same opt-in entry-point reasoning as Choice selection
      // type just below); the choices editor only appears once the field IS
      // a PSHBTNFLD (pshbtnfldPanelHtml decides).
      attrsHtml += accordionHtml('field-' + field.sourceLine + '::push-button-field', 'Push button field (PSHBTNFLD/PSHBTNCHC)', WebviewClientHelpers.pshbtnfldPanelHtml(field.keywords, 'field-' + field.sourceLine, expandedKeywordConditioning, field, { fileKeywords: model.fileKeywords, recordKeywords: ownerRecord.keywords }), false);
      // CHCCTL and CHCAVAIL/CHCUNAVAIL are allowed on a PSHBTNFLD field,
      // but the SNGCHCFLD/MLTCHCFLD choice editors below also edit
      // CHOICE/CHCACCEL/CHCSLT (forbidden there), so a push-button field
      // gets its own CHCCTL-only and avail/unavail-only editors, under a
      // distinct '-pbx' owner key so element ids can never collide with
      // the choice-field editors' own.
      if (DspfWriter.getPshbtnfld(field.keywords).present) {
        attrsHtml += accordionHtml('field-' + field.sourceLine + '::pshbtn-choice-control', 'Push-button choice control (CHCCTL)', WebviewClientHelpers.pshbtnChoiceControlHtml(field.keywords, 'field-' + field.sourceLine + '-pbx', ownerRecord ? ownerRecord.fields : undefined), false);
        attrsHtml += previewStateAccordion(field, 'field-' + field.sourceLine + '-pbx', ownerRecord ? ownerRecord.name : '');
        attrsHtml += accordionHtml('field-' + field.sourceLine + '::pshbtn-choice-colors', 'Push-button colors & attributes (CHCAVAIL/CHCUNAVAIL)', WebviewClientHelpers.choiceColorStatesHtml(field.keywords, 'field-' + field.sourceLine + '-pbx', expandedKeywordConditioning, WebviewClientHelpers.pshbtnChoiceColorStateKeys(), ownerRecord.keywords), false);
      }
      attrsHtml += accordionHtml('field-' + field.sourceLine + '::choice-selection-type', 'Choice selection type', WebviewClientHelpers.choiceSelectionTypeHtml(field.keywords, 'field-' + field.sourceLine), false);
      const isChoiceField = DspfWriter.getChoiceSelectionType(field.keywords).kind !== '';
      if (isChoiceField) {
        attrsHtml += accordionHtml('field-' + field.sourceLine + '::choice-keywords', 'Choice keywords (CHOICE/CHCCTL/CHCACCEL)', WebviewClientHelpers.choiceKeywordsListHtml(field.keywords, 'field-' + field.sourceLine, expandedKeywordConditioning, ownerRecord.keywords, ownerRecord.fields), false);
        attrsHtml += previewStateAccordion(field, 'field-' + field.sourceLine, ownerRecord ? ownerRecord.name : '');
        attrsHtml += accordionHtml('field-' + field.sourceLine + '::choice-colors-attrs', 'Choice colors & attributes', WebviewClientHelpers.choiceColorStatesHtml(field.keywords, 'field-' + field.sourceLine, expandedKeywordConditioning, undefined, ownerRecord.keywords), false);
      }
    }

    // --- Keywords tab: the dense raw-keyword chip editor + conditioning, each collapsed by default ---
    let keywordsHtml = accordionHtml('field-' + field.sourceLine + '::keywords', 'Keywords', WebviewClientHelpers.keywordEditorHtml(field.keywords, 'field-' + field.sourceLine, expandedKeywordConditioning), true);
    keywordsHtml += accordionHtml('field-' + field.sourceLine + '::conditioning', 'Conditioning', WebviewClientHelpers.conditionsEditorHtml(field.conditions, 'field', expandedKeywordConditioning), false);
    // Task E3e - which of this field's keyword lines are in effect under the indicators being previewed, and why.
    keywordsHtml += accordionHtml('field-' + field.sourceLine + '::explain', 'Explain (indicators)', WebviewClientHelpers.explainPanelHtml(DspfEngine.explainKeywords(field, {
      activeIndicators: active,
      activeSizeName: lastScreen ? lastScreen.sizeName : null,
      ownerLabel: 'field',
      notDrawnReason: (field.usage === 'H' || field.usage === 'P') ? 'Not drawn: ' + (field.usage === 'H' ? 'hidden' : 'program-to-system') + ' fields are never drawn' : null
    })), false);

    html += tabsHtml([
      { id: 'basic', label: isConstant ? 'Text' : 'Basic', content: basicHtml },
      { id: 'position', label: 'Position', content: positionHtml },
      { id: 'attrs', label: 'Attributes', content: attrsHtml },
      { id: 'keywords', label: 'Keywords', content: keywordsHtml },
    ], activeFieldTab);

    html += '<button id="p-apply" style="width:100%;margin-top:16px;" ' + (editable ? '' : 'disabled') + '>Apply changes</button>';
    html += '<button id="p-copy" class="secondary" style="width:100%;margin-top:8px;">Copy ' + (isConstant ? 'constant' : 'field') + '</button>';
    html += '<div class="delete-hint">Press Delete or Backspace to remove this field. Ctrl+D duplicates it in place; Ctrl+X/C/V cut/copy/paste it (Ctrl+V pastes into whichever record is currently shown, even a different one). Arrow keys nudge its position (Shift = 5 cells).</div>';
    propsBody.innerHTML = html;
    wireTabs(propsBody, (id) => { activeFieldTab = id; });
    if (!editable) return;

    document.getElementById('p-apply').addEventListener('click', () => {
      const updates = {
        line: document.getElementById('p-line').value === '' ? null : parseInt(document.getElementById('p-line').value, 10),
        column: document.getElementById('p-col').value === '' ? null : parseInt(document.getElementById('p-col').value, 10),
      };
      if (isSystemValueConstant) {
        // Switching the dropdown replaces whichever system-value keyword
        // was there with the newly chosen one - constantValue is
        // deliberately left untouched (stays null/absent) so
        // buildFunctionAreaText never writes a literal alongside it. This
        // is the actual fix for the corruption bug described above: no
        // path here ever sets updates.constantValue for one of these.
        const chosen = document.getElementById('p-const-sysval').value;
        updates.keywords = field.keywords.filter((k) => SYSTEM_VALUE_KEYWORD_NAMES.indexOf(k.name) === -1).concat([{ name: chosen, parameters: '', conditions: [], sourceLines: [] }]);
      } else if (isMsgConConstant) {
        // Same non-destructive posture as the system-value branch above -
        // constantValue is left untouched (stays null) and only MSGCON's
        // own parameters are rewritten, preserving MSGCON's existing
        // conditioning (setFileFlagKeyword's own conditions-omitted
        // convention).
        const msgConParams = DspfWriter.formatMsgConParams({
          length: document.getElementById('p-const-msgcon-length').value,
          msgId: document.getElementById('p-const-msgcon-msgid').value,
          msgFile: document.getElementById('p-const-msgcon-msgfile').value,
          library: document.getElementById('p-const-msgcon-library').value,
        });
        updates.keywords = DspfWriter.setFileFlagKeyword(field.keywords, 'MSGCON', !!msgConParams, msgConParams);
      } else if (isHtmlConstant) {
        // setFileQuotedText already quotes+escapes and drops the keyword
        // entirely when the text is blank (same convention MSGCON's own
        // !!msgConParams branch above follows manually) - conditions are
        // omitted here so any existing option-indicator conditioning on
        // the HTML keyword is preserved untouched, same as HLPTITLE's
        // own text-edit path.
        updates.keywords = DspfWriter.setFileQuotedText(field.keywords, 'HTML', document.getElementById('p-const-html-text').value);
      } else if (isConstant) {
        updates.constantValue = document.getElementById('p-const-text').value;
      } else {
        updates.name = document.getElementById('p-name').value.trim().toUpperCase();
        const lengthText = document.getElementById('p-length').value.trim();
        if (field.isReference && /^[+-]\\d+$/.test(lengthText)) {
          updates.lengthAdjust = parseInt(lengthText, 10); // Task I-74: +n / -n against the referenced field
        } else {
          updates.length = lengthText === '' ? null : parseInt(lengthText, 10);
        }
        updates.decimalPositions = document.getElementById('p-dec').value === '' ? null : parseInt(document.getElementById('p-dec').value, 10);
        updates.dataType = document.getElementById('p-type').value || null;
        updates.usage = document.getElementById('p-usage').value || null;
        // L/T/Z (Date/Time/Timestamp) fields have their own narrower Usage
        // restriction (O, B, or I only - no H/M/P) than every other data
        // type; see DspfWriter.dateTimeUsageConflictReason's own doc comment
        // for the DDS Reference citation. Blocked here, before commitEdit,
        // rather than reverting the selects - the Apply button's own "click
        // again after fixing" flow already lets the user adjust and retry,
        // same posture as the other early-return guards on this panel (e.g.
        // the incomplete-SFLMSGID case never gets applied either).
        const dateTimeUsageReason = DspfWriter.dateTimeUsageConflictReason(updates.dataType, updates.usage);
        if (dateTimeUsageReason) {
          window.alert(dateTimeUsageReason);
          return;
        }
        // WRDWRAP is valid only on input-only (I) or input/output (B)
        // fields and not on data types S, Y, D, M, F, J, O, E or G. I-58
        // blocked adding WRDWRAP's conflicting KEYWORDS to a WRDWRAP
        // field; this blocks a data type or usage CHANGE on one.
        // Diff-based (see wrdwrapBasicEditConflictReason), so an unrelated
        // Apply on an already-invalid hand-written field still goes
        // through. Early return, same as the date/time check above: the
        // panel keeps the user's other pending edits and they can fix the
        // select and click Apply again.
        const wrdwrapEditReason = DspfWriter.wrdwrapBasicEditConflictReason(field.keywords, field.dataType, field.usage, updates.dataType, updates.usage);
        if (wrdwrapEditReason) {
          window.alert(wrdwrapEditReason);
          return;
        }
        // A PSHBTNFLD field must stay an input-capable field with data
        // type Y, length 2 and decimal positions 0 (DDS Reference). I-57
        // enforces that when the toggle is turned on; this blocks a data
        // type, length, decimals or usage CHANGE that would break it
        // afterwards. Same posture as the check above: diff-based (an
        // unrelated Apply on an already-invalid hand-written field still
        // goes through) and an early return, so the panel keeps the user's
        // other pending edits.
        const pshbtnfldEditReason = DspfWriter.pshbtnfldBasicEditConflictReason(field.keywords, field, updates);
        if (pshbtnfldEditReason) {
          window.alert(pshbtnfldEditReason);
          return;
        }
        // DUP cannot be specified on a floating-point field. The commitEdit
        // backstop covers this too; it is repeated here as an early return,
        // like the I-61 / I-62 checks above, so a blocked data type change
        // does not re-render the panel and wipe the user's other pending
        // edits.
        const dupFloatEditReason = DspfWriter.dupFloatNewConflictReason(field, updates);
        if (dupFloatEditReason) {
          window.alert(dupFloatEditReason);
          return;
        }
        // BLKFOLD cannot be specified on a floating-point field. The
        // commitEdit backstop covers this too; repeated here as an early
        // return, same reasoning as the I-72 DUP check above.
        const blkfoldFloatEditReason = DspfWriter.blkfoldFloatNewConflictReason(field, updates);
        if (blkfoldFloatEditReason) {
          window.alert(blkfoldFloatEditReason);
          return;
        }
        // RANGE/COMP/VALUES cannot be specified on a floating-point
        // field, same restriction and same shape as the DUP/BLKFOLD
        // checks just above. The commitEdit backstop covers this too;
        // repeated here as an early return, same reasoning.
        const rangeFloatEditReason = DspfWriter.rangeFloatNewConflictReason(field, updates);
        if (rangeFloatEditReason) {
          window.alert(rangeFloatEditReason);
          return;
        }
        const compFloatEditReason = DspfWriter.compFloatNewConflictReason(field, updates);
        if (compFloatEditReason) {
          window.alert(compFloatEditReason);
          return;
        }
        const valuesFloatEditReason = DspfWriter.valuesFloatNewConflictReason(field, updates);
        if (valuesFloatEditReason) {
          window.alert(valuesFloatEditReason);
          return;
        }
        // CHECK(AB) specifically (not CHECK's other codes) cannot be
        // specified on a floating-point field. The commitEdit backstop
        // covers this too; repeated here as an early return, same
        // reasoning as the RANGE/COMP/VALUES checks above.
        const checkAbFloatEditReason = DspfWriter.checkAbFloatIncompatibleNewConflictReason(field, updates);
        if (checkAbFloatEditReason) {
          window.alert(checkAbFloatEditReason);
          return;
        }
        // DFT/DFTVAL/EDTCDE/EDTWRD cannot be specified on a floating-point
        // field either; same shape, same reasoning as above.
        const dftFloatEditReason = DspfWriter.dftGroupFloatNewConflictReason(field, updates);
        if (dftFloatEditReason) {
          window.alert(dftFloatEditReason);
          return;
        }
        // CHKMSGID also requires an input-capable field (usage B or I) -
        // blocks a usage CHANGE to O/H/M/P on a field that already carries
        // it. Same diff-based idiom as the WRDWRAP check above.
        const chkmsgidEditReason = DspfWriter.chkmsgidBasicEditConflictReason(field.keywords, field.usage, updates.usage);
        if (chkmsgidEditReason) {
          window.alert(chkmsgidEditReason);
          return;
        }
        // CHRID is not valid on hidden (H), message (M) or
        // program-to-system (P) fields, nor on numeric fields (decimal
        // positions specified) - blocks a usage or decimals CHANGE on a
        // field that already carries it. Same diff-based, early-return
        // idiom as the checks just above.
        const chridEditReason = DspfWriter.chridBasicEditConflictReason(field.keywords, field, updates);
        if (chridEditReason) {
          window.alert(chridEditReason);
          return;
        }
        // IGCALTTYP needs an input- and output-capable (B) field with
        // keyboard shift A/N/X/W/I - blocks a usage or data type CHANGE that
        // would leave a field carrying it ineligible. Same diff-based,
        // early-return idiom as the checks just above.
        const igcalttypEditReason = DspfWriter.igcalttypBasicEditConflictReason(field.keywords, field, updates);
        if (igcalttypEditReason) {
          window.alert(igcalttypEditReason);
          return;
        }
        // VALNUM needs an input-capable (I/B) field with data type Y -
        // blocks a usage or data type CHANGE that would leave a field
        // carrying it ineligible. Same diff-based idiom as above.
        const valnumEditReason = DspfWriter.valnumBasicEditConflictReason(field.keywords, field, updates);
        if (valnumEditReason) {
          window.alert(valnumEditReason);
          return;
        }
        // DATFMT / DATSEP need data type L and TIMFMT / TIMSEP data type T
        // - blocks a data type CHANGE that would strand them.
        const dateTimeFmtEditReason = DspfWriter.dateTimeFormatBasicEditConflictReason(field.keywords, field, updates);
        if (dateTimeFmtEditReason) {
          window.alert(dateTimeFmtEditReason);
          return;
        }
        // EDTCDE (Y or blank) / EDTWRD (Y) - blocks a data type CHANGE that
        // would leave a field carrying one on any other type.
        const edtTypeEditReason = DspfWriter.editKeywordDataTypeBasicEditConflictReason(field.keywords, field, updates);
        if (edtTypeEditReason) {
          window.alert(edtTypeEditReason);
          return;
        }
        // SFLCHCCTL requires the field to stay length 1, data type Y, 0
        // decimals, usage H. The checkbox handler brings a field into
        // that shape when the keyword is turned ON; this blocks a later
        // Apply that would break it. Same diff-based, early-return
        // posture as the checks just above.
        const sflchcctlEditReason = DspfWriter.sflchcctlBasicEditConflictReason(field.keywords, field, updates);
        if (sflchcctlEditReason) {
          window.alert(sflchcctlEditReason);
          return;
        }
        // SFLSCROLL requires a 5-digit signed numeric, 0-decimal, hidden
        // field - blocks an Apply that would change it away from that.
        const sflscrollEditReason = DspfWriter.sflscrollBasicEditConflictReason(field.keywords, field, updates);
        if (sflscrollEditReason) {
          window.alert(sflscrollEditReason);
          return;
        }
        // SFLRCDNBR requires a signed numeric, 0-decimal field of at most 4
        // digits, usage O, B or H - same blocking Apply check.
        const sflrcdnbrEditReason = DspfWriter.sflrcdnbrBasicEditConflictReason(field.keywords, field, updates);
        if (sflrcdnbrEditReason) {
          window.alert(sflrcdnbrEditReason);
          return;
        }
      }
      commitEdit(ownerRecordName, field, updates);
    });
    document.getElementById('p-copy').addEventListener('click', () => beginCopyPlacement(ownerRecordName, field));
    const resolveRefBtn = document.getElementById('p-resolve-ref');
    if (resolveRefBtn) {
      resolveRefBtn.addEventListener('click', () => {
        vscode.postMessage({ type: 'resolveReferencedField', recordName: ownerRecordName, fieldSourceLine: field.sourceLine });
      });
    }
    WebviewClientHelpers.wireKeywordEditor(field.keywords, (newKeywords) => commitEdit(ownerRecordName, field, { keywords: newKeywords }), 'field-' + field.sourceLine, expandedKeywordConditioning, () => renderFieldProps(recordName), (name, params) => DspfWriter.htmlConflictReason(name, field.keywords, (model.records.find((r) => r.name === ownerRecordName) || {}).keywords) || DspfWriter.wrdwrapReverseConflictReason(name, params, field.keywords) || DspfWriter.igcalttypConflictReason(name, params, field.keywords, { usage: field.usage, dataType: field.dataType, isConstant: isConstant }) || DspfWriter.edtmskConflictReason(name, params, field.keywords) || DspfWriter.msgidExclusionConflictReason(name, field.keywords, found.record.keywords) || DspfWriter.msgconConflictReason(name, params, field.keywords, { nameType: field.nameType }) || DspfWriter.pshbtnfldConflictReason(name, params, field.keywords) || DspfWriter.pshbtnchcParamsProblem(name, params) || DspfWriter.chkmsgidFieldAddReason(name, field.keywords, field.usage) || DspfWriter.chkmsgidMsgDataAddReason(name, params, found.record.fields) || DspfWriter.messageIdMsgDataAddReason(name, params, found.record.fields) || DspfWriter.chridFieldAddReason(name, field.keywords, field.usage, field.decimalPositions, isConstant));
    WebviewClientHelpers.wireConditionsEditor('field', field.conditions, (newConditions) => commitEdit(ownerRecordName, field, { conditions: newConditions }), expandedKeywordConditioning, () => renderFieldProps(recordName));
    // COLOR/DSPATR are on HTML's own exclusion list - blocked on the on-transition for an HTML
    // constant.
    WebviewClientHelpers.wireColorAttrStatesEditor(field.keywords, (newKeywords) => commitEdit(ownerRecordName, field, { keywords: newKeywords }), 'field-' + field.sourceLine, expandedKeywordConditioning, () => renderFieldProps(recordName), (name) => DspfWriter.htmlConflictReason(name, field.keywords, found.record.keywords));
    if (!isConstant) {
      WebviewClientHelpers.wireValidityAndEdit(field.keywords, (newKeywords) => commitEdit(ownerRecordName, field, { keywords: newKeywords }), 'field-' + field.sourceLine, { includeValidity: catVis.validityAndErrorMessage, includeEditKeyword: catVis.editingKeywords }, expandedKeywordConditioning, () => renderFieldProps(recordName), field.dataType, field.usage, found.record.fields);
      WebviewClientHelpers.wireDateTimeFormat(field.keywords, (newKeywords) => commitEdit(ownerRecordName, field, { keywords: newKeywords }), 'field-' + field.sourceLine, field.dataType);
    } else if (isSystemValueConstant) {
      // Constants have no Usage of their own (I-31: DspfWriter.
      // editMaskConflictReason correctly treats the resulting
      // undefined/blank usage as neither I nor B, so EDTMSK stays
      // blocked here - matching real DDS, which has no usage position
      // for a constant field at all).
      WebviewClientHelpers.wireValidityAndEdit(field.keywords, (newKeywords) => commitEdit(ownerRecordName, field, { keywords: newKeywords }), 'field-' + field.sourceLine, { includeValidity: false }, expandedKeywordConditioning, () => renderFieldProps(recordName), field.dataType, field.usage, found.record.fields);
    }
    if (!isConstant && catVis.errorMessages) {
      WebviewClientHelpers.wireErrorMessageInstances(field.keywords, (newKeywords) => commitEdit(ownerRecordName, field, { keywords: newKeywords }), 'field-' + field.sourceLine, expandedKeywordConditioning, () => renderFieldProps(recordName), found.record.fields);
    }
    if (!isConstant) {
      WebviewClientHelpers.wireKeyingOptionsEditor(field.keywords, (newKeywords) => commitEdit(ownerRecordName, field, { keywords: newKeywords }), 'field-' + field.sourceLine, expandedKeywordConditioning, () => renderFieldProps(recordName), (newDataType) => commitEdit(ownerRecordName, field, { dataType: newDataType }));
      WebviewClientHelpers.wireInputKeywordsEditor(field.keywords, (newKeywords) => commitEdit(ownerRecordName, field, { keywords: newKeywords }), 'field-' + field.sourceLine, expandedKeywordConditioning, () => renderFieldProps(recordName), field.dataType);
    }
    // HTML's own exclusion list (COLOR/DFT/DSPATR/HLPID/NOCCSID/OVRATR/PUTRETAIN/...) applies to
    // these rows too.
    WebviewClientHelpers.wireGeneralFieldKeywordsEditor(field.keywords, (newKeywords) => commitEdit(ownerRecordName, field, { keywords: newKeywords }), 'field-' + field.sourceLine, expandedKeywordConditioning, () => renderFieldProps(recordName), field.dataType, isConstant, field.usage, found.record.keywords, (name) => DspfWriter.htmlConflictReason(name, field.keywords, found.record.keywords) || DspfWriter.igcalttypConflictReason(name, '', field.keywords, { usage: field.usage, dataType: field.dataType, isConstant: isConstant }) || DspfWriter.msgidExclusionConflictReason(name, field.keywords, found.record.keywords) || DspfWriter.msgconConflictReason(name, '', field.keywords, { nameType: field.nameType }), field.decimalPositions);
    if (!isConstant && catVis.inputKeywords) {
      WebviewClientHelpers.wireEntFldAtrEditor(() => field.keywords, (newKeywords) => commitEdit(ownerRecordName, field, { keywords: newKeywords }), 'field-' + field.sourceLine + '-entfldatr', expandedKeywordConditioning, () => renderFieldProps(recordName));
    }
    if (!isConstant) {
      WebviewClientHelpers.wireDatabaseReferenceEditor(field, (updates) => commitEdit(ownerRecordName, field, updates), 'field-' + field.sourceLine, expandedKeywordConditioning, () => renderFieldProps(recordName));
      WebviewClientHelpers.wireMessageIdInstancesEditor(field.keywords, (newKeywords) => commitEdit(ownerRecordName, field, { keywords: newKeywords }), 'field-' + field.sourceLine, expandedKeywordConditioning, () => renderFieldProps(recordName));
    }
    if (isSflOrSflCtlRecord) {
      const siblingFieldsKeywords = (found.record.fields || []).filter((f) => f.sourceLine !== field.sourceLine).map((f) => f.keywords);
      // "first field" is the first NAMED field in the owning record
      // (constants don't count as fields per the DDS Reference's own
      // terminology - see DspfWriter.sflchcctlFieldConflictReason's own
      // doc comment).
      const firstNamedField = (found.record.fields || []).find((f) => f.nameType !== 'CONSTANT');
      const isFirstField = !!firstNamedField && firstNamedField.sourceLine === field.sourceLine;
      WebviewClientHelpers.wireSubfileFieldKeywords(field.keywords, (newKeywords, fieldUpdates) => commitEdit(ownerRecordName, field, Object.assign({ keywords: newKeywords }, fieldUpdates || {})), 'field-' + field.sourceLine, siblingFieldsKeywords, isFirstField, () => field, found.record.keywords);
    }
    if (isMenuBarRecord) {
      WebviewClientHelpers.wireMenuBarChoicesEditor(field.keywords, (newKeywords) => commitEdit(ownerRecordName, field, { keywords: newKeywords }), 'field-' + field.sourceLine, expandedKeywordConditioning, () => renderFieldProps(recordName));
      WebviewClientHelpers.wireMenuBarSeparatorEditor(field.keywords, (newKeywords) => commitEdit(ownerRecordName, field, { keywords: newKeywords }), 'field-' + field.sourceLine, expandedKeywordConditioning, () => renderFieldProps(recordName));
    }
    if (!isConstant) {
      // One edit carries both the keywords and, when turning PSHBTNFLD
      // on requires it, the field's own Y/2/0/input-capable definition
      // (see DspfWriter.pshbtnfldDefinitionUpdates).
      WebviewClientHelpers.wirePshbtnfldPanel(
        () => field.keywords,
        (newKeywords, fieldUpdates) => commitEdit(ownerRecordName, field, Object.assign({ keywords: newKeywords }, fieldUpdates || {})),
        'field-' + field.sourceLine,
        expandedKeywordConditioning,
        () => renderFieldProps(recordName),
        () => field
      );
      if (DspfWriter.getPshbtnfld(field.keywords).present) {
        WebviewClientHelpers.wirePshbtnChoiceControl(field.keywords, (newKeywords) => commitEdit(ownerRecordName, field, { keywords: newKeywords }), 'field-' + field.sourceLine + '-pbx');
        wirePreviewState(field, ownerRecordName, 'field-' + field.sourceLine + '-pbx');
        WebviewClientHelpers.wireChoiceColorStatesEditor(field.keywords, (newKeywords) => commitEdit(ownerRecordName, field, { keywords: newKeywords }), 'field-' + field.sourceLine + '-pbx', expandedKeywordConditioning, () => renderFieldProps(recordName), WebviewClientHelpers.pshbtnChoiceColorStateKeys(), ownerRecord.keywords);
      }
      WebviewClientHelpers.wireChoiceSelectionTypeEditor(field.keywords, (newKeywords) => commitEdit(ownerRecordName, field, { keywords: newKeywords }), 'field-' + field.sourceLine, (kind) => DspfWriter.pshbtnfldConflictReason(kind, '', field.keywords));
      if (DspfWriter.getChoiceSelectionType(field.keywords).kind !== '') {
        wirePreviewState(field, ownerRecordName, 'field-' + field.sourceLine);
        WebviewClientHelpers.wireChoiceKeywordsListEditor(field.keywords, (newKeywords) => commitEdit(ownerRecordName, field, { keywords: newKeywords }), 'field-' + field.sourceLine, expandedKeywordConditioning, () => renderFieldProps(recordName), ownerRecord.keywords);
        WebviewClientHelpers.wireChoiceColorStatesEditor(field.keywords, (newKeywords) => commitEdit(ownerRecordName, field, { keywords: newKeywords }), 'field-' + field.sourceLine, expandedKeywordConditioning, () => renderFieldProps(recordName), undefined, ownerRecord.keywords);
      }
    }

    if (isConstant && !isSystemValueConstant && !isMsgConConstant && !isHtmlConstant) {
      document.getElementById('p-fill').addEventListener('click', () => {
        const ch = (document.getElementById('p-fill-char').value || '.').slice(0, 1) || '.';
        const len = Math.max(1, parseInt(document.getElementById('p-fill-len').value, 10) || 1);
        document.getElementById('p-const-text').value = ch.repeat(len);
      });
    }

    document.getElementById('p-center').addEventListener('click', () => {
      const columns = (lastScreen && lastScreen.columns) || 80;
      // A system-value, MSGCON, or HTML constant has no Text input to
      // measure. System values reuse DspfEngine.displayLength itself
      // (DATE honors DATFMT via dateFieldLength, TIME is always 8, etc. -
      // see displayLength's own doc comment) rather than guessing a width
      // here; MSGCON's own length parameter IS its documented display
      // width (the constant is padded/truncated to it at run time), so
      // that input is the width directly, not a proxy for one. HTML has
      // no length parameter of its own at all - its own tag text length
      // is used directly, same as a plain literal constant's own Text
      // input would be.
      const width = isSystemValueConstant
        ? DspfEngine.displayLength(field, found.record, model)
        : isMsgConConstant
          ? Math.max(1, parseInt(document.getElementById('p-const-msgcon-length').value, 10) || 1)
          : isHtmlConstant
            ? Math.max(1, (document.getElementById('p-const-html-text').value || '').length)
            : isConstant
              ? (document.getElementById('p-const-text').value || '').length
              : Math.max(1, parseInt(document.getElementById('p-length').value, 10) || 1);
      const col = Math.max(1, Math.floor((columns - width) / 2) + 1);
      document.getElementById('p-col').value = String(col);
    });
  }

  function helpEntriesListHtml(rec) {
    if (!rec.helpEntries || rec.helpEntries.length === 0) return '';
    let html = '<div class="section-label">Help entries</div>';
    rec.helpEntries.forEach((h, idx) => {
      const summary = (h.keywords || []).map((k) => k.name).join(', ') || '(no keywords)';
      html += '<div class="help-entry-row" data-source-line="' + h.sourceLine + '">' + (idx + 1) + '. ' + summary + '</div>';
    });
    return html;
  }

  /**
   * Task L13 - lists a scope's own comment lines (already scoped by the
   * caller via DspfWriter.getFileComments/getRecordComments - this
   * function itself is scope-agnostic, just rendering whatever "comments"
   * array it's handed) as editable text rows, same visual shape as
   * fieldOrderListHtml's rows below it. Each row's own "data-source-line"
   * is the comment's actual physical line number - stable across
   * re-renders of THIS panel, but like every other source-line-keyed id
   * in this file, it shifts on any edit that adds/removes lines above it,
   * so it's only ever read at click/blur time, never cached.
   *
   * Task L42 - each row also shows its own source line number (a plain
   * "L{n}" badge, not editable - a comment's line is a consequence of
   * where it sits in the file, not a property you'd set on the row
   * itself) so the person has line numbers to reference when placing a
   * NEW comment. 'allowCustomLine' (true for both the file-level and
   * record-level tabs as of Task L45 - see the two call sites)
   * additionally renders a line-number input next to the "+ Add comment"
   * button, read by wireCommentsSection at add-click time; left blank,
   * adding still behaves exactly as before (append after the last
   * existing comment).
   *
   * Task L46 - the add-row also gets its own text input now ("comment-
   * add-text-input" - a separate class from each existing row's own
   * "comment-text-input" so a generic ".comment-text-input" query for
   * EXISTING comments, as several call sites already do, doesn't also
   * pick up this one; visually identical via the shared CSS rule), so the new comment's wording can be typed in the SAME action
   * that places it, instead of always landing blank and needing a second,
   * separate edit right after (asked for directly once L45 made "choose
   * the line" possible: "Do I have option to enter the comment line text
   * option in this build?"). Read by wireCommentsSection alongside the
   * line-number input; left blank, adding still inserts an empty comment
   * line exactly like before this task.
   *
   * Task L47 - the add-row now reuses the SAME "field-order-row" class
   * every existing comment row already has (line-number input in the
   * badge's own slot, text input taking the rest, a 22x22 square button
   * at the end) instead of its own bespoke layout, which had gotten
   * cramped enough at the panel's actual width to force a horizontal
   * scrollbar (reported directly, with a screenshot) - the previous
   * "+ Add comment" TEXT button was the main culprit, competing with the
   * line-number input and text input for the same narrow row's width; a
   * plain "+" square, matching every "x" delete button's own size
   * exactly, fixes that AND reads as "the next row in this same list",
   * which is what was actually asked for over the alternative of just
   * shrinking the same layout further.
   */
  // The maxlength attribute for a comment input: the source file's line length minus the seven
  // prefix columns, or none for a local file. An existing comment that is already longer than that
  // keeps its own length as the limit, so opening it never makes the input refuse what the file
  // already holds.
  function commentMaxLengthAttr(existingText) {
    const hard = commentHardMax();
    if (hard === null) return '';
    const limit = Math.max(hard - 7, existingText ? existingText.length : 0);
    return ' maxlength="' + limit + '"';
  }
  // The small width note beside a comment input (empty while the line is within 80 columns).
  function commentWidthNoteHtml(attr, text) {
    const info = WebviewClientHelpers.commentWidthInfo(text, commentHardMax());
    return '<span class="comment-width-note comment-width-' + info.level + '" ' + attr + ' title="' + DspfEngine.escapeHtml(info.message) + '">' + DspfEngine.escapeHtml(info.short) + '</span>';
  }
  function updateCommentWidthNote(noteEl, text) {
    if (!noteEl) return;
    const info = WebviewClientHelpers.commentWidthInfo(text, commentHardMax());
    noteEl.className = 'comment-width-note comment-width-' + info.level;
    noteEl.textContent = info.short;
    noteEl.title = info.message;
  }

  function commentsListHtml(comments, idPrefix, allowCustomLine) {
    let html = '<div class="section-label">Comments</div>';
    if (comments.length === 0) {
      html += '<div class="empty-state">No comment lines yet.</div>';
    } else {
      comments.slice().sort((a, b) => a.line - b.line).forEach((c) => {
        html += '<div class="field-order-row" data-source-line="' + c.line + '">' +
          '<span class="comment-line-badge" title="Source line ' + c.line + '">L' + c.line + '</span>' +
          '<input type="text" class="comment-text-input" data-source-line="' + c.line + '" value="' + DspfEngine.escapeHtml(c.text) + '" placeholder="(blank comment line)"' + commentMaxLengthAttr(c.text) + ' />' +
          commentWidthNoteHtml('data-note-line="' + c.line + '"', c.text) +
          '<button class="comment-delete-btn" data-source-line="' + c.line + '" title="Delete this comment line">&times;</button>' +
          '</div>';
      });
    }
    html += '<div class="field-order-row">';
    if (allowCustomLine) {
      html += '<input type="number" id="' + idPrefix + '-add-comment-line" class="comment-add-line-input" min="1" placeholder="Line #" title="Line number the new comment should land at - leave blank to add after the last comment" />';
    }
    html += '<input type="text" id="' + idPrefix + '-add-comment-text" class="comment-add-text-input" placeholder="Comment text (optional)"' + commentMaxLengthAttr('') + ' title="Text for the new comment line - leave blank to add an empty one" />' +
      commentWidthNoteHtml('id="' + idPrefix + '-add-comment-note"', '') +
      '<button id="' + idPrefix + '-add-comment" title="Add this comment">+</button>' +
      '</div>';
    return html;
  }

  /**
   * Wires commentsListHtml's rows/add-button. "getComments()" re-reads the
   * CURRENT comments array fresh each call (mirroring getKeywords()-style
   * getters used throughout this file) rather than closing over a
   * snapshot, since a text edit reparses the whole model and every
   * comment's own "line" can shift as a result. "fallbackAfterLine" is
   * only consulted when the scope has NO existing comments yet - see
   * DspfWriter.addComment's own doc comment for the placement rule.
   */
  function wireCommentsSection(idPrefix, getComments, fallbackAfterLine, commitInsert, commitUpdate, commitDeleteLine) {
    propsBody.querySelectorAll('.comment-text-input[data-source-line]').forEach((el) => {
      el.addEventListener('input', () => {
        updateCommentWidthNote(propsBody.querySelector('.comment-width-note[data-note-line="' + el.getAttribute('data-source-line') + '"]'), el.value);
      });
      el.addEventListener('change', () => {
        const line = parseInt(el.getAttribute('data-source-line'), 10);
        commitUpdate(line, el.value);
      });
    });
    propsBody.querySelectorAll('.comment-delete-btn[data-source-line]').forEach((el) => {
      el.addEventListener('click', () => {
        const line = parseInt(el.getAttribute('data-source-line'), 10);
        commitDeleteLine(line);
      });
    });
    const addTextInput = document.getElementById(idPrefix + '-add-comment-text');
    if (addTextInput) {
      addTextInput.addEventListener('input', () => updateCommentWidthNote(document.getElementById(idPrefix + '-add-comment-note'), addTextInput.value));
    }
    const addBtn = document.getElementById(idPrefix + '-add-comment');
    if (addBtn) {
      addBtn.addEventListener('click', () => {
        const lineInput = document.getElementById(idPrefix + '-add-comment-line');
        const desiredLine = lineInput && lineInput.value !== '' ? parseInt(lineInput.value, 10) : null;
        // Task L46: the add-row's own text input - id has no "[data-source-line]"
        // (it isn't an existing comment's own row), so it's read separately here
        // rather than picked up by the generic ".comment-text-input[data-source-line]"
        // wiring above, same reasoning the line-number input already needed its
        // own lookup for.
        const textInput = document.getElementById(idPrefix + '-add-comment-text');
        const text = textInput ? textInput.value : '';
        commitInsert(getComments(), fallbackAfterLine, desiredLine, text);
      });
    }
  }

  /**
   * "Hidden fields" tab: usage=H fields (SFLMSGKEY/SFLPGMQ synthesized by
   * the SFLMSG record type, or any other hidden work field) never render
   * anything on the screen canvas, so there's nothing there to click to
   * select, delete, or even discover them - the canvas-click flow every
   * other field/constant uses simply doesn't apply. This is their own
   * add/select/delete surface: a list (name, length/type, its own
   * keywords) with each row clickable to select it into the SAME field
   * props panel every other field uses (selectedKey - Basic/Attributes/
   * Keywords tabs all still apply; only Position is irrelevant, and that's
   * already handled generically since a hidden field's line/col are simply
   * null - see insertField's own 'location' handling), a Delete button per
   * row, and its own inline "+ Add hidden field" form that skips the
   * canvas-click placement step entirely (a hidden field has no meaningful
   * position to click).
   */
  function hiddenFieldsSectionHtml(rec) {
    return noOnScreenFieldsSectionHtml(rec, {
      usage: 'H',
      idPrefix: 'p-add-hidden',
      deleteClass: 'hidden-field-delete',
      addButtonLabel: '+ Add hidden field',
      banner: 'Hidden (usage H) fields have no on-screen position, so they are managed here instead of by clicking the canvas.',
      emptyState: 'No hidden fields in this record yet.',
      nameNoun: 'hidden field',
    });
  }

  function wireHiddenFieldsSection(recordName, rec) {
    wireNoOnScreenFieldsSection(recordName, rec, {
      usage: 'H',
      idPrefix: 'p-add-hidden',
      deleteClass: 'hidden-field-delete',
      panelId: 'hidden',
    });
  }

  /**
   * Usage P (program-to-system) fields, like Hidden (usage H) ones above,
   * are excluded from canvas drawing (dspfEngine.js), so they need the exact
   * same kind of list/select/add/delete surface - I-35 found this gap (a
   * P-usage field could exist in the DDS source with no click-to-select path
   * anywhere in iSDA's own UI) but didn't fix it. Per the DDS Reference's
   * own P section: "Program-to-system fields are always named" and
   * "Locations are not valid for program-to-system fields" - same two
   * constraints Hidden fields already have, so this reuses
   * noOnScreenFieldsSectionHtml/wireNoOnScreenFieldsSection wholesale rather
   * than duplicating the list/add/delete logic; only the labels, the usage
   * code threaded into DspfWriter.insertField, and the element-id/ class
   * prefixes (so this tab's DOM never collides with the Hidden tab's)
   * differ.
   */
  function programFieldsSectionHtml(rec) {
    return noOnScreenFieldsSectionHtml(rec, {
      usage: 'P',
      idPrefix: 'p-add-program',
      deleteClass: 'program-field-delete',
      addButtonLabel: '+ Add program-to-system field',
      banner: 'Program-to-system (usage P) fields pass data from your program to the system without ever appearing on the display, so - like Hidden fields - they have no on-screen position and are managed here instead of by clicking the canvas.',
      emptyState: 'No program-to-system fields in this record yet.',
      nameNoun: 'program-to-system field',
    });
  }

  function wireProgramFieldsSection(recordName, rec) {
    wireNoOnScreenFieldsSection(recordName, rec, {
      usage: 'P',
      idPrefix: 'p-add-program',
      deleteClass: 'program-field-delete',
      panelId: 'program',
    });
  }

  /**
   * Shared list/add-form markup behind the Hidden (H) and Program (P)
   * tabs - both usages are excluded from canvas drawing and therefore need
   * the identical list-with-delete-button-plus-inline-add-form surface;
   * only copy and element-id/class prefixes differ between them (see the
   * two thin wrappers above).
   */
  function noOnScreenFieldsSectionHtml(rec, opts) {
    const fields = (rec.fields || []).filter((f) => f.usage === opts.usage);
    let html = '<div class="status" style="margin-bottom:12px;">' + opts.banner + '</div>';
    if (fields.length === 0) {
      html += '<div class="empty-state">' + opts.emptyState + '</div>';
    } else {
      fields.forEach((f) => {
        const kwSummary = (f.keywords || []).map((k) => k.name).join(', ') || '(no keywords)';
        const typeSummary = (f.length != null ? f.length : '?') + (f.dataType || '');
        html += '<div class="field-order-row" data-source-line="' + f.sourceLine + '">' +
          '<span class="field-order-label" title="' + DspfEngine.escapeHtml(kwSummary) + '">' + DspfEngine.escapeHtml(f.name || '(unnamed)') + ' - ' + DspfEngine.escapeHtml(typeSummary) + ' - ' + DspfEngine.escapeHtml(kwSummary) + '</span>' +
          '<button class="' + opts.deleteClass + '" data-source-line="' + f.sourceLine + '" title="Delete this ' + opts.nameNoun + '">&times;</button>' +
          '</div>';
      });
    }
    html += '<button id="' + opts.idPrefix + '" class="secondary" style="width:100%;margin-top:12px;">' + opts.addButtonLabel + '</button>';
    html += '<div class="hidden" id="' + opts.idPrefix + '-form" style="margin-top:8px;">' +
      '<div class="field-row"><label>Name</label><input type="text" id="' + opts.idPrefix + '-name" maxlength="10" placeholder="FIELD1" /></div>' +
      '<div class="two-col"><div class="field-row"><label>Length</label><input type="number" id="' + opts.idPrefix + '-length" min="1" value="10" /></div>' +
      '<div class="field-row"><label>Decimals</label><input type="number" id="' + opts.idPrefix + '-decimals" min="0" placeholder="(none)" /></div></div>' +
      '<div class="field-row"><label>Data type</label><select id="' + opts.idPrefix + '-type">' +
      WebviewClientHelpers.fieldDataTypeChoices(false).map((t) => '<option value="' + t + '">' + t + '</option>').join('') + '</select></div>' +
      '<div class="rename-error" id="' + opts.idPrefix + '-error"></div>' +
      '<button id="' + opts.idPrefix + '-confirm" style="width:100%;margin-top:8px;">Add</button>' +
      '<button id="' + opts.idPrefix + '-cancel" class="secondary" style="width:100%;margin-top:8px;">Cancel</button>' +
      '</div>';
    return html;
  }

  /**
   * Shared wiring behind noOnScreenFieldsSectionHtml - see its own comment.
   * tabsHtml() renders every tab's panel into the DOM at once (only toggling
   * an "active" class, not swapping content), so with both the Hidden and
   * Program tabs now present together, querying propsBody directly would
   * find and double-bind BOTH tabs' rows from either wire call. opts.panelId
   * scopes every query to this call's own '[data-tab-panel="..."]' element.
   */
  function wireNoOnScreenFieldsSection(recordName, rec, opts) {
    const panel = propsBody.querySelector('[data-tab-panel="' + opts.panelId + '"]');
    if (!panel) return;
    panel.querySelectorAll('.field-order-row[data-source-line]').forEach((el) => {
      // Only the Hidden/Program tabs' own rows carry data-source-line (the
      // Structure tab's field-order-row reuse of the same class carries
      // data-idx instead) - clicking one selects it into the normal field
      // props panel.
      el.addEventListener('click', (e) => {
        if (e.target && e.target.classList.contains(opts.deleteClass)) return;
        setSingleSelection(parseInt(el.getAttribute('data-source-line'), 10));
        render();
      });
    });
    panel.querySelectorAll('.' + opts.deleteClass).forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const sourceLine = parseInt(el.getAttribute('data-source-line'), 10);
        const found = findFieldBySourceLine(sourceLine);
        if (found) commitDelete(found.field);
      });
    });

    const addBtn = document.getElementById(opts.idPrefix);
    const addForm = document.getElementById(opts.idPrefix + '-form');
    if (!addBtn || !addForm) return;
    addBtn.addEventListener('click', () => { addForm.classList.remove('hidden'); addBtn.classList.add('hidden'); });
    document.getElementById(opts.idPrefix + '-cancel').addEventListener('click', () => { addForm.classList.add('hidden'); addBtn.classList.remove('hidden'); });
    document.getElementById(opts.idPrefix + '-confirm').addEventListener('click', () => {
      const errorEl = document.getElementById(opts.idPrefix + '-error');
      errorEl.textContent = '';
      const name = document.getElementById(opts.idPrefix + '-name').value.trim().toUpperCase();
      if (!name) { errorEl.textContent = 'Enter a name for the new ' + opts.nameNoun + '.'; return; }
      if (!WebviewClientHelpers.isValidDdsName(name)) { errorEl.textContent = 'Not a valid DDS name (1-10 chars, starts with a letter or $#@).'; return; }
      if (rec.fields.some((f) => f.name === name)) { errorEl.textContent = 'A field named "' + name + '" already exists in this record.'; return; }
      const length = Math.max(1, parseInt(document.getElementById(opts.idPrefix + '-length').value, 10) || 1);
      const decimalsRaw = document.getElementById(opts.idPrefix + '-decimals').value;
      const decimals = decimalsRaw !== '' ? Math.max(0, parseInt(decimalsRaw, 10) || 0) : null;
      const dataType = document.getElementById(opts.idPrefix + '-type').value;
      commitSourceChange(
        (lines) => DspfWriter.insertField(rec, lines, {
          nameType: 'FIELD',
          name: name,
          length: length,
          decimalPositions: decimals,
          dataType: dataType,
          usage: opts.usage,
          location: { line: null, column: null },
        }),
        () => {
          const freshRec = model.records.find((r) => r.name === recordName);
          const newField = freshRec && freshRec.fields[freshRec.fields.length - 1];
          setSingleSelection(newField ? newField.sourceLine : null);
        }
      );
    });
  }

  /**
   * Lists a record's fields/constants in their current DDS SOURCE order
   * (top-to-bottom in the file - unrelated to their on-screen row/col,
   * which this never touches), with Up/Down buttons to move one earlier
   * or later in that order via DspfWriter.reorderFields. This IS the
   * "stable sort key convention" the backlog note asked for: explicit,
   * user-driven source order, one swap at a time - simpler and less
   * error-prone than a full drag-and-drop reorder for a feature explicitly
   * called low-priority/UI-only.
   */
  function fieldOrderListHtml(rec) {
    if (!rec.fields || rec.fields.length < 2) return '';
    let html = '<div class="section-label">Field order (source)</div>';
    html += '<div id="p-field-order">';
    rec.fields.forEach((f, idx) => {
      const rawLabel = f.nameType === 'CONSTANT' ? (f.constantValue || '(constant)') : (f.name || '(field)');
      const label = rawLabel.length > 26 ? rawLabel.slice(0, 26) + '…' : rawLabel;
      html += '<div class="field-order-row" data-idx="' + idx + '">' +
        '<span class="field-order-label" title="' + DspfEngine.escapeHtml(rawLabel) + '">' + DspfEngine.escapeHtml(label) + '</span>' +
        '<button class="field-order-up" data-idx="' + idx + '" ' + (idx === 0 ? 'disabled' : '') + ' title="Move earlier in source order">&uarr;</button>' +
        '<button class="field-order-down" data-idx="' + idx + '" ' + (idx === rec.fields.length - 1 ? 'disabled' : '') + ' title="Move later in source order">&darr;</button>' +
        '</div>';
    });
    html += '</div>';
    return html;
  }

  /** Swaps the field at idx with its neighbor (idx+delta) in source order and commits via DspfWriter.reorderFields. */
  function moveField(recordName, idx, delta) {
    const rec = model.records.find((r) => r.name === recordName);
    if (!rec) return;
    const newIdx = idx + delta;
    if (newIdx < 0 || newIdx >= rec.fields.length) return;
    const order = rec.fields.map((f) => f.sourceLine);
    const tmp = order[idx];
    order[idx] = order[newIdx];
    order[newIdx] = tmp;
    // SFLCHCCTL must stay on the first (named) field of its record;
    // sflchcctlFieldConflictReason only checks that when the checkbox is
    // toggled, so a reorder needs its own diff-based check here.
    const reorderReason = DspfWriter.sflchcctlReorderConflictReason(rec, order);
    if (reorderReason) {
      window.alert(reorderReason);
      return;
    }
    commitSourceChange((lines) => DspfWriter.reorderFields(rec, lines, order));
  }

  /**
   * "+ Field" / "+ Constant" click-to-place: the props panel while
   * pendingPlacement is set (line/col already chosen from the canvas
   * click, kept editable here in case the click landed a cell or two off).
   * Reuses DspfWriter.insertField exactly as commitCopy/newRecordBtn do -
   * appended at the bottom of the record's field list, then picked back up
   * by index and selected so it's immediately ready to drag into its final
   * spot, same "land somewhere sensible, then let the user refine it" flow.
   */
  function renderPlacementProps(recordName) {
    const kind = pendingPlacement.kind;
    // Task L36: 'COPY' is a much shorter form than 'FIELD'/'CONSTANT' - the field's own
    // name/length/type/etc. are already known (snapshotted in pendingCopySource), so this
    // only ever needs the Line/Column the click-to-place flow already collects. Handled as
    // its own early return rather than falling through the FIELD/CONSTANT branches below,
    // since none of their name/length/type inputs apply here.
    if (kind === 'COPY') { renderCopyPlacementProps(recordName); return; }
    // Task L53: 'DBFIELDS' is its own early return for the same reason 'COPY' is above - the
    // batch's own name/length/type/REFFLD data is already known (snapshotted in
    // pendingDbFieldsSource), so this only ever needs a starting Line/Column.
    if (kind === 'DBFIELDS') { renderDbFieldsPlacementProps(recordName); return; }
    let html = '<div class="section-label">' + (kind === 'CONSTANT' ? 'New constant' : 'New field') + '</div>';
    html += '<div class="two-col"><div class="field-row"><label>Line</label><input type="number" id="p-place-line" value="' + pendingPlacement.line + '" /></div>';
    html += '<div class="field-row"><label>Column</label><input type="number" id="p-place-col" value="' + pendingPlacement.column + '" /></div></div>';
    if (kind === 'CONSTANT') {
      // Task: *DATE/*TIME/*USER/*SYSTEM(SYSNAME) system-value constants
      // previously had NO way to be created here at all - "Enter the
      // constant text" was required, with nothing offering the alternative
      // of a keyword-only, no-text constant. A "Value source" dropdown
      // picks between literal text, a system value, and a MSGCON message
      // reference - the three ways DDS lets a constant's value be
      // non-literal (see renderFieldProps's own
      // isSystemValueConstant/isMsgConConstant doc comments for the full
      // keyword list/reasoning). I-33 also removed 'PAGNBR' from the
      // system-value list here - it was never a real DDS keyword (see
      // renderFieldProps's own doc comment on SYSTEM_VALUE_KEYWORD_NAMES).
      html += '<div class="field-row"><label>Value source</label><select id="p-place-const-kind">' +
        '<option value="text">Literal text</option>' +
        '<option value="sysval">System value (date/time/user/etc.)</option>' +
        '<option value="msgcon">Message (MSGCON)</option>' +
        '<option value="html">HTML tag (I-41)</option>' +
        '</select></div>';
      html += '<div id="p-place-text-wrap" class="field-row"><label>Text</label><input type="text" id="p-place-text" placeholder="Constant text" /></div>';
      html += '<div id="p-place-sysval-wrap" class="field-row" style="display:none;"><label>System value</label><select id="p-place-sysval">' +
        DspfWriter.systemValueConstantKeywords().map((v) => '<option value="' + v + '">' + DspfWriter.systemValueConstantLabel(v) + '</option>').join('') +
        '</select></div>';
      html += '<div id="p-place-msgcon-wrap" style="display:none;">';
      html += '<div class="field-row"><label>Length</label><input type="number" id="p-place-msgcon-length" min="' + DspfWriter.msgconLengthRange().min + '" max="' + DspfWriter.msgconLengthRange().max + '" value="20" /></div>';
      html += '<div class="field-row"><label>Message ID</label><input type="text" id="p-place-msgcon-msgid" placeholder="MSG0001" /></div>';
      html += '<div class="two-col"><div class="field-row"><label>Message file</label><input type="text" id="p-place-msgcon-msgfile" /></div>';
      html += '<div class="field-row"><label>Library</label><input type="text" id="p-place-msgcon-library" placeholder="*LIBL" /></div></div>';
      html += '</div>';
      // HTML's own required parameter is a single quoted literal tag
      // string (HTML('value')) - the &program-to-system-field reference
      // form isn't offered here (matching every one of the DDS
      // Reference's own HTML examples, which all use a quoted literal);
      // that form is still reachable via the raw keyword editor.
      html += '<div id="p-place-html-wrap" class="field-row" style="display:none;"><label>HTML tag</label><input type="text" id="p-place-html-text" placeholder="&lt;TITLE&gt;" /></div>';
    } else {
      html += '<div class="field-row"><label>Name</label><input type="text" id="p-place-name" maxlength="10" placeholder="FIELD1" /></div>';
      // A "Field kind" selector: a push-button field (PSHBTNFLD + PSHBTNCHC)
      // has a fixed definition (input-capable, type Y, length 2, decimals 0 -
      // see DspfWriter.pshbtnfldDefinitionUpdates), so choosing it swaps the
      // free Length/Decimals/Type/Usage inputs for the one thing actually
      // left to choose, the first button.
      html += '<div class="field-row"><label>Field kind</label><select id="p-place-field-kind"><option value="std">Standard field</option><option value="pshbtn">Push button (PSHBTNFLD)</option></select></div>';
      html += '<div id="p-place-pb-wrap" style="display:none;">';
      html += '<div class="field-row"><label>First button text</label><input type="text" id="p-place-pb-text" value="Enter" /></div>';
      html += '<div class="field-row"><label>Command key</label><select id="p-place-pb-key"><option value="">(default ENTER)</option>' + DspfWriter.PSHBTNCHC_COMMAND_KEYS.map((k) => '<option value="' + k + '">' + k + '</option>').join('') + '</select></div>';
      html += '<div class="hint-small">Creates an input/output field of type Y, length 2, decimals 0 with PSHBTNFLD and one PSHBTNCHC choice; add more buttons afterwards under Push button field.</div>';
      html += '</div>';
      html += '<div id="p-place-std-wrap">';
      html += '<div class="two-col"><div class="field-row"><label>Length</label><input type="number" id="p-place-length" min="1" value="10" /></div>';
      html += '<div class="field-row"><label>Decimals</label><input type="number" id="p-place-decimals" min="0" placeholder="(none)" /></div></div>';
      html += '<div class="two-col"><div class="field-row"><label>Data type</label><select id="p-place-type">' +
        WebviewClientHelpers.fieldDataTypeChoices(false).map((t) => '<option value="' + t + '">' + t + '</option>').join('') + '</select></div>';
      html += '<div class="field-row"><label>Usage</label><select id="p-place-usage">' +
        ['B', 'I', 'O', 'H', 'M', 'P'].map((u) => '<option value="' + u + '">' + u + '</option>').join('') + '</select></div></div>';
      html += '</div>';
    }
    html += '<div class="rename-error" id="p-place-error"></div>';
    html += '<button id="p-place-add" style="width:100%;margin-top:8px;">' + (kind === 'CONSTANT' ? 'Add constant' : 'Add field') + '</button>';
    html += '<button id="p-place-cancel" class="secondary" style="width:100%;margin-top:8px;">Cancel</button>';
    propsBody.innerHTML = html;

    document.getElementById('p-place-cancel').addEventListener('click', () => { pendingPlacement = null; render(); });
    const fieldKindSelect = document.getElementById('p-place-field-kind');
    if (fieldKindSelect) {
      fieldKindSelect.addEventListener('change', () => {
        const isPb = fieldKindSelect.value === 'pshbtn';
        document.getElementById('p-place-pb-wrap').style.display = isPb ? '' : 'none';
        document.getElementById('p-place-std-wrap').style.display = isPb ? 'none' : '';
      });
    }
    const constKindSelect = document.getElementById('p-place-const-kind');
    if (constKindSelect) {
      constKindSelect.addEventListener('change', () => {
        const v = constKindSelect.value;
        document.getElementById('p-place-text-wrap').style.display = v === 'text' ? '' : 'none';
        document.getElementById('p-place-sysval-wrap').style.display = v === 'sysval' ? '' : 'none';
        document.getElementById('p-place-msgcon-wrap').style.display = v === 'msgcon' ? '' : 'none';
        document.getElementById('p-place-html-wrap').style.display = v === 'html' ? '' : 'none';
      });
    }
    document.getElementById('p-place-add').addEventListener('click', () => {
      const errorEl = document.getElementById('p-place-error');
      errorEl.textContent = '';
      const rec = model.records.find((r) => r.name === recordName);
      if (!rec) { errorEl.textContent = 'No record selected.'; return; }

      const line = Math.max(1, parseInt(document.getElementById('p-place-line').value, 10) || pendingPlacement.line);
      const column = Math.max(1, parseInt(document.getElementById('p-place-col').value, 10) || pendingPlacement.column);

      let newFieldSpec;
      if (kind === 'CONSTANT') {
        const constKind = constKindSelect ? constKindSelect.value : 'text';
        if (constKind === 'sysval') {
          const chosen = document.getElementById('p-place-sysval').value;
          newFieldSpec = { nameType: 'CONSTANT', constantValue: null, keywords: [{ name: chosen, parameters: '', conditions: [], sourceLines: [] }], location: { line: line, column: column } };
        } else if (constKind === 'msgcon') {
          const msgConParams = DspfWriter.formatMsgConParams({
            length: document.getElementById('p-place-msgcon-length').value,
            msgId: document.getElementById('p-place-msgcon-msgid').value,
            msgFile: document.getElementById('p-place-msgcon-msgfile').value,
            library: document.getElementById('p-place-msgcon-library').value,
          });
          if (!msgConParams) { errorEl.textContent = 'Enter the message length, message ID, and message file.'; return; }
          const msgConLengthProblem = DspfWriter.msgconLengthProblem(document.getElementById('p-place-msgcon-length').value);
          if (msgConLengthProblem) { errorEl.textContent = msgConLengthProblem; return; }
          // The composed text must be the stated three-parameter form (a message ID with a blank in
          // it, or a file / library box holding a slash, would not be).
          const msgConStructureProblem = DspfWriter.msgconStructureProblem(msgConParams);
          if (msgConStructureProblem) { errorEl.textContent = msgConStructureProblem; return; }
          newFieldSpec = { nameType: 'CONSTANT', constantValue: null, keywords: [{ name: 'MSGCON', parameters: msgConParams, conditions: [], sourceLines: [] }], location: { line: line, column: column } };
        } else if (constKind === 'html') {
          // A brand-new constant can't yet carry any of HTML's own
          // mutually-exclusive keywords (it has none yet), so only the
          // SFL-record half of htmlConflictReason can ever fire here -
          // still checked, since the field could be placed onto an
          // EXISTING SFL record.
          const htmlText = document.getElementById('p-place-html-text').value;
          if (!htmlText) { errorEl.textContent = 'Enter the HTML tag text.'; return; }
          const htmlReason = DspfWriter.htmlConflictReason('HTML', [], rec.keywords);
          if (htmlReason) { errorEl.textContent = htmlReason; return; }
          newFieldSpec = { nameType: 'CONSTANT', constantValue: null, keywords: [{ name: 'HTML', parameters: DspfWriter.quoteDdsLiteral(htmlText), conditions: [], sourceLines: [] }], location: { line: line, column: column } };
        } else {
          const text = document.getElementById('p-place-text').value;
          if (!text) { errorEl.textContent = 'Enter the constant text.'; return; }
          newFieldSpec = { nameType: 'CONSTANT', constantValue: text, location: { line: line, column: column } };
        }
      } else {
        const name = document.getElementById('p-place-name').value.trim().toUpperCase();
        if (!name) { errorEl.textContent = 'Enter a name for the new field.'; return; }
        if (!WebviewClientHelpers.isValidDdsName(name)) { errorEl.textContent = 'Not a valid DDS name (1-10 chars, starts with a letter or $#@).'; return; }
        if (rec.fields.some((f) => f.name === name)) { errorEl.textContent = 'A field named "' + name + '" already exists in this record.'; return; }
        if (fieldKindSelect && fieldKindSelect.value === 'pshbtn') {
          // Fixed PSHBTNFLD definition; see the Field kind selector's
          // comment above. A brand-new field carries no other keywords, so
          // pshbtnfldConflictReason has nothing to object to.
          const pbText = document.getElementById('p-place-pb-text').value.trim();
          if (!pbText) { errorEl.textContent = "Enter the first button's text."; return; }
          newFieldSpec = {
            nameType: 'FIELD',
            name: name,
            length: 2,
            decimalPositions: 0,
            dataType: 'Y',
            usage: 'B',
            keywords: [
              { name: 'PSHBTNFLD', parameters: '', conditions: [], raw: '', sourceLines: [] },
              { name: 'PSHBTNCHC', parameters: DspfWriter.composePshbtnchcParams({ id: '1', text: pbText, commandKey: document.getElementById('p-place-pb-key').value, spaceBefore: false }), conditions: [], raw: '', sourceLines: [] },
            ],
            location: { line: line, column: column },
          };
        } else {
        const length = Math.max(1, parseInt(document.getElementById('p-place-length').value, 10) || 1);
        const decimalsRaw = document.getElementById('p-place-decimals').value;
        const decimals = decimalsRaw !== '' ? Math.max(0, parseInt(decimalsRaw, 10) || 0) : null;
        newFieldSpec = {
          nameType: 'FIELD',
          name: name,
          length: length,
          decimalPositions: decimals,
          dataType: document.getElementById('p-place-type').value,
          usage: document.getElementById('p-place-usage').value,
          location: { line: line, column: column },
        };
        }
      }

      commitSourceChange(
        (lines) => DspfWriter.insertField(rec, lines, newFieldSpec),
        () => {
          const freshRec = model.records.find((r) => r.name === recordName);
          const newField = freshRec && freshRec.fields[freshRec.fields.length - 1];
          pendingPlacement = null;
          setSingleSelection(newField ? newField.sourceLine : null);
        }
      );
    });
  }

  /**
   * Task L36: the props panel shown while a 'COPY' pendingPlacement is active - the click
   * that landed it has already chosen a starting line/column (still editable here, same
   * "kept editable in case the click landed a cell or two off" reasoning renderPlacementProps'
   * own doc comment gives for FIELD/CONSTANT). Unlike a brand-new field there's nothing else
   * to ask - name/length/type/keywords/conditions all come from pendingCopySource.field
   * unchanged - so this is just Line/Column plus a confirm button. Reuses
   * DspfWriter.copyField exactly as commitCopy did, only now with an explicit
   * options.location instead of copyField's own one-row-below default, which is what was
   * causing the reported overlap.
   */
  /**
   * Task L36: the props panel shown while a 'COPY' pendingPlacement is active - the click
   * that landed it has already chosen a starting line/column (still editable here, same
   * "kept editable in case the click landed a cell or two off" reasoning renderPlacementProps'
   * own doc comment gives for FIELD/CONSTANT). Length/type/keywords/conditions all come from
   * pendingCopySource.field unchanged - only Line/Column plus (Task L43) the copy's own
   * Name (for a named field) or text (for a literal constant) are editable here, since DDS
   * doesn't allow two same-named fields in one record and a copy of a constant is commonly
   * meant to say something slightly different, not read identically to the original.
   * Reuses DspfWriter.copyField exactly as commitCopy did, only now with an explicit
   * options.location/options.name/options.constantValue instead of copyField's own
   * one-row-below-and-auto-numbered-name defaults.
   */
  function renderCopyPlacementProps(recordName) {
    const source = pendingCopySource;
    if (!source) { pendingPlacement = null; render(); return; }
    const field = source.field;
    const isConstant = field.nameType === 'CONSTANT';
    const isNamedField = !isConstant && !!field.name;
    // A constant's "text" can also come from a system-value keyword (e.g. *DATE) rather
    // than literal quoted text - field.constantValue is empty in that case (see L16's own
    // fix for this same distinction) - so the editable text box only makes sense for a
    // genuinely literal constant; a system-value constant's copy keeps reading identically
    // to the original, same as every other keyword on it.
    const isLiteralConstant = isConstant && !!field.constantValue;
    const rawLabel = isConstant ? (field.constantValue || '(constant)') : (field.name || '(field)');
    const label = rawLabel.length > 30 ? rawLabel.slice(0, 30) + '\u2026' : rawLabel;
    const rec = model.records.find((r) => r.name === recordName);
    const suggestedName = isNamedField && rec ? DspfWriter.nextAvailableFieldName(rec, field.name) : '';
    let html = '<div class="section-label">Copy ' + (isConstant ? 'constant' : 'field') + '</div>';
    html += '<div class="field-row"><label>Copy of</label><div>' + DspfEngine.escapeHtml(label) + '</div></div>';
    if (isNamedField) {
      html += '<div class="field-row"><label>Name</label><input type="text" id="p-copy-name" maxlength="10" value="' + DspfEngine.escapeHtml(suggestedName) + '" /></div>';
    } else if (isLiteralConstant) {
      html += '<div class="field-row"><label>Text</label><input type="text" id="p-copy-text" value="' + DspfEngine.escapeHtml(field.constantValue) + '" /></div>';
    }
    html += '<div class="two-col"><div class="field-row"><label>Line</label><input type="number" id="p-place-line" value="' + pendingPlacement.line + '" /></div>';
    html += '<div class="field-row"><label>Column</label><input type="number" id="p-place-col" value="' + pendingPlacement.column + '" /></div></div>';
    html += '<div class="rename-error" id="p-place-error"></div>';
    html += '<button id="p-place-add" style="width:100%;margin-top:8px;">Place copy</button>';
    html += '<button id="p-place-cancel" class="secondary" style="width:100%;margin-top:8px;">Cancel</button>';
    propsBody.innerHTML = html;

    document.getElementById('p-place-cancel').addEventListener('click', () => { pendingPlacement = null; pendingCopySource = null; render(); });
    document.getElementById('p-place-add').addEventListener('click', () => {
      const errorEl = document.getElementById('p-place-error');
      errorEl.textContent = '';
      const targetRec = model.records.find((r) => r.name === recordName);
      if (!targetRec) { errorEl.textContent = 'No record selected.'; return; }
      // Copying into a DIFFERENT record than the one the field was copied from is deliberately
      // allowed (same as Ctrl+X/C/V's cross-record paste - see clipboardField's own doc
      // comment) - the recordName passed in here is whichever record is currently shown, not
      // necessarily source.recordName.
      const line = Math.max(1, parseInt(document.getElementById('p-place-line').value, 10) || pendingPlacement.line);
      const column = Math.max(1, parseInt(document.getElementById('p-place-col').value, 10) || pendingPlacement.column);

      const copyOptions = { location: { line: line, column: column } };
      if (isNamedField) {
        const name = document.getElementById('p-copy-name').value.trim().toUpperCase();
        if (!name) { errorEl.textContent = 'Enter a name for the copy.'; return; }
        if (!WebviewClientHelpers.isValidDdsName(name)) { errorEl.textContent = 'Not a valid DDS name (1-10 chars, starts with a letter or $#@).'; return; }
        // Renaming into the SAME name the copy would already default to is fine (it's
        // guaranteed free by nextAvailableFieldName above); only a collision with some
        // OTHER already-used name in the target record is actually blocked.
        if (targetRec.fields.some((f) => f.name === name)) { errorEl.textContent = 'A field named "' + name + '" already exists in this record.'; return; }
        copyOptions.name = name;
      } else if (isLiteralConstant) {
        const text = document.getElementById('p-copy-text').value;
        if (!text) { errorEl.textContent = 'Enter the constant text.'; return; }
        copyOptions.constantValue = text;
      }

      commitSourceChange(
        (lines) => DspfWriter.copyField(targetRec, lines, field, copyOptions),
        () => {
          const freshRec = model.records.find((r) => r.name === recordName);
          const newField = freshRec && freshRec.fields[freshRec.fields.length - 1];
          pendingPlacement = null;
          pendingCopySource = null;
          setSingleSelection(newField ? newField.sourceLine : null);
        }
      );
    });
  }

  /**
   * Task L53: the props panel shown while a 'DBFIELDS' pendingPlacement is active - the click
   * that landed it has already chosen a starting Line/Column (still editable here, same
   * "kept editable in case the click landed a cell or two off" reasoning renderPlacementProps'
   * own doc comment gives for FIELD/CONSTANT/COPY). Every field's own name/length/dataType/
   * decimalPositions/REFFLD wiring is already fixed by whichever fields were checked in the
   * database-fields picker (pendingDbFieldsSource.fields) - there's nothing else to edit per
   * field here, just where the whole batch starts. Unlike the click-to-place flows above, this
   * one doesn't build the new field(s) locally via DspfWriter/commitSourceChange - it posts
   * 'addFieldsFromDatabase' straight to the extension host exactly as showDatabaseFieldsPicker's
   * old immediate-commit path did (see handleAddFieldsFromDatabase in extension.ts), just with
   * an explicit location now included so the host stacks the batch starting there instead of
   * one row below the record's own current last field.
   */
  function renderDbFieldsPlacementProps(recordName) {
    const source = pendingDbFieldsSource;
    if (!source) { pendingPlacement = null; render(); return; }
    const names = source.fields.map((f) => f.name).join(', ');
    let html = '<div class="section-label">Add ' + source.fields.length + ' field' + (source.fields.length === 1 ? '' : 's') + ' from database file</div>';
    html += '<div class="field-row"><label>From</label><div>' + DspfEngine.escapeHtml((source.library ? source.library + '/' : '') + source.file) + '</div></div>';
    html += '<div class="field-row"><label>Fields</label><div>' + DspfEngine.escapeHtml(names) + '</div></div>';
    html += '<div class="two-col"><div class="field-row"><label>Start line</label><input type="number" id="p-place-line" value="' + pendingPlacement.line + '" /></div>';
    html += '<div class="field-row"><label>Column</label><input type="number" id="p-place-col" value="' + pendingPlacement.column + '" /></div></div>';
    if (source.fields.length > 1) {
      html += '<div class="hint-readonly">Each field stacks one row below the last, starting here.</div>';
    }
    html += '<div class="rename-error" id="p-place-error"></div>';
    html += '<button id="p-place-add" style="width:100%;margin-top:8px;">Place field' + (source.fields.length === 1 ? '' : 's') + '</button>';
    html += '<button id="p-place-cancel" class="secondary" style="width:100%;margin-top:8px;">Cancel</button>';
    propsBody.innerHTML = html;

    document.getElementById('p-place-cancel').addEventListener('click', () => { pendingPlacement = null; pendingDbFieldsSource = null; render(); });
    document.getElementById('p-place-add').addEventListener('click', () => {
      const errorEl = document.getElementById('p-place-error');
      errorEl.textContent = '';
      const targetRec = model.records.find((r) => r.name === recordName);
      if (!targetRec) { errorEl.textContent = 'No record selected.'; return; }
      const line = Math.max(1, parseInt(document.getElementById('p-place-line').value, 10) || pendingPlacement.line);
      const column = Math.max(1, parseInt(document.getElementById('p-place-col').value, 10) || pendingPlacement.column);
      vscode.postMessage({
        type: 'addFieldsFromDatabase',
        recordName: recordName,
        library: source.library,
        file: source.file,
        fields: source.fields,
        location: { line: line, column: column },
      });
      pendingPlacement = null;
      pendingDbFieldsSource = null;
      render();
    });
  }

  // Task L10: multi-field props panel, shown instead of renderFieldProps
  // whenever more than one field is selected (see renderProps' own branch
  // above). Deliberately narrower than the single-field panel - Name/
  // Length/Type/Position/Validity etc. only make sense for exactly ONE
  // field at a time (there's no single "position" for a block of fields at
  // different coordinates, and forcing every selected field to the same
  // name/length would be destructive) - real SDA's own block operations
  // (see this task's own LIMITATIONS-PLAN.md entry, the '- -'/'= =' line
  // commands) are move/copy/delete for exactly this reason: a block is
  // moved, duplicated, deleted, or restyled as a unit, but its individual
  // fields keep their own individual identities. So this panel covers
  // exactly that: a live count of the selection, Style (Color &
  // attributes) applied identically to every selected field via
  // commitMultiFieldKeywordEdit, and the same duplicate/cut/copy/delete
  // affordances the single-field panel's own footer already documents,
  // routed to their *Selection multi-field counterparts instead.
  function renderMultiFieldProps(recordName) {
    const selected = getSelectedFields().filter((s) => s.record.name === recordName);
    if (selected.length <= 1) { renderProps(recordName); return; }
    const fields = selected.map((s) => s.field);
    const editable = fields.every((f) => DspfWriter.isEditable(f));
    const primary = fields[0];

    let html = '<div class="status" style="margin-bottom:12px;">' + fields.length + ' fields selected. Shift/Ctrl-click ' +
      'or drag a rectangle on the canvas to change the selection; drag any selected field to move the whole block ' +
      'together.</div>';
    html += '<div class="section-label">Align</div>' +
      '<div class="align-btn-row">' +
      '<button class="secondary align-btn" id="p-align-left" title="Align left edges to the leftmost field in the selection">&#8676; Left</button>' +
      '<button class="secondary align-btn" id="p-align-right" title="Align right edges to the rightmost field in the selection">Right &#8677;</button>' +
      '<button class="secondary align-btn" id="p-align-top" title="Align top edges to the topmost field in the selection">&#8593; Top</button>' +
      '<button class="secondary align-btn" id="p-align-bottom" title="Align bottom edges to the bottommost field in the selection">&#8595; Bottom</button>' +
      '</div>' +
      '<div class="align-btn-row">' +
      '<button class="secondary align-btn" id="p-distribute-h" title="Space evenly between the leftmost and rightmost field, left-to-right" ' + (fields.length < 3 ? 'disabled' : '') + '>&#8596; Distribute horiz.</button>' +
      '<button class="secondary align-btn" id="p-distribute-v" title="Space evenly between the topmost and bottommost field, top-to-bottom" ' + (fields.length < 3 ? 'disabled' : '') + '>&#8597; Distribute vert.</button>' +
      '</div>' +
      // Task L12 leftover - the single-field Position tab's own "Center on
      // screen" (p-center) only makes sense for one field at a time; the
      // block counterpart flagged in L12 ("centering a BLOCK of multiple
      // selected fields together at once... fold into Task L10 once
      // multi-select lands") never actually got built when L10 landed -
      // Left/Right/Top/Bottom/Distribute all shipped but Center didn't.
      // This centers the WHOLE selection as one unit (same shape as
      // Align Left/Right above, not a per-field center) - every field
      // keeps its position relative to the others; the group's combined
      // bounding box (leftmost left edge to rightmost right edge) is
      // centered against the current screen width instead.
      '<div class="align-btn-row">' +
      '<button class="secondary align-btn" id="p-center-group" title="Center the whole selection as a block, keeping each field\u2019s position relative to the others">&#8596; Center on screen</button>' +
      '</div>';
    html += WebviewClientHelpers.colorAttrStatesHtml(primary.keywords, 'multiselect-colorattr', expandedKeywordConditioning, accordionOpenState);
    html += '<button id="p-multi-copy" class="secondary" style="width:100%;margin-top:16px;">Duplicate selection</button>';
    html += '<div class="delete-hint">Press Delete or Backspace to remove all ' + fields.length + ' selected fields. ' +
      'Ctrl+D duplicates the whole block in place; Ctrl+X/C/V cut/copy/paste it as one block (Ctrl+V pastes into ' +
      'whichever record is currently shown, even a different one). Arrow keys nudge the whole block together ' +
      '(Shift = 5 cells). Color &amp; attributes below applies to every selected field at once, replacing each ' +
      'field\u2019s own color/attribute state while leaving its other keywords untouched.</div>';
    propsBody.innerHTML = html;
    if (!editable) return;

    document.getElementById('p-multi-copy').addEventListener('click', () => commitCopySelection(recordName));

    // Suggestion B - align/distribute the selected group. Each button
    // computes its own 'targets' (per-field { field, newLine, newColumn })
    // from the group's CURRENT positions at click-time, then hands off to
    // commitAlignEdit (see its own doc comment for why targets are
    // computed up front rather than incrementally). Alignment/distribution
    // is column/line-only - a field's own length/height (and therefore its
    // right/bottom edge) come from resolveScreen's own field resolution,
    // not stored on the raw parsed field, so "align right"/"align bottom"
    // reuse the SAME rendered field list render() just built (via
    // lastScreen) to know each field's actual occupied width/height,
    // falling back to a width of 1 for a field lastScreen doesn't carry
    // (conditioned out at the moment, say) rather than skipping it.
    function occupiedWidthHeight(field) {
      const resolved = lastScreen && lastScreen.fields && lastScreen.fields.find((rf) => rf.sourceLine === field.sourceLine);
      return { width: resolved ? resolved.length : 1, height: resolved ? (resolved.height || 1) : 1 };
    }
    function currentLineCol(field) {
      return { line: field.location.line != null ? field.location.line : 1, column: field.location.column != null ? field.location.column : 1 };
    }
    const alignLeftBtn = document.getElementById('p-align-left');
    if (alignLeftBtn) alignLeftBtn.addEventListener('click', () => {
      const leftmost = Math.min(...fields.map((f) => currentLineCol(f).column));
      const targets = fields.map((f) => ({ field: f, newLine: currentLineCol(f).line, newColumn: leftmost }));
      commitAlignEdit(recordName, targets);
    });
    const alignRightBtn = document.getElementById('p-align-right');
    if (alignRightBtn) alignRightBtn.addEventListener('click', () => {
      const rightEdges = fields.map((f) => currentLineCol(f).column + occupiedWidthHeight(f).width - 1);
      const rightmostEdge = Math.max(...rightEdges);
      const targets = fields.map((f) => ({ field: f, newLine: currentLineCol(f).line, newColumn: Math.max(1, rightmostEdge - occupiedWidthHeight(f).width + 1) }));
      commitAlignEdit(recordName, targets);
    });
    const alignTopBtn = document.getElementById('p-align-top');
    if (alignTopBtn) alignTopBtn.addEventListener('click', () => {
      const topmost = Math.min(...fields.map((f) => currentLineCol(f).line));
      const targets = fields.map((f) => ({ field: f, newLine: topmost, newColumn: currentLineCol(f).column }));
      commitAlignEdit(recordName, targets);
    });
    const alignBottomBtn = document.getElementById('p-align-bottom');
    if (alignBottomBtn) alignBottomBtn.addEventListener('click', () => {
      const bottomEdges = fields.map((f) => currentLineCol(f).line + occupiedWidthHeight(f).height - 1);
      const bottommostEdge = Math.max(...bottomEdges);
      const targets = fields.map((f) => ({ field: f, newLine: Math.max(1, bottommostEdge - occupiedWidthHeight(f).height + 1), newColumn: currentLineCol(f).column }));
      commitAlignEdit(recordName, targets);
    });
    // Task L12 leftover (see the button's own HTML comment above) - center
    // the group's combined bounding box against the CURRENT screen width
    // (lastScreen.columns, same DSPSIZ-aware source the single-field
    // p-center button already uses), then shift every field by that same
    // delta so the block's internal layout is untouched - a straight
    // horizontal translation of the whole selection, not a per-field
    // "center each field individually" (which would destroy their
    // relative alignment).
    const centerGroupBtn = document.getElementById('p-center-group');
    if (centerGroupBtn) centerGroupBtn.addEventListener('click', () => {
      const columns = (lastScreen && lastScreen.columns) || 80;
      const leftEdges = fields.map((f) => currentLineCol(f).column);
      const rightEdges = fields.map((f) => currentLineCol(f).column + occupiedWidthHeight(f).width - 1);
      const leftmost = Math.min(...leftEdges);
      const rightmost = Math.max(...rightEdges);
      const groupWidth = rightmost - leftmost + 1;
      const newLeftmost = Math.max(1, Math.floor((columns - groupWidth) / 2) + 1);
      const delta = newLeftmost - leftmost;
      const targets = fields.map((f) => ({ field: f, newLine: currentLineCol(f).line, newColumn: Math.max(1, currentLineCol(f).column + delta) }));
      commitAlignEdit(recordName, targets);
    });
    // Distribute: spaces field CENTERS evenly between the leftmost and
    // rightmost (or topmost/bottommost) member's own center, left-to-right
    // (or top-to-bottom) by current position - the endpoints themselves
    // don't move, only what's between them. Needs at least 3 fields to mean
    // anything (2 fields have nothing "between" them to redistribute) - the
    // buttons are disabled below that, per their own 'disabled' attribute
    // in the HTML above.
    const distributeHBtn = document.getElementById('p-distribute-h');
    if (distributeHBtn) distributeHBtn.addEventListener('click', () => {
      if (fields.length < 3) return;
      const withCenters = fields.map((f) => ({ field: f, line: currentLineCol(f).line, center: currentLineCol(f).column + occupiedWidthHeight(f).width / 2 }))
        .sort((a, b) => a.center - b.center);
      const firstCenter = withCenters[0].center;
      const lastCenter = withCenters[withCenters.length - 1].center;
      const step = (lastCenter - firstCenter) / (withCenters.length - 1);
      const targets = withCenters.map((w, i) => ({
        field: w.field,
        newLine: w.line,
        newColumn: Math.max(1, Math.round(firstCenter + step * i - occupiedWidthHeight(w.field).width / 2)),
      }));
      commitAlignEdit(recordName, targets);
    });
    const distributeVBtn = document.getElementById('p-distribute-v');
    if (distributeVBtn) distributeVBtn.addEventListener('click', () => {
      if (fields.length < 3) return;
      const withCenters = fields.map((f) => ({ field: f, column: currentLineCol(f).column, center: currentLineCol(f).line + occupiedWidthHeight(f).height / 2 }))
        .sort((a, b) => a.center - b.center);
      const firstCenter = withCenters[0].center;
      const lastCenter = withCenters[withCenters.length - 1].center;
      const step = (lastCenter - firstCenter) / (withCenters.length - 1);
      const targets = withCenters.map((w, i) => ({
        field: w.field,
        newLine: Math.max(1, Math.round(firstCenter + step * i - occupiedWidthHeight(w.field).height / 2)),
        newColumn: w.column,
      }));
      commitAlignEdit(recordName, targets);
    });

    // The Style editor is built once, against the PRIMARY field's own
    // current color/attribute states (purely for what's shown pre-checked).
    // Task L10 follow-up (reported as "existing color and attributes are
    // removed and newly selected added"): this used to compute the
    // primary's FULL new state list and stamp that same list onto every
    // OTHER selected field too, silently discarding whatever THEY already
    // had. Now: oldStatesBeforeEdit captures primary's states as of this
    // render; each onChange only fires for ONE edit at a time (a color
    // change, one attribute checkbox, one "+ Add", or one "Remove" - see
    // wireRepeatableConditionedInstances' own onChange contract), so
    // DspfWriter.diffColorAttrStates turns that before/after pair into a
    // small structured diff of WHAT changed. Primary itself gets the
    // exact newKeywordsForPrimary already computed (no need to replay a
    // diff onto the field it came from); every OTHER selected field gets
    // that SAME diff replayed via DspfWriter.applyColorAttrStatesDiff,
    // which merges into (or removes from) whatever state IT already had
    // under the same conditions - preserving each field's own untouched
    // color/attrs instead of overwriting them with primary's. A diff
    // shape diffColorAttrStates can't confidently interpret (null) falls
    // back to the old uniform-replace, matching prior behavior rather
    // than guessing. fields[0] is always primary - commitMultiFieldKeywordEdit
    // walks the fields array in that exact order, so the first computeNewKeywords
    // call is guaranteed to be primary's own.
    const oldStatesBeforeEdit = DspfWriter.getColorAttrStates(primary.keywords);
    WebviewClientHelpers.wireColorAttrStatesEditor(primary.keywords, (newKeywordsForPrimary) => {
      const newStates = DspfWriter.getColorAttrStates(newKeywordsForPrimary);
      const diff = DspfWriter.diffColorAttrStates(oldStatesBeforeEdit, newStates);
      let callIndex = 0;
      commitMultiFieldKeywordEdit(recordName, fields, (f) => {
        const isPrimary = callIndex === 0;
        callIndex++;
        if (isPrimary) return newKeywordsForPrimary;
        if (!diff) return DspfWriter.setColorAttrStates(f.keywords, newStates);
        return DspfWriter.applyColorAttrStatesDiff(f.keywords, diff);
      });
    }, 'multiselect-colorattr', expandedKeywordConditioning, () => renderMultiFieldProps(recordName));
  }

  // Task E8d - preview position of a runtime-valued WINDOW (WINDOW(*DFT ...) or a &field start). The values live in the
  // E3f store (namespace windowStart) and are never written to the DDS source; the engine (E8c) draws the window there
  // when the value fits the window on the display being drawn. Only the runtime coordinates get a box: a literal start
  // in a mixed form (WINDOW(4 &POS 9 30)) is shown but cannot be changed here.
  function windowPreviewStartFits(rec, info, coordinate) {
    const rows = (lastScreen && lastScreen.lines) || 24;
    const columns = (lastScreen && lastScreen.columns) || 80;
    return { rows: rows, columns: columns, max: DspfEngine.windowStartMax(coordinate, coordinate === 'position' ? info.positions : info.lines, coordinate === 'position' ? columns : rows) };
  }

  function buildWindowPreviewStartHtml(rec, info) {
    let html = '<div class="field-row window-preview-start"><label>Preview position</label>' +
      '<div class="hint" style="font-size:11px;margin-bottom:4px;">Set at run time, so the preview uses a placeholder. Choose a stand-in to check the screen; the source is not changed.</div>';
    ['line', 'position'].forEach((coordinate) => {
      const part = info[coordinate];
      const label = coordinate === 'line' ? 'Start line' : 'Start position';
      if (part.kind === 'literal') {
        html += '<div style="display:flex;align-items:center;gap:8px;padding:2px 0;"><span style="flex:1;">' + label + '</span><span>' + part.value + ' (fixed in the source)</span></div>';
        return;
      }
      const key = DspfEngine.windowStartKey(rec.name, coordinate);
      const stored = IndicatorSim.getValue(fieldValues, 'windowStart', key);
      const max = windowPreviewStartFits(rec, info, coordinate).max;
      html += '<label style="display:flex;align-items:center;gap:8px;padding:2px 0;"><span style="flex:1;">' + label + '</span>' +
        '<input type="number" class="window-start-input" data-coordinate="' + coordinate + '" min="1" max="' + max + '" step="1" style="width:70px;" placeholder="not set" value="' + (stored == null ? '' : escapeSimHtml(String(stored))) + '" /></label>';
    });
    html += '<div class="rename-error" id="p-window-start-error">' + escapeSimHtml(windowStartMessage) + '</div>' +
      '<button class="rename-btn" id="p-window-start-reset" type="button">Reset to placeholder</button></div>';
    return html;
  }

  function wireWindowPreviewStart(rec, info) {
    propsBody.querySelectorAll('.window-start-input').forEach((input) => {
      input.addEventListener('change', () => {
        const coordinate = input.getAttribute('data-coordinate');
        const text = String(input.value).trim();
        if (text === '') { windowStartMessage = ''; setFieldValue('windowStart', DspfEngine.windowStartKey(rec.name, coordinate), null); return; }
        const problem = DspfEngine.windowStartProblem(coordinate, text, info, (lastScreen && lastScreen.lines) || 24, (lastScreen && lastScreen.columns) || 80);
        if (problem) { windowStartMessage = problem; render(); return; }
        windowStartMessage = '';
        setFieldValue('windowStart', DspfEngine.windowStartKey(rec.name, coordinate), text);
      });
    });
    const reset = document.getElementById('p-window-start-reset');
    if (reset) reset.addEventListener('click', () => {
      windowStartMessage = '';
      info.runtime.forEach((coordinate) => setFieldValue('windowStart', DspfEngine.windowStartKey(rec.name, coordinate), null));
    });
  }

  function renderRecordProps(recordName) {
    const rec = model.records.find((r) => r.name === recordName);
    if (!rec) { propsBody.innerHTML = '<div class="empty-state">No record selected.</div>'; return; }

    const editable = DspfWriter.isEditable(rec);
    const hasWindow = rec.keywords.some((k) => k.name === 'WINDOW');
    let html = '';
    if (!editable) html += '<div class="warn">Multi-group or &gt;3-indicator conditioning — editing this record is disabled to avoid corrupting it. Edit the source directly.</div>';

    // --- Basic tab: name, window title ---
    let basicHtml = '<div class="field-row"><label>Name</label>' +
      '<div class="rename-row"><input type="text" class="rename-input" id="p-record-name" value="' + rec.name + '" /><button class="rename-btn" id="p-record-rename">Rename</button></div>' +
      '<div class="rename-error" id="p-record-rename-error"></div></div>';
    if (hasWindow) {
      basicHtml += '<div class="field-row"><label>Window title</label>' +
        '<div class="rename-row"><input type="text" class="rename-input" id="p-window-title" value="' + DspfEngine.escapeHtml(DspfWriter.getWindowTitleText(rec.keywords)) + '" /><button class="rename-btn" id="p-window-title-save">Save</button></div></div>';
    }
    // Task E8d - "Set preview position" for a window whose start is only known at run time (*DFT or &field).
    const windowStartInfo = hasWindow ? DspfEngine.windowStartParts(rec) : null;
    if (windowStartInfo && windowStartInfo.runtime.length > 0) basicHtml += buildWindowPreviewStartHtml(rec, windowStartInfo);

    // --- Keywords tab: Task R1's SDA-style category subtabs on top (the
    // "Select Record Keywords" picker), raw keyword chip editor + conditioning
    // collapsed underneath for anything not covered here. Task R2: a USRDFN
    // record's own "Select Record Keywords" menu only offers 4 of R1's 8
    // categories (see WebviewClientHelpers.isUsrDfnRecord's doc comment) -
    // narrow the subtabs to that subset for USRDFN records specifically.
    const rkPrefix = 'rk-' + rec.name;
    // A USRDFN, SFL or MNUBAR record's Keywords subtabs carry only the rows on
    // that record type's closed whitelist - every non-applicable row is hidden,
    // not shown-and-refused - and a subtab with no applicable row is dropped
    // (USRDFN: General/Indicator/Help/Print - the R2 subset plus the
    // HELP/HLPRTN-only Indicator; SFL: General/ Indicator/Output/Input; MNUBAR:
    // all seven; SFLMSG: none).
    const rkRestriction = WebviewClientHelpers.recordKeywordsRestriction(rec);
    const rkPanels = WebviewClientHelpers.recordKeywordsPanelsHtml(rec.keywords, rkPrefix, expandedKeywordConditioning, rkRestriction);
    const rkAllTabs = [
      { id: 'general', label: 'General', content: rkPanels.general },
      { id: 'indicator', label: 'Indicator', content: rkPanels.indicatorKeywords },
      { id: 'help', label: 'Help', content: rkPanels.help },
      { id: 'output', label: 'Output', content: rkPanels.output },
      { id: 'input', label: 'Input', content: rkPanels.input },
      { id: 'overlay', label: 'Overlay', content: rkPanels.overlay },
      { id: 'print', label: 'Print', content: rkPanels.print },
    ];
    const rkTabs = rkRestriction ? rkAllTabs.filter((t) => t.content !== '') : rkAllTabs;
    // A message-subfile (SFLMSG) record's whitelist is SFLMSGRCD only, so
    // every subtab is empty and dropped - no subtab strip at all (rkTabs[0]
    // would not exist); the raw editor and Conditioning below stay.
    let keywordsHtml = '';
    if (rkTabs.length > 0) {
      const rkActiveTab = rkTabs.some((t) => t.id === activeRecordKwTab) ? activeRecordKwTab : rkTabs[0].id;
      keywordsHtml = subtabsHtml(rkTabs, rkActiveTab);
    } else {
      keywordsHtml = '<div class="hint-small">No record keyword rows apply to this record type - the SFLMSG tab covers what a message subfile takes (SFLMSGRCD). Hand-written keywords stay listed and removable in the raw editor below.</div>';
    }
    keywordsHtml += accordionHtml('record-' + rec.name + '::raw', 'Advanced / raw keywords', WebviewClientHelpers.keywordEditorHtml(rec.keywords, 'record-' + rec.name, expandedKeywordConditioning), false);
    keywordsHtml += accordionHtml('record-' + rec.name + '::conditioning', 'Conditioning', WebviewClientHelpers.conditionsEditorHtml(rec.conditions, 'record', expandedKeywordConditioning), false);
    // Task E3e - the record's keyword lines under the indicators being previewed.
    keywordsHtml += accordionHtml('record-' + rec.name + '::explain', 'Explain (indicators)', WebviewClientHelpers.explainPanelHtml(DspfEngine.explainKeywords(rec, {
      activeIndicators: active,
      activeSizeName: lastScreen ? lastScreen.sizeName : null,
      ownerLabel: 'record'
    })), false);

    // --- Command keys tab --- (only this record's own keywords exclude
    // numbers here; a number already used at the file level can still be
    // picked to override it for this record - see the comment above
    // DspfWriter.availableCommandKeyNumbers). Task L31: uses
    // DspfWriter.allCommandKeyNumbers() now - a number already used
    // WITHIN this record no longer excludes it either (multiple
    // independently-conditioned instances of the same number).
    const availableForRecord = DspfWriter.allCommandKeyNumbers();
    const commandKeysHtml = WebviewClientHelpers.commandKeysSectionHtml('this record', rec.keywords, availableForRecord, 'record', expandedKeywordConditioning);

    // --- Structure tab: help entries + source field order + reference fields + comments ---
    let structureHtml = helpEntriesListHtml(rec) + fieldOrderListHtml(rec);
    const referenceFieldCount = (rec.fields || []).filter((f) => f.isReference).length;
    if (referenceFieldCount > 0) {
      structureHtml += '<button id="p-resolve-all-ref" class="secondary" style="width:100%;margin-top:16px;">Resolve all referenced fields (' + referenceFieldCount + ')</button>';
    }
    // Task L13 - record-level comment lines, same section shape as the
    // file-level Comments tab in renderFileProps. Task L45: allowCustomLine
    // is now 'true' here too - the "Line #" input + desiredLine plumbing
    // (DspfWriter.addComment's own desiredLine parameter, added by L42) was
    // built generically enough to cover this panel already, it just was
    // never actually turned on here - see wireRecordProps' own
    // wireCommentsSection call below for the other missing half of this
    // same fix (its commitInsert callback silently dropped the value).
    const recPrefix = 'reccomments-' + rec.name;
    structureHtml += commentsListHtml(DspfWriter.getRecordComments(model, rec), recPrefix, true);

    // --- Hidden tab: usage=H fields have no on-screen footprint to click,
    // so they need their own add/select/delete surface separate from the
    // canvas-click flow every other field/constant uses.
    const hiddenHtml = hiddenFieldsSectionHtml(rec);

    // --- Program tab: usage=P (program-to-system) fields have the same
    // no-on-screen-footprint problem as Hidden fields above, and were left
    // with no reachable selection path at all when I-35 found the gap.
    const programHtml = programFieldsSectionHtml(rec);

    // --- SFLMSG tab: only for message-subfile records (Task R5) - Message
    // Record/General/Indicator stacked as accordions within one tab, same
    // "several accordions in one tab" shape the Keywords tab above already
    // uses, rather than 3 more entries in the top-level tab bar.
    const isSflMsg = WebviewClientHelpers.isSflMsgRecord(rec);
    let sflMsgPanels = null;
    if (isSflMsg) {
      sflMsgPanels = WebviewClientHelpers.sflMsgPanelsHtml(rec, expandedKeywordConditioning, model.fileKeywords);
    }

    // --- Window tab: only for records carrying WINDOW (Task R7) - Window
    // Parameters/Border Parameters stacked as accordions within one tab,
    // same shape as the SFLMSG tab above. Reuses hasWindow (already
    // computed above for the Basic tab's Window Title field) rather than
    // calling WebviewClientHelpers.isWindowRecord separately - same check.
    const rwPrefix = 'rw-' + rec.name;
    let windowPanels = null;
    if (hasWindow) {
      windowPanels = WebviewClientHelpers.windowPanelsHtml(rec.keywords, rwPrefix, expandedKeywordConditioning);
    }

    // --- Pull-down tab: only for records carrying PULLDOWN (Task R10) -
    // General (the PULLDOWN keyword's own *SLTIND/*RSTCSR sub-flags) and
    // Border Parameters (reusing R7's WDWBORDER panel) stacked as
    // accordions within one tab, same shape as the Window tab above.
    const rpdPrefix = 'rpd-' + rec.name;
    const isPulldown = WebviewClientHelpers.isPulldownRecord(rec);
    let pulldownPanels = null;
    if (isPulldown) {
      pulldownPanels = WebviewClientHelpers.pulldownPanelsHtml(rec.keywords, rpdPrefix, expandedKeywordConditioning);
    }

    // --- SFL tab: only for plain subfile records (Task R3) - not shown
    // for SFLMSG records, which get their own SFLMSG tab above covering
    // the same ground plus its own Message Record category.
    const isSfl = WebviewClientHelpers.isSflRecord(rec);
    let sflPanels = null;
    if (isSfl) {
      sflPanels = WebviewClientHelpers.sflKeywordsPanelsHtml(rec.keywords, 'sfl-' + rec.name, expandedKeywordConditioning);
    }

    // --- SFLCTL tab: only for subfile CONTROL records (Task R4) - General/
    // Indicator/Display Layout/Subfile Messages stacked as accordions
    // within one tab, same shape as the other record-type-specific tabs
    // above. General's own accordion folds in R3's Subfile Keywords
    // (SFLNXTCHG/LOGOUT/LOGINP/KEEP/CHECK) directly rather than showing a
    // separate "SFL" tab on a control record, which would be confusing.
    const sflCtlPrefix = 'sflctl-' + rec.name;
    const isSflCtl = WebviewClientHelpers.isSflCtlRecord(rec);
    const sflChoiceInfo = isSflCtl ? sflChoicePreviewInfo(rec) : null;
    let sflCtlPanels = null;
    if (isSflCtl) {
      sflCtlPanels = WebviewClientHelpers.sflCtlPanelsHtml(rec, sflCtlPrefix, expandedKeywordConditioning, model.fileKeywords);
    }

    // --- MNUBAR tab: only for menu-bar records (Task R13) - single
    // General accordion (MNUBAR itself + reused MNUBARSW/MNUCNL). Menu-Bar
    // display keywords (MNUBARDSP) already live on R1's base General tab,
    // shown for every record including this one - not duplicated here.
    const mnuBarPrefix = 'mnubar-' + rec.name;
    const isMnuBar = WebviewClientHelpers.isMnuBarRecord(rec);
    let mnuBarPanels = null;
    if (isMnuBar) {
      mnuBarPanels = WebviewClientHelpers.mnuBarPanelsHtml(rec.keywords, mnuBarPrefix, expandedKeywordConditioning, rec.fields);
    }

    const tabs = [
      { id: 'basic', label: 'Basic', content: basicHtml },
      { id: 'keywords', label: 'Keywords', content: keywordsHtml },
      { id: 'commandkeys', label: 'Cmd keys', content: commandKeysHtml },
      { id: 'structure', label: 'Structure', content: structureHtml },
      { id: 'hidden', label: 'Hidden', content: hiddenHtml },
      { id: 'program', label: 'Program', content: programHtml },
    ];
    if (isSflMsg) {
      const sflMsgHtml =
        accordionHtml('record-' + rec.name + '::sflmsg-message-record', 'Message Record', sflMsgPanels.messageRecord, true) +
        accordionHtml('record-' + rec.name + '::sflmsg-general', 'General', sflMsgPanels.general, false) +
        accordionHtml('record-' + rec.name + '::sflmsg-indicator', 'Indicator', sflMsgPanels.indicator, false);
      tabs.push({ id: 'sflmsg', label: 'SFLMSG', content: sflMsgHtml });
    }
    if (hasWindow) {
      const windowHtml =
        accordionHtml('record-' + rec.name + '::window-params', 'Window Parameters', windowPanels.windowParameters, true) +
        accordionHtml('record-' + rec.name + '::window-border', 'Border Parameters', windowPanels.borderParameters, false);
      tabs.push({ id: 'window', label: 'Window', content: windowHtml });
    }
    if (isPulldown) {
      const pulldownHtml =
        accordionHtml('record-' + rec.name + '::pulldown-general', 'General', pulldownPanels.general, true) +
        accordionHtml('record-' + rec.name + '::pulldown-border', 'Border Parameters', pulldownPanels.borderParameters, false);
      tabs.push({ id: 'pulldown', label: 'Pull-down', content: pulldownHtml });
    }
    if (isSfl) {
      const sflHtml =
        accordionHtml('record-' + rec.name + '::sfl-general', 'General', sflPanels.general, true) +
        accordionHtml('record-' + rec.name + '::sfl-indicator', 'Indicator', sflPanels.indicator, false);
      tabs.push({ id: 'sfl', label: 'SFL', content: sflHtml });
    }
    if (isSflCtl) {
      const sflCtlHtml =
        accordionHtml('record-' + rec.name + '::sflctl-general', 'General', sflCtlPanels.general, true) +
        accordionHtml('record-' + rec.name + '::sflctl-indicator', 'Indicator', sflCtlPanels.indicator, false) +
        accordionHtml('record-' + rec.name + '::sflctl-layout', 'Display Layout', sflCtlPanels.displayLayout, false) +
        accordionHtml('record-' + rec.name + '::sflctl-messages', 'Subfile Messages', sflCtlPanels.subfileMessages, false) +
        (sflChoiceInfo ? accordionHtml('record-' + rec.name + '::sflctl-choice-preview', 'Preview state (SFLCHCCTL)', WebviewClientHelpers.sflRowPreviewStateHtml(sflChoiceInfo.rows, sflCtlPrefix + '-sflchc', (row) => choiceControlValue(DspfEngine.choiceStateKey(sflChoiceInfo.record, sflChoiceInfo.field, row))), false) : '');
      tabs.push({ id: 'sflctl', label: 'SFLCTL', content: sflCtlHtml });
    }
    if (isMnuBar) {
      const mnuBarHtml = accordionHtml('record-' + rec.name + '::mnubar-general', 'General', mnuBarPanels.general, true);
      tabs.push({ id: 'mnubar', label: 'MNUBAR', content: mnuBarHtml });
    }
    html += tabsHtml(tabs, activeRecordTab);

    html += '<button id="p-record-copy" class="secondary" style="width:100%;margin-top:16px;" ' + (editable ? '' : 'disabled title="Multi-group or >3-indicator conditioning — copying this record is disabled to avoid corrupting it."') + '>Copy record</button>';
    html += '<button id="p-record-delete" class="secondary" style="width:100%;margin-top:8px;color:var(--warn);">Delete record</button>';
    propsBody.innerHTML = html;
    wireTabs(propsBody, (id) => { activeRecordTab = id; });
    wireSubTabs(propsBody, (id) => { activeRecordKwTab = id; });

    document.getElementById('p-record-rename').addEventListener('click', () => commitRecordRename(recordName));
    document.getElementById('p-record-copy').addEventListener('click', () => { if (editable) commitCopyRecord(recordName); });
    document.getElementById('p-record-delete').addEventListener('click', () => commitDeleteRecord(recordName));
    const resolveAllBtn = document.getElementById('p-resolve-all-ref');
    if (resolveAllBtn) {
      resolveAllBtn.addEventListener('click', () => {
        vscode.postMessage({ type: 'resolveAllReferencedFields', recordName: recordName });
      });
    }

    wireHiddenFieldsSection(recordName, rec);
    wireProgramFieldsSection(recordName, rec);

    // Task L13 - record-level comments. fallbackAfterLine is the record's
    // own header/keyword end line (getRecordLineRange, not
    // getFullRecordLineRange - i.e. right before the first field, same
    // spot insertField itself defaults to for a record with no fields
    // yet), only actually used when this record has NO existing comments.
    // Task L45: commitInsert now also accepts/forwards desiredLine (the
    // "Line #" input's value, turned on above) - this callback previously
    // only declared (comments, fallbackAfterLine), so wireCommentsSection's
    // own 3rd argument was silently dropped and every record-level comment
    // landed at the end regardless of what was typed in the Line # box,
    // even though that box didn't even render before the commentsListHtml
    // fix above.
    // Task L46: commitInsert now also accepts/forwards the add-row's own
    // typed text, same as desiredLine above - both call sites (this one
    // and the file-level one in renderFileProps) stayed in lockstep for
    // L45 and now do for this too.
    wireCommentsSection(
      recPrefix,
      () => {
        const freshRec = model.records.find((r) => r.name === recordName);
        return freshRec ? DspfWriter.getRecordComments(model, freshRec) : [];
      },
      DspfWriter.getRecordLineRange(rec)[1],
      (comments, fallbackAfterLine, desiredLine, text) => commitSourceChange((lines) => DspfWriter.addComment(lines, comments, fallbackAfterLine, text, desiredLine, sourceLineMax)),
      (line, text) => commitSourceChange((lines) => DspfWriter.updateComment(lines, line, text, sourceLineMax)),
      (line) => commitSourceChange((lines) => DspfWriter.deleteComment(lines, line))
    );

    propsBody.querySelectorAll('.help-entry-row').forEach((el) => {
      el.addEventListener('click', () => {
        selectedHelpSourceLine = parseInt(el.getAttribute('data-source-line'), 10);
        renderProps(recordName);
      });
    });

    propsBody.querySelectorAll('.field-order-up').forEach((el) => {
      el.addEventListener('click', () => moveField(recordName, parseInt(el.getAttribute('data-idx'), 10), -1));
    });
    propsBody.querySelectorAll('.field-order-down').forEach((el) => {
      el.addEventListener('click', () => moveField(recordName, parseInt(el.getAttribute('data-idx'), 10), 1));
    });

    // E8d: the preview position is design-time only (E3f store), so it works on a record that is not editable too.
    if (windowStartInfo && windowStartInfo.runtime.length > 0) wireWindowPreviewStart(rec, windowStartInfo);
    if (!editable) return;
    if (hasWindow) {
      document.getElementById('p-window-title-save').addEventListener('click', () => {
        commitRecordEdit(recordName, { keywords: DspfWriter.setWindowTitleText(rec.keywords, document.getElementById('p-window-title').value) });
      });
    }
    WebviewClientHelpers.wireCommandKeysSection('record', rec.keywords, (newKeywords) => commitRecordEdit(recordName, { keywords: newKeywords }), expandedKeywordConditioning, () => renderRecordProps(recordName), (name) => DspfWriter.moubtnCommandKeyConflictReason({ name }, model.fileKeywords, [rec.keywords || []]));
    WebviewClientHelpers.wireRecordKeywordsPanels(rkPrefix, () => model.records.find((r) => r.name === recordName).keywords, (newKeywords) => commitRecordEdit(recordName, { keywords: newKeywords }), expandedKeywordConditioning, () => renderRecordProps(recordName), () => model.fileKeywords);
    // Guard the raw keyword editor's own "+ Add keyword" against
    // USRDFN's whitelist, SFL's whitelist, and WINDOW's own six-keyword
    // mutex list (rec.keywords is this render's own fresh snapshot, same
    // as every other guard/panel wired in this function).
    WebviewClientHelpers.wireKeywordEditor(rec.keywords, (newKeywords) => commitRecordEdit(recordName, { keywords: newKeywords }), 'record-' + rec.name, expandedKeywordConditioning, () => renderRecordProps(recordName), (name, params) => DspfWriter.usrdfnWhitelistConflictReason(name, rec.keywords) || DspfWriter.sflWhitelistConflictReason(name, rec.keywords) || DspfWriter.windowMutexConflictReason(name, rec.keywords) || DspfWriter.mnubarWhitelistConflictReason(name, rec.keywords) || DspfWriter.messageIdMsgDataAddReason(name, params, rec.fields) || DspfWriter.sflcsrrrnAddReason(name, params, rec.fields));
    WebviewClientHelpers.wireConditionsEditor('record', rec.conditions, (newConditions) => commitRecordEdit(recordName, { conditions: newConditions }), expandedKeywordConditioning, () => renderRecordProps(recordName));
    if (isSflMsg) {
      WebviewClientHelpers.wireSflMsgPanels(() => model.records.find((r) => r.name === recordName).keywords, (newKeywords) => commitRecordEdit(recordName, { keywords: newKeywords }), expandedKeywordConditioning, () => renderRecordProps(recordName), () => model.fileKeywords);
      // Task L73: the Message Record panel's SFLMSGKEY/SFLPGMQ rename +
      // 276-byte-field inputs commit FIELD-level updates, not record
      // keywords - reuses the same commitEdit() every other field's Basic
      // tab Name input already goes through.
      WebviewClientHelpers.wireSflMsgFieldRefs(rec, (field, updates) => commitFieldUpdateKeepingSelection(field, updates));
    }
    if (hasWindow) {
      WebviewClientHelpers.wireWindowPanels(rwPrefix, () => model.records.find((r) => r.name === recordName).keywords, (newKeywords) => commitRecordEdit(recordName, { keywords: newKeywords }), expandedKeywordConditioning, () => renderRecordProps(recordName));
    }
    if (isPulldown) {
      WebviewClientHelpers.wirePulldownPanels(rpdPrefix, () => model.records.find((r) => r.name === recordName).keywords, (newKeywords) => commitRecordEdit(recordName, { keywords: newKeywords }), expandedKeywordConditioning, () => renderRecordProps(recordName));
    }
    if (isSfl) {
      WebviewClientHelpers.wireSflKeywordsPanels('sfl-' + rec.name, () => model.records.find((r) => r.name === recordName).keywords, (newKeywords) => commitRecordEdit(recordName, { keywords: newKeywords }), expandedKeywordConditioning, () => renderRecordProps(recordName), () => model.records.find((r) => r.name === recordName).fields);
    }
    if (isSflCtl) {
      WebviewClientHelpers.wireSflCtlPanels(sflCtlPrefix, () => model.records.find((r) => r.name === recordName).keywords, (newKeywords) => commitRecordEdit(recordName, { keywords: newKeywords }), expandedKeywordConditioning, () => renderRecordProps(recordName), () => model.fileKeywords, () => model.records, {
        fieldExists: (fname) => model.records.find((r) => r.name === recordName).fields.some((f) => f.nameType !== 'CONSTANT' && String(f.name).toUpperCase() === fname),
        createField: (fname, done) => commitSourceChange(
          (lines) => DspfWriter.insertField(model.records.find((r) => r.name === recordName), lines, {
            nameType: 'FIELD', name: fname, length: 5, decimalPositions: 0, dataType: 'S', usage: 'H', location: { line: null, column: null },
          }),
          done
        ),
      });
      // Task L74: SFLPGMQ is field-level even on SFLCTL (see
      // sflPgmqFieldHtml's own comment) - wired the same way L73 wired it
      // for SFLMSG, a field-level commit rather than a record-keywords one.
      WebviewClientHelpers.wireSflPgmqField(rec, sflCtlPrefix + '-sflpgmq', (field, updates) => commitFieldUpdateKeepingSelection(field, updates));
      if (sflChoiceInfo) wireSflRowPreviewState(sflChoiceInfo, sflCtlPrefix + '-sflchc');
    }
    if (isMnuBar) {
      WebviewClientHelpers.wireMnuBarPanels(mnuBarPrefix, () => model.records.find((r) => r.name === recordName).keywords, (newKeywords) => commitRecordEdit(recordName, { keywords: newKeywords }), expandedKeywordConditioning, () => renderRecordProps(recordName), () => model.fileKeywords);
    }
  }

  function renderHelpProps(recordName) {
    const rec = model.records.find((r) => r.name === recordName);
    const help = rec && rec.helpEntries.find((h) => h.sourceLine === selectedHelpSourceLine);
    if (!help) { selectedHelpSourceLine = null; renderRecordProps(recordName); return; }

    const editable = DspfWriter.isEditable(help);
    let html = '<button id="p-back" class="secondary" style="width:100%;margin-bottom:12px;">&larr; Back to record</button>';
    html += '<div class="section-label">Help entry</div>';
    if (!editable) html += '<div class="warn">Multi-group or &gt;3-indicator conditioning — editing this help entry is disabled to avoid corrupting it. Edit the source directly.</div>';
    // Task L5d-ii: the dedicated "Application help" fields
    // (HLPPNLGRP/HLPEXCLD/HLPBDY/HLPARA) live here now, against this HELP
    // entry's OWN keywords - not the record's - since that's the actual
    // DDS structure (see WebviewClientHelpers.applicationHelpFieldsHtml's
    // own doc comment). The raw keyword editor below still covers
    // anything else an H specification might carry.
    if (editable) html += WebviewClientHelpers.applicationHelpFieldsHtml(help.keywords, 'help-' + help.sourceLine, expandedKeywordConditioning);
    html += accordionHtml('help-' + help.sourceLine + '::raw', 'Advanced / raw keywords', WebviewClientHelpers.keywordEditorHtml(help.keywords, 'help-' + help.sourceLine, expandedKeywordConditioning), false);
    propsBody.innerHTML = html;

    document.getElementById('p-back').addEventListener('click', () => { selectedHelpSourceLine = null; renderProps(recordName); });
    if (!editable) return;
    WebviewClientHelpers.wireApplicationHelpFields('help-' + help.sourceLine, () => model.records.find((r) => r.name === recordName).helpEntries.find((h) => h.sourceLine === selectedHelpSourceLine).keywords, (newKeywords) => commitHelpEdit(recordName, help, { keywords: newKeywords }), expandedKeywordConditioning, () => renderHelpProps(recordName), () => model, help.sourceLine);
    WebviewClientHelpers.wireKeywordEditor(help.keywords, (newKeywords) => commitHelpEdit(recordName, help, { keywords: newKeywords }), 'help-' + help.sourceLine, expandedKeywordConditioning, () => renderHelpProps(recordName));
  }

  // Shared commit skeleton for every DDS source edit made from this webview:
  // split into lines, let transform() produce the new lines from a DspfWriter
  // call, join/reparse, tell the extension host, then let afterReparse() (if
  // given) update local selection/UI state using the FRESH model before the
  // final render(). Previously four separate functions
  // (commitDelete/commitEdit/commitRecordEdit/commitHelpEdit) each
  // duplicated this exact split/transform/reparse/post/render skeleton,
  // differing only in which DspfWriter call they made and how they picked
  // what to reselect afterward - this is that skeleton, written once.
  // transform() returning null/undefined is treated as "nothing to do"
  // (e.g. the record wasn't found) - no message is posted, no re-render.
  // Task P12: SFLEND(*SCRBAR) reserves the scroll-bar columns of every
  // subfile line - no subfile field may use them or span more than one line
  // (DDS Reference, SFLEND). One post-edit check on the RESULTING source,
  // shared by every path that writes it (single edits, record edits, group
  // move/align, multi-field keyword edits, paste), so no entry point is
  // missed. Diff-based against the current model: only a collision this edit
  // introduces blocks. Returns true (after alerting) when the edit is blocked.
  function scrbarGuardBlocks(newLines) {
    let candidate;
    try { candidate = parseSource(newLines.join('\\n')); } catch (e) { return false; }
    const reason = DspfWriter.scrbarReservedNewConflictReason(model, candidate);
    if (!reason) return false;
    window.alert(reason);
    return true;
  }

  // The alt keys' (ALTHELP / ALTPAGEDWN / ALTPAGEUP) file-wide command-key
  // exclusions, checked on every committed edit - same shape and reasoning
  // as scrbarGuardBlocks above. Returns true (after alerting) when the edit
  // would introduce a clash.
  function keyClaimGuardBlocks(newLines) {
    let candidate;
    try { candidate = parseSource(newLines.join('\\n')); } catch (e) { return false; }
    const reason = DspfWriter.altKeyFileExclusionNewConflictReason(model, candidate);
    if (!reason) return false;
    window.alert(reason);
    return true;
  }

  // Record-level dependencies, checked on every committed edit (same shape as keyClaimGuardBlocks
  // above): RMVWDW / USRRSTDSP need a WINDOW on the same record; SFLCSRRRN / SFLDLT / SFLINZ need
  // an SFLCTL; SFLDLT takes option indicators, not display size names; DATE / TIME / USER /
  // SYSNAME only on an unnamed constant, no parameters on TIME / USER / SYSNAME / NOCCSID, DATE's
  // parameters valid. SFLRNA needs SFLINZ and is not for a message subfile, SFLINZ on a message
  // subfile needs SFLPGMQ, SFLMODE's field and SFLMSGRCD's line / predefined fields are valid.
  // field selection excludes SFLDROP / SFLFOLD / SFLINZ / SFLLIN / SFLRCDNBR / SFLRNA / SFLROLVAL
  // on the control record, SFLFOLD is refused when SFLSIZ equals SFLPAG, SFLDROP and SFLFOLD share
  // one key. ERASE / ERASEINP / MDTOFF / PROTECT need OVERLAY, PUTOVR is not with PUTRETAIN, ERASE
  // names at most 20 record formats, CSRLOC and FRCDTA once per record format. GETRETAIN needs a
  // bare UNLOCK, RTNDTA is not with UNLOCK, INZINP needs PUTOVR / OVERLAY / ERASEINP(*ALL).
  // HLPFULL / HLPSCHIDX need HLPPNLGRP, HLPSCHIDX not with HLPSHELF, USRDSPMGT not with its eight
  // forbidden keywords, HLPRCD needs a record format name, PASSRCD must name an existing record
  // format. HELP with a response indicator excludes H specifications and HLPRCD / HLPPNLGRP /
  // HLPDOC / HLPRTN anywhere in the file; those need a HELP with no response indicator. REFFLD /
  // DLTCHK / DLTEDT need R in position 29, ALIAS differs from every other alias and field name,
  // HLPID is a constant-field number 1-999 unique in the record. the other five subfile-control
  // keywords also need an SFLCTL, and SFLCLR / SFLDSP / SFLDSPCTL / SFLINZ take no display size
  // names. Returns true (after alerting) when the edit would break one - whether by adding the
  // dependent keyword or by removing what it depends on.
  function windowDependencyGuardBlocks(newLines) {
    let candidate;
    try { candidate = parseSource(newLines.join('\\n')); } catch (e) { return false; }
    const reason = DspfWriter.windowDependencyNewConflictReason(model, candidate) ||
      DspfWriter.sflctlDependencyNewConflictReason(model, candidate) ||
      DspfWriter.subfileKeywordNewConflictReason(model, candidate) ||
      DspfWriter.subfileFoldDropNewConflictReason(model, candidate) ||
      DspfWriter.outputControlNewConflictReason(model, candidate) ||
      DspfWriter.multiLevelEligibilityNewConflictReason(model, candidate) ||
      DspfWriter.referenceFieldNewConflictReason(model, candidate) ||
      DspfWriter.choiceMenuBarNewConflictReason(model, candidate) ||
      DspfWriter.windowHelpMenuNewConflictReason(model, candidate) ||
      DspfWriter.initRetainReturnNewConflictReason(model, candidate) ||
      DspfWriter.fileLevelDisplayNewConflictReason(model, candidate) ||
      DspfWriter.commandFunctionParameterNewConflictReason(model, candidate) ||
      DspfWriter.retKeyNewConflictReason(model, candidate) ||
      DspfWriter.menuBarRecordRequiredNewConflictReason(model, candidate) ||
      DspfWriter.fileHelpNewConflictReason(model, candidate) ||
      DspfWriter.helpSpecNewConflictReason(model, candidate) ||
      DspfWriter.helpKeywordRelationNewConflictReason(model, candidate) ||
      DspfWriter.fieldKindNewConflictReason(model, candidate) ||
      DspfWriter.commandFunctionPairingNewConflictReason(model, candidate) ||
      DspfWriter.commandKeyNumberNewConflictReason(model, candidate) ||
      DspfWriter.commandKeyRangeNewConflictReason(model, candidate) ||
      DspfWriter.optionIndicatorRequiredNewConflictReason(model, candidate) ||
      DspfWriter.systemValueKeywordNewConflictReason(model, candidate);
    if (!reason) return false;
    window.alert(reason);
    return true;
  }

  // E11g1: no DDS edit may touch SFGR text. Every function that writes the source through dspfWriter.js asks this first.
  // The note in the left panel flashes so the person sees why nothing happened.
  function sfgrReadOnlyBlocks() {
    if (sourceKind !== 'sfgr') return false;
    const note = document.getElementById('sfgrNote');
    if (note) { note.classList.add('flash'); setTimeout(() => note.classList.remove('flash'), 1500); }
    return true;
  }
  if (sourceKind === 'sfgr') {
    const title = document.getElementById('designerTitle');
    if (title) title.textContent = 'IBM i \u00b7 DSPF36';
    ['compileDspfBtn', 'toolbarCompileBtn'].forEach((id) => {
      const btn = document.getElementById(id);
      if (btn) btn.textContent = 'Compile Display File (CRTS36DSPF)';
    });
  }

  function commitSourceChange(transform, afterReparse) {
    if (sfgrReadOnlyBlocks()) return;
    try {
      const lines = sourceText.split(/\\r\\n|\\r|\\n/);
      let newLines = transform(lines);
      if (!newLines) return;
      if (scrbarGuardBlocks(newLines)) { render(); return; }
      if (keyClaimGuardBlocks(newLines)) { render(); return; }
      if (windowDependencyGuardBlocks(newLines)) { render(); return; }
      // Task L38 - a single post-processing step over every edit's own
      // (before, after) line-array pair, rather than threading tracking
      // options through each individual DspfWriter call above - see
      // applyModificationTracking's own doc comment in dspfWriter.js for
      // why a plain prefix/suffix trim is enough here.
      newLines = DspfWriter.applyModificationTracking(lines, newLines, { enabled: modTrackingEnabled, tag: modTrackingTag, position: modTrackingPosition });
      sourceText = newLines.join('\\n');
      model = parseSource(sourceText);
      activePulldown = null;
      suppressNextExternalUpdate = true;
      vscode.postMessage({ type: 'applyEdit', text: sourceText });
      if (afterReparse) afterReparse();
      render();
    } catch (err) {
      vscode.postMessage({ type: 'error', message: err.message });
    }
  }

  // Generic blocking confirmation dialog: a small modal overlay appended to
  // <body>, used before an action whose effects the DDS model can't verify
  // are actually safe (see commitDelete / Task L2 in
  // docs/sda-reference/LIMITATIONS-PLAN.md). A plain window.confirm() would
  // block the whole webview process and doesn't match this app's theme, so
  // this is a DOM-built equivalent instead. Removes any dialog already open
  // first (last one wins) rather than stacking them. Clicking the backdrop
  // or Cancel dismisses without calling onConfirm; only the confirm button
  // does. was copy-pasted verbatim into buildMenuWebviewTemplate.js's own
  // inline script too - now the one shared implementation lives in
  // WebviewClientHelpers.showConfirmDialog (bare global, same load-order
  // idiom as DspfEngine/DspfWriter elsewhere in this template).
  function showConfirmDialog(title, bodyText, confirmLabel, onConfirm) {
    return WebviewClientHelpers.showConfirmDialog(title, bodyText, confirmLabel, onConfirm);
  }

  // Task L2 (docs/sda-reference/LIMITATIONS-PLAN.md): a field with likely
  // references elsewhere in the source (the same advisory
  // findLikelyNameReferences scan rename already falls back on) is no
  // longer deleted immediately with only a passive post-hoc warning toast -
  // it's blocked on an actionable confirmation FIRST, naming exactly which
  // lines look affected, so the person can back out before losing the field
  // rather than discovering the problem after the fact. There's still no
  // auto-fix target to rewrite those references TO (same reasoning rename
  // itself documents), so confirming still leaves them dangling - the
  // dialog says so up front. A field with NO detected references (the
  // common case) deletes immediately, exactly as before - this doesn't add
  // a click to the common path. Only runs for a genuinely named field
  // (REFFLD and similar keywords reference fields by name); a bare,
  // unnamed constant has nothing to search for and always deletes
  // immediately too.
  function commitDelete(field) {
    const references = field.name
      ? WebviewClientHelpers.findLikelyNameReferences(sourceText, field.name, DspfWriter.getFieldLineRange(field))
      : [];
    if (references.length > 0) {
      showConfirmDialog(
        'Delete "' + field.name + '"?',
        'Line(s) ' + references.join(', ') + ' in this source look like they might still reference "' + field.name +
          '" (e.g. REFFLD) - deleting a field never rewrites other keywords that reference it, so those references ' +
          'will be left dangling. Delete anyway?',
        'Delete anyway',
        () => performFieldDelete(field)
      );
      return;
    }
    performFieldDelete(field);
  }

  function performFieldDelete(field) {
    commitSourceChange(
      (lines) => DspfWriter.deleteField(field, lines),
      () => { clearSelection(); }
    );
  }

  // Task L10: multi-field delete - same reference-check-then-confirm flow
  // commitDelete uses for one field, just checked/reported across every
  // selected field at once (one combined dialog naming every affected
  // field, rather than one dialog per field) and committed via
  // DspfWriter.deleteFields (already existed before this task - see its own
  // doc comment for why a delete, unlike copy/paste, can safely compute
  // every field's line range up front and remove them bottom-to-top in one
  // pass, with no reparse loop needed).
  function commitDeleteSelection() {
    const selected = getSelectedFields();
    if (selected.length === 0) return;
    if (selected.length === 1) { commitDelete(selected[0].field); return; }
    const fields = selected.map((s) => s.field);
    const refPairs = fields
      .filter((f) => f.name)
      .map((f) => ({ name: f.name, lines: WebviewClientHelpers.findLikelyNameReferences(sourceText, f.name, DspfWriter.getFieldLineRange(f)) }))
      .filter((r) => r.lines.length > 0);
    const doDelete = () => {
      commitSourceChange(
        (lines) => DspfWriter.deleteFields(fields, lines),
        () => { clearSelection(); }
      );
    };
    if (refPairs.length > 0) {
      const detail = refPairs.map((r) => '"' + r.name + '" (line(s) ' + r.lines.join(', ') + ')').join('; ');
      showConfirmDialog(
        'Delete ' + fields.length + ' selected fields?',
        'Some of these look like they might still be referenced elsewhere in this source (e.g. REFFLD) - deleting never ' +
          'rewrites other keywords that reference a field, so those references will be left dangling: ' + detail + '. Delete anyway?',
        'Delete anyway',
        doDelete
      );
      return;
    }
    doDelete();
  }

  // Task L10: inserts a SNAPSHOT of one or more fields/constants into
  // 'recordName', each shifted by the SAME uniform delta (default: one row
  // below its own original line, same column) - a uniform delta is what
  // keeps a pasted/duplicated BLOCK looking like the block it was copied
  // from (every field's position relative to its neighbors is preserved),
  // rather than every field independently landing "one row below itself"
  // and piling up on the same spot. Generalizes copyField's own
  // single-field "one row below, same column" default to N fields.
  //
  // Uses a per-field reparse loop, same as commitGroupEdit's own doc
  // comment explains: insertField's placement rule ("append after the
  // record's current last field") depends on the LIVE document state, so a
  // batch of inserts genuinely needs to re-parse between each one - unlike
  // deleteFields' up-front bottom-to-top pass, which works precisely
  // because a delete's line ranges are already fully known before anything
  // is removed. Appending always happens strictly AFTER every field
  // inserted so far (insertField never inserts above existing content), so
  // each newly-inserted field's own sourceLine stays valid against every
  // later iteration's reparsed model, and is still valid once the whole
  // loop (and this function) finishes - callers can trust the returned
  // sourceLine list against 'model'/'sourceText' as they stand afterward.
  //
  // Returns the array of new fields' sourceLine (same order as
  // 'fieldSnapshots', skipping any that failed to insert), so the caller
  // can select them.
  function pasteFieldsBlock(recordName, fieldSnapshots, deltaLine, deltaColumn) {
    deltaLine = deltaLine != null ? deltaLine : 1;
    deltaColumn = deltaColumn != null ? deltaColumn : 0;
    let lines = sourceText.split(/\\r\\n|\\r|\\n/);
    let currentModel = model;
    const insertedSourceLines = [];
    fieldSnapshots.forEach((f) => {
      const rec = currentModel.records.find((r) => r.name === recordName);
      if (!rec) return;
      const options = {};
      if (f.location && f.location.line != null && f.location.column != null) {
        options.location = { line: f.location.line + deltaLine, column: f.location.column + deltaColumn };
      }
      lines = DspfWriter.copyField(rec, lines, f, options);
      currentModel = parseSource(lines.join('\\n'));
      const freshRec = currentModel.records.find((r) => r.name === recordName);
      const newField = freshRec && freshRec.fields[freshRec.fields.length - 1];
      if (newField) insertedSourceLines.push(newField.sourceLine);
    });
    if (scrbarGuardBlocks(lines)) return [];
    sourceText = lines.join('\\n');
    model = currentModel;
    return insertedSourceLines;
  }

  // Task L10: Ctrl+D over a multi-select - duplicates every selected
  // field/constant together, in the SAME record, as one block (see
  // pasteFieldsBlock's own doc comment), then selects the whole new block -
  // same "land somewhere sensible, then drag it into place" spirit
  // commitCopy's own doc comment already sets for a single field.
  // Task L44: single-field Ctrl+D now reuses the SAME click-to-place flow
  // the "Copy" button in the field props panel already has
  // (beginCopyPlacement, defined above) instead of silently landing the
  // copy one row below with no way to choose where it actually goes -
  // this is what commitCopy (removed) used to do unconditionally.
  // Multi-select Ctrl+D (2+ fields at once) keeps its own uniform-delta
  // block-duplicate behavior below unchanged - there is no equivalent
  // "click to place a whole block" UI today (the Copy button, and so
  // this shortcut's own single-field case, only ever place ONE field).
  function commitCopySelection(recordName) {
    if (sfgrReadOnlyBlocks()) return;
    const selected = getSelectedFields().filter((s) => s.record.name === recordName);
    if (selected.length === 0) return;
    if (selected.length === 1) { beginCopyPlacement(recordName, selected[0].field); return; }
    try {
      const snapshots = selected.map((s) => JSON.parse(JSON.stringify(s.field)));
      const inserted = pasteFieldsBlock(recordName, snapshots);
      selectedKeys = inserted.map((sl) => ({ sourceLine: sl }));
      selectedKey = selectedKeys.length ? selectedKeys[selectedKeys.length - 1] : null;
      activePulldown = null;
      suppressNextExternalUpdate = true;
      vscode.postMessage({ type: 'applyEdit', text: sourceText });
      render();
    } catch (err) {
      vscode.postMessage({ type: 'error', message: err.message });
    }
  }

  // Arrow-key nudge: moves the selected field/constant by one grid cell per
  // press (Shift held = 5, a coarser "page" step for covering distance
  // quickly - the same 1-vs-bigger-step convention most design tools use for
  // keyboard nudging), committed the exact same way a drag's mouseup is -
  // commitEdit with an absolute { line, column } - so it's undo/redo-
  // equivalent to dragging that same distance. Clamped to a 1-based minimum,
  // same clamp startDrag's own onMove applies while the mouse is moving.
  // Task L10: when more than one field is selected, nudges the WHOLE
  // selection together by the same delta via commitGroupEdit (the exact
  // same "move N fields by one delta, one batched source edit" machinery
  // the multi-select group-drag mousedown handler above already uses) -
  // single-selection nudging keeps its original single-field path
  // unchanged, including its own relative-offset-column fallback (a
  // multi-field nudge always has an absolute baseline per field already,
  // via commitGroupEdit's own column fallback, so that fallback doesn't
  // need to be threaded through here too).
  /**
   * Task L39/L40 (arrow-key nudge variant): same two boundary rules as
   * computeDragBounds, but expressed in SOURCE coordinates instead of
   * absolute render coordinates - nudgeSelected moves fields by editing
   * field.location directly (via commitEdit/commitGroupEdit), it never
   * touches the DOM's rendered grid position the way startDrag does.
   *
   * Real DDS addresses a field inside a WINDOW relative to the window's
   * OWN origin (source line 1/col 1 IS the window's own top-left corner -
   * see startDrag's own comment on why it falls back to the rendered
   * column when a field's absolute source column isn't known), so the
   * window-interior bounds here are just the window's own height/width,
   * not lastScreen.window's absolute line/col at all: source line
   * 2..height-1, source column 2..width-1 - one cell in from the
   * always-reserved border ring on every side (default period/colon chars
   * even with no WDWBORDER - L29/L32).
   *
   * SFL/SFLCTL's own forbidden lines are compared with NO offset added
   * (unlike computeDragBounds' own lineOffset adjustment) - both halves of
   * a pair already declare their own fields in the SAME frame (window-
   * relative if a window's involved, absolute otherwise), so their raw
   * location.line values are already directly comparable here.
   */
  function computeNudgeBounds(recordName, footprintLength, footprintHeight) {
    let minCol = 1, maxCol = Infinity, minLine = 1, maxLine = Infinity;
    const windowBox = lastScreen && lastScreen.window;
    if (windowBox) {
      minCol = 2;
      maxCol = windowBox.width - 1 - (footprintLength - 1);
      minLine = 2;
      maxLine = windowBox.height - 1 - (footprintHeight - 1);
      if (maxCol < minCol) maxCol = minCol;
      if (maxLine < minLine) maxLine = minLine;
    }
    let sflForbidden = null;
    const pairing = DspfEngine.findSflPairing(model, recordName);
    if (pairing && pairing.sflRecord && pairing.sflCtlRecord) {
      const isCtl = pairing.sflCtlRecord.name === recordName;
      const otherRecord = isCtl ? pairing.sflRecord : pairing.sflCtlRecord;
      const lines = otherRecord.fields
        .filter((f) => f.location && f.location.line != null)
        .map((f) => f.location.line);
      if (lines.length > 0) {
        sflForbidden = { min: Math.min.apply(null, lines), max: Math.max.apply(null, lines) };
      }
    }
    return { minCol, maxCol, minLine, maxLine, sflForbidden };
  }

  function nudgeSelected(deltaLine, deltaColumn) {
    const selected = getSelectedFields();
    if (selected.length === 0) return;
    if (sourceKind === 'sfgr') {
      // E11h3: the selection (one format's fields and constants) moves as one block
      const recName = selected[0].record.name;
      const same = selected.filter((x) => x.record.name === recName).map((x) => x.field);
      const recNow = model.records.find((r) => r.name === recName);
      const d = recNow ? sfgrClampDelta(recNow, same, deltaLine, deltaColumn) : null;
      if (d && (d.line || d.column)) sfgrMoveEntries(same, d.line, d.column);
      return;
    }
    if (selected.length > 1) {
      const recordName = selected[0].record.name;
      const sameRecord = selected.filter((s) => s.record.name === recordName);
      const fields = sameRecord.map((s) => s.field);
      // Group footprint bounding box in SOURCE coordinates - same
      // unset/relative-column fallback identityOf's own doc comment uses,
      // since a bound needs a concrete number to clamp against.
      const lines = fields.map((f) => (f.location.line != null ? f.location.line : 1));
      const cols = fields.map((f) => (f.location.column != null ? f.location.column : 1));
      const minGroupLine = Math.min.apply(null, lines);
      const maxGroupLine = Math.max.apply(null, lines);
      const minGroupCol = Math.min.apply(null, cols);
      const maxGroupCol = Math.max.apply(null, cols.map((c, i) => c + (fields[i].length || 1) - 1));
      const bounds = computeNudgeBounds(recordName, maxGroupCol - minGroupCol + 1, maxGroupLine - minGroupLine + 1);
      let clampedDeltaLine = Math.min(bounds.maxLine - minGroupLine, Math.max(bounds.minLine - minGroupLine, deltaLine));
      const clampedDeltaColumn = Math.min(bounds.maxCol - minGroupCol, Math.max(bounds.minCol - minGroupCol, deltaColumn));
      if (bounds.sflForbidden) {
        const occTop = minGroupLine + clampedDeltaLine, occBottom = maxGroupLine + clampedDeltaLine;
        if (occTop <= bounds.sflForbidden.max && occBottom >= bounds.sflForbidden.min) clampedDeltaLine = 0;
      }
      if (clampedDeltaLine === 0 && clampedDeltaColumn === 0) return;
      commitGroupEdit(recordName, fields, clampedDeltaLine, clampedDeltaColumn);
      return;
    }
    const { record, field } = selected[0];
    const selectedEl = document.querySelector('.selected[data-render-column]');
    const origSourceLine = field.location.line != null ? field.location.line : 1;
    // Same fallback commitEdit's own drag counterpart (startDrag) uses: an
    // absolute column isn't always known (a field placed at a
    // relative-offset column inside a window - see the comment near
    // startDrag), so fall back to the rendered column actually on screen.
    const fallbackColumn = selectedEl ? parseInt(selectedEl.getAttribute('data-render-column'), 10) : 1;
    const origSourceColumn = field.location.column != null ? field.location.column : fallbackColumn;
    const renderLength = (selectedEl && parseInt(selectedEl.getAttribute('data-length'), 10)) || field.length || 1;
    const renderHeight = (selectedEl && parseInt(selectedEl.getAttribute('data-height'), 10)) || 1;
    const bounds = computeNudgeBounds(record.name, renderLength, renderHeight);
    let newLine = Math.min(bounds.maxLine, Math.max(bounds.minLine, origSourceLine + deltaLine));
    const newColumn = Math.min(bounds.maxCol, Math.max(bounds.minCol, origSourceColumn + deltaColumn));
    if (bounds.sflForbidden) {
      const occTop = newLine, occBottom = newLine + renderHeight - 1;
      if (occTop <= bounds.sflForbidden.max && occBottom >= bounds.sflForbidden.min) newLine = origSourceLine;
    }
    if (newLine === origSourceLine && newColumn === origSourceColumn) return;
    commitEdit(record.name, field, { line: newLine, column: newColumn });
  }

  // Cut: same reference-check-then-confirm flow commitDelete already uses
  // (deleting a field never rewrites other keywords that reference it by
  // name, so that's still worth flagging before removing it). The
  // clipboard snapshot is only taken right before the field ACTUALLY gets
  // deleted (either path below) - not up front - so cancelling the
  // confirmation dialog leaves the clipboard untouched instead of loading
  // it with something that was never actually cut.
  function commitCut(recordName, field) {
    const references = field.name
      ? WebviewClientHelpers.findLikelyNameReferences(sourceText, field.name, DspfWriter.getFieldLineRange(field))
      : [];
    const doCut = () => {
      clipboardField = { recordName, fields: [JSON.parse(JSON.stringify(field))] };
      performFieldDelete(field);
    };
    if (references.length > 0) {
      showConfirmDialog(
        'Delete "' + field.name + '"?',
        'Line(s) ' + references.join(', ') + ' in this source look like they might still reference "' + field.name +
          '" (e.g. REFFLD) - deleting a field never rewrites other keywords that reference it, so those references ' +
          'will be left dangling. Cut anyway?',
        'Cut anyway',
        doCut
      );
      return;
    }
    doCut();
  }

  // Task L10: multi-field cut - same "snapshot into the clipboard right
  // before it actually gets deleted" ordering as single-field commitCut,
  // built on the same combined-confirmation multi-delete
  // commitDeleteSelection uses (see its own doc comment) so a multi-cut
  // that finds likely references gets ONE dialog naming every affected
  // field, not one per field.
  function commitCutSelection() {
    const selected = getSelectedFields();
    if (selected.length === 0) return;
    if (selected.length === 1) { commitCut(selected[0].record.name, selected[0].field); return; }
    const recordName = selected[0].record.name;
    const fields = selected.filter((s) => s.record.name === recordName).map((s) => s.field);
    const refPairs = fields
      .filter((f) => f.name)
      .map((f) => ({ name: f.name, lines: WebviewClientHelpers.findLikelyNameReferences(sourceText, f.name, DspfWriter.getFieldLineRange(f)) }))
      .filter((r) => r.lines.length > 0);
    const doCut = () => {
      clipboardField = { recordName, fields: fields.map((f) => JSON.parse(JSON.stringify(f))) };
      commitSourceChange(
        (lines) => DspfWriter.deleteFields(fields, lines),
        () => { clearSelection(); }
      );
    };
    if (refPairs.length > 0) {
      const detail = refPairs.map((r) => '"' + r.name + '" (line(s) ' + r.lines.join(', ') + ')').join('; ');
      showConfirmDialog(
        'Delete ' + fields.length + ' selected fields?',
        'Some of these look like they might still be referenced elsewhere in this source (e.g. REFFLD) - deleting never ' +
          'rewrites other keywords that reference a field, so those references will be left dangling: ' + detail + '. Cut anyway?',
        'Cut anyway',
        doCut
      );
      return;
    }
    doCut();
  }

  // Copy: snapshots the field into the in-memory clipboard without
  // touching the source - see clipboardField's own doc comment above for
  // why this is a plain-data snapshot rather than a live model reference.
  // Task L10: clipboardField now always holds a 'fields' ARRAY (even for a
  // single field) so commitPaste has one path to handle regardless of how
  // many fields were copied/cut - see clipboardField's own updated doc
  // comment above 'let clipboardField'.
  function commitClipboardCopy(recordName, field) {
    clipboardField = { recordName, fields: [JSON.parse(JSON.stringify(field))] };
  }

  // Task L10: multi-field copy (Ctrl+C) - snapshots every selected field
  // (scoped to one record - a block select never spans records) into the
  // clipboard together, so a subsequent Paste inserts the whole block at
  // once via pasteFieldsBlock, not one field at a time.
  function commitClipboardCopySelection() {
    const selected = getSelectedFields();
    if (selected.length === 0) return;
    if (selected.length === 1) { commitClipboardCopy(selected[0].record.name, selected[0].field); return; }
    const recordName = selected[0].record.name;
    const fields = selected.filter((s) => s.record.name === recordName).map((s) => s.field);
    clipboardField = { recordName, fields: fields.map((f) => JSON.parse(JSON.stringify(f))) };
  }

  // Paste: inserts the clipboard snapshot into whichever record is
  // CURRENTLY being viewed (recordSelect.value) - which may be a different
  // record than the one it was copied/cut from, unlike Ctrl+D's own
  // always-same-record duplicate. A single-field clipboard (Task L44) now
  // goes through the SAME click-to-place flow as the Copy button and
  // single-field Ctrl+D (beginCopyPlacement), instead of landing
  // immediately - renderCopyPlacementProps' own "targetRec" is already
  // whichever record the click happened over, exactly this cross-record
  // case. A multi-field clipboard still uses pasteFieldsBlock (Task L10 -
  // see its own doc comment) and its uniform-delta immediate placement -
  // same "no equivalent block placement UI today" scoping commitCopySelection
  // documents above (Task L44) - for a cross-record multi-paste it's
  // simply every field's own original position shifted down one row,
  // since there's no "one row below itself" to speak of in a different
  // record. copyField's own nextAvailableFieldName call handles a name
  // collision with the target record automatically - note it ALWAYS
  // assigns a fresh suffixed name (see its own doc comment), never
  // reusing the original exactly even if it's free again (e.g. after a
  // Cut immediately followed by a Paste back into the same record) - same
  // behavior every other copyField caller already has, so Paste doesn't
  // special-case it.
  function commitPaste() {
    if (sfgrReadOnlyBlocks()) return;
    if (!clipboardField || !clipboardField.fields || clipboardField.fields.length === 0) return;
    const recordName = recordSelect.value || (model.records[0] && model.records[0].name);
    const rec = model.records.find((r) => r.name === recordName);
    if (!rec) return;
    if (clipboardField.fields.length === 1) { beginCopyPlacement(recordName, clipboardField.fields[0]); return; }
    try {
      const inserted = pasteFieldsBlock(recordName, clipboardField.fields);
      selectedKeys = inserted.map((sl) => ({ sourceLine: sl }));
      selectedKey = selectedKeys.length ? selectedKeys[selectedKeys.length - 1] : null;
      selectedHelpSourceLine = null;
      showFileProps = false;
      activePulldown = null;
      suppressNextExternalUpdate = true;
      vscode.postMessage({ type: 'applyEdit', text: sourceText });
      render();
    } catch (err) {
      vscode.postMessage({ type: 'error', message: err.message });
    }
  }

  function commitEdit(recordName, field, updates) {
    // DUP cannot be specified on a floating-point field (DDS Reference).
    // Same choke point as the keyword backstops below, but kept OUTSIDE
    // their updates.keywords block because one of the two directions is a
    // data type change (the Basic tab) that carries no keywords at all.
    // Blocks an edit that would INTRODUCE the violation - adding DUP to an F
    // field (Input keywords checkbox, raw keyword editor) or changing a DUP
    // field to data type F; a field that was already floating-point with DUP
    // is not re-reported. render() puts the panel back to the model's real
    // state.
    const dupFloatReason = DspfWriter.dupFloatNewConflictReason(field, updates);
    if (dupFloatReason) {
      window.alert(dupFloatReason);
      render();
      return;
    }
    // BLKFOLD cannot be specified on a floating-point field (DDS
    // Reference) - same shape and same reasoning as the DUP check just
    // above.
    const blkfoldFloatReason = DspfWriter.blkfoldFloatNewConflictReason(field, updates);
    if (blkfoldFloatReason) {
      window.alert(blkfoldFloatReason);
      render();
      return;
    }
    // RANGE/COMP/VALUES/CHECK(AB) cannot be specified on a
    // floating-point field (DDS Reference) - same shape and same
    // reasoning as the DUP/BLKFOLD checks just above.
    const rangeFloatReason = DspfWriter.rangeFloatNewConflictReason(field, updates);
    if (rangeFloatReason) {
      window.alert(rangeFloatReason);
      render();
      return;
    }
    const compFloatReason = DspfWriter.compFloatNewConflictReason(field, updates);
    if (compFloatReason) {
      window.alert(compFloatReason);
      render();
      return;
    }
    const valuesFloatReason = DspfWriter.valuesFloatNewConflictReason(field, updates);
    if (valuesFloatReason) {
      window.alert(valuesFloatReason);
      render();
      return;
    }
    const checkAbFloatReason = DspfWriter.checkAbFloatIncompatibleNewConflictReason(field, updates);
    if (checkAbFloatReason) {
      window.alert(checkAbFloatReason);
      render();
      return;
    }
    // DFT/DFTVAL/EDTCDE/EDTWRD on a floating-point field.
    const dftFloatReason = DspfWriter.dftGroupFloatNewConflictReason(field, updates);
    if (dftFloatReason) {
      window.alert(dftFloatReason);
      render();
      return;
    }
    // SFLMSGKEY's own section says option indicators are "not valid for this
    // keyword or with the associated field" - the field half. Blocks an edit
    // that would leave a field carrying SFLMSGKEY with option indicators it
    // did not have: indicators added to the field's own Conditioning editor,
    // or SFLMSGKEY (raw editor) added to a conditioned field. Outside the
    // updates.keywords block below because the first direction carries no
    // keywords at all.
    const sflmsgkeyFieldReason = DspfWriter.sflmsgkeyFieldNewConflictReason(field, updates);
    if (sflmsgkeyFieldReason) {
      window.alert(sflmsgkeyFieldReason);
      render();
      return;
    }
    // Reverse-direction WRDWRAP guard, ONE choke point for every
    // field-level panel that writes keywords (CHECK Keying/Validity codes,
    // CHGINPDFT, DUP, DSPATR OID/SP, FLTFIXDEC, IGCALTTYP, the raw editor -
    // AUTO(RAZ/RAB) has no panel of its own and is only reachable via the
    // raw editor). Blocks an edit that would INTRODUCE one of WRDWRAP's own
    // conflicting keywords onto a field that already carries WRDWRAP;
    // render() puts the panel back to the model's real state. Task I-64
    // reuses this exact same choke point for PSHBTNFLD's own closed
    // whitelist, right below.
    if (updates && updates.keywords) {
      const wrdwrapReason = DspfWriter.wrdwrapNewConflictReason(field.keywords, updates.keywords);
      if (wrdwrapReason) {
        window.alert(wrdwrapReason);
        render();
        return;
      }
      // Same choke point, same shape, for PSHBTNFLD's own closed
      // whitelist - covers every field-level panel that writes keywords
      // (Color & attributes, Keying options, Edit code/word, validity
      // checks, Reference, date/time, the General keyword rows, CHECK,
      // CHGINPDFT, DUP, DSPATR, etc.), none of which previously had any
      // PSHBTNFLD guard at all (only the raw keyword editor and the
      // Choice Selection Type editor did, from I-57).
      const pshbtnfldReason = DspfWriter.pshbtnfldNewConflictReason(field.keywords, updates.keywords);
      if (pshbtnfldReason) {
        window.alert(pshbtnfldReason);
        render();
        return;
      }
      // The removal direction of the same pairing - removing PSHBTNFLD
      // while a PSHBTNCHC stays, or the last PSHBTNCHC while PSHBTNFLD
      // stays (I-57/I-64 above only check what an edit ADDS).
      const pshbtnfldRemovalReason = DspfWriter.pshbtnfldRemovalConflictReason(field.keywords, updates.keywords);
      if (pshbtnfldRemovalReason) {
        window.alert(pshbtnfldRemovalReason);
        render();
        return;
      }
      // Same choke point again, for IGCALTTYP's own mutual- exclusion list
      // (AUTO(RAZ), BLKFOLD, CHECK(M10 M11 M10F M11F RL RZ VN VNE), CMP,
      // COMP, DUP, RANGE, VALUES), both directions - introducing IGCALTTYP on
      // a field that carries one of them, or one of them onto a field that
      // carries IGCALTTYP. Covers every panel that writes keywords without
      // wiring each one. also IGCALTTYP's eligibility (usage B only, keyboard
      // shift A/N/X/W/I, not a constant) for an edit that INTRODUCES it,
      // judged on the field's kind as it will be AFTER the edit.
      const igcalttypReason = DspfWriter.igcalttypNewConflictReason(field.keywords, updates.keywords, {
        usage: Object.prototype.hasOwnProperty.call(updates, 'usage') ? updates.usage : field.usage,
        dataType: Object.prototype.hasOwnProperty.call(updates, 'dataType') ? updates.dataType : field.dataType,
        isConstant: field.nameType === 'CONSTANT',
      });
      if (igcalttypReason) {
        window.alert(igcalttypReason);
        render();
        return;
      }
      // VALNUM's field-definition rule (input-capable usage I/B, data type
      // Y) for an edit that INTRODUCES it, judged on the field's kind as it
      // will be AFTER the edit - covers the raw keyword editor's add, which
      // nothing else guarded.
      const valnumReason = DspfWriter.valnumNewConflictReason(field.keywords, updates.keywords, {
        usage: Object.prototype.hasOwnProperty.call(updates, 'usage') ? updates.usage : field.usage,
        dataType: Object.prototype.hasOwnProperty.call(updates, 'dataType') ? updates.dataType : field.dataType,
      });
      if (valnumReason) {
        window.alert(valnumReason);
        render();
        return;
      }
      // DATFMT / DATSEP / TIMFMT / TIMSEP - data type (L / T), value
      // domain and the fixed-separator pairing, for an edit that
      // introduces or changes one, judged on the data type after the edit.
      const dateTimeFmtReason = DspfWriter.dateTimeFormatNewConflictReason(field.keywords, updates.keywords, {
        dataType: Object.prototype.hasOwnProperty.call(updates, 'dataType') ? updates.dataType : field.dataType,
      });
      if (dateTimeFmtReason) {
        window.alert(dateTimeFmtReason);
        render();
        return;
      }
      // EDTCDE / EDTWRD data type eligibility for an edit that INTRODUCES
      // one, judged on the field's data type after the edit.
      const edtTypeReason = DspfWriter.editKeywordDataTypeNewConflictReason(field.keywords, updates.keywords, {
        dataType: Object.prototype.hasOwnProperty.call(updates, 'dataType') ? updates.dataType : field.dataType,
      });
      if (edtTypeReason) {
        window.alert(edtTypeReason);
        render();
        return;
      }
      // Same choke point again, for EDTMSK's own "cannot be specified
      // with" list (AUTO(RAB, RAZ), CHECK(AB, MF, RB, RZ, RLTB), CHOICE,
      // CNTFLD, DSPATR(OID SP)), both directions. Covers every panel that
      // writes keywords, including the edit-mask panel itself.
      const edtmskReason = DspfWriter.edtmskNewConflictReason(field.keywords, updates.keywords);
      if (edtmskReason) {
        window.alert(edtmskReason);
        render();
        return;
      }
      // Same choke point again, for the layout parameters of SNGCHCFLD /
      // MLTCHCFLD / PSHBTNFLD (*NUMCOL xor *NUMROW, the *GUTTER minimum, and
      // - SNGCHCFLD / MLTCHCFLD only - a *GUTTER needing one of them), which
      // only the two panels' Apply buttons checked before. Diff-based: a
      // problem already on the field is not re-reported.
      const layoutParamsReason = DspfWriter.layoutParametersNewConflictReason(field.keywords, updates.keywords);
      if (layoutParamsReason) {
        window.alert(layoutParamsReason);
        render();
        return;
      }
      // Same choke point again, for MSGID's own exclusion list (DFT, DFTVAL,
      // FLTFIXDEC, FLTPCN, MSGCON cannot be on a field with MSGID), both
      // directions - adding MSGID to a field carrying one of them, or one of
      // them to a field carrying MSGID. Covers every panel that writes
      // keywords, including the MSGID panel itself. and MSGID's own
      // record-level rule - not in a field of a subfile (SFL) record - for an
      // edit that adds a MSGID.
      const msgidSflReason = DspfWriter.msgidSflNewConflictReason(field.keywords, updates.keywords, (model.records.find((r) => r.name === recordName) || {}).keywords);
      if (msgidSflReason) {
        window.alert(msgidSflReason);
        render();
        return;
      }
      const msgidExclusionReason = DspfWriter.msgidExclusionNewConflictReason(field.keywords, updates.keywords);
      if (msgidExclusionReason) {
        window.alert(msgidExclusionReason);
        render();
        return;
      }
      // Same choke point again, for MSGCON's own three rules - not on a named
      // field, not beside DATE / DFT / EDTCDE / EDTWRD / TIME (both
      // directions), and a length of 1 to 132. and the stated three-parameter
      // form (length, message ID, [library/]file).
      const msgconReason = DspfWriter.msgconNewConflictReason(field.keywords, updates.keywords, field.nameType);
      if (msgconReason) {
        window.alert(msgconReason);
        render();
        return;
      }
      // Same choke point again, for CHKMSGID's own dependency ("allowed
      // only on fields which also contain a CHECK(M10)/(M11)/
      // (VN)/(VNE), CMP, COMP, RANGE, or VALUES keyword"), both
      // directions - introducing CHKMSGID with no qualifier, or removing
      // the last qualifier while CHKMSGID stays. Every panel that writes
      // keywords (the CHKMSGID Apply, Keying options' CHECK codes, the
      // RANGE/COMP/VALUES editors, the raw editor's remove button,...)
      // is covered without wiring each one.
      const chkmsgidReason = DspfWriter.chkmsgidNewConflictReason(field.keywords, updates.keywords);
      if (chkmsgidReason) {
        window.alert(chkmsgidReason);
        render();
        return;
      }
      // And CHKMSGID's message data field - a NEW or changed &field must
      // name a character (A) field with usage P in this same record.
      // Covers every panel that writes keywords (the raw editor's
      // parameter edit included).
      const chkmsgidDataReason = DspfWriter.chkmsgidMsgDataNewConflictReason(field.keywords, updates.keywords, (model.records.find((r) => r.name === recordName) || {}).fields);
      if (chkmsgidDataReason) {
        window.alert(chkmsgidDataReason);
        render();
        return;
      }
      // And ERRMSGID's own &msg-data (same rule, same choke point) - a
      // new name must be a character (A) field with usage P in this
      // record.
      const errmsgidDataReason = DspfWriter.messageIdMsgDataNewConflictReason('ERRMSGID', field.keywords, updates.keywords, (model.records.find((r) => r.name === recordName) || {}).fields);
      if (errmsgidDataReason) {
        window.alert(errmsgidDataReason);
        render();
        return;
      }
      // SFLSCROLL / SFLRCDNBR / SFLROLVAL are valid only for the
      // subfile-control record format; the panel is also offered on a
      // field in an SFL detail record, and the raw editor on any field.
      const sflCtlOnlyReason = DspfWriter.subfileControlOnlyFieldNewConflictReason(
        field.keywords, updates.keywords,
        WebviewClientHelpers.isSflCtlRecord(model.records.find((r) => r.name === recordName)));
      if (sflCtlOnlyReason) {
        window.alert(sflCtlOnlyReason);
        render();
        return;
      }
      // Same choke point for SFLSCROLL - an edit that INTRODUCES it must
      // leave the field as a 5-digit signed numeric, 0-decimal, hidden
      // field (taken as it will be AFTER this edit), and the owning
      // record's SFLSIZ must not equal its SFLPAG. The checkbox folds the
      // shape rewrite into the same edit; this covers every path that does
      // not (the raw keyword editor's add).
      const sflscrollNewReason = DspfWriter.sflscrollNewConflictReason(field.keywords, updates.keywords, {
        dataType: Object.prototype.hasOwnProperty.call(updates, 'dataType') ? updates.dataType : field.dataType,
        length: Object.prototype.hasOwnProperty.call(updates, 'length') ? updates.length : field.length,
        decimalPositions: Object.prototype.hasOwnProperty.call(updates, 'decimalPositions') ? updates.decimalPositions : field.decimalPositions,
        usage: Object.prototype.hasOwnProperty.call(updates, 'usage') ? updates.usage : field.usage,
      }, (model.records.find((r) => r.name === recordName) || {}).keywords);
      if (sflscrollNewReason) {
        window.alert(sflscrollNewReason);
        render();
        return;
      }
      // And SFLRCDNBR's own rules at the same choke point - an edit that
      // introduces it (or changes its parameters) must keep to [CURSOR]
      // [*TOP], leave the field a signed numeric / 0-decimal /
      // up-to-4-digit / O, B or H field, and not put it beside SFLROLVAL.
      const sflrcdnbrNewReason = DspfWriter.sflrcdnbrNewConflictReason(field.keywords, updates.keywords, {
        dataType: Object.prototype.hasOwnProperty.call(updates, 'dataType') ? updates.dataType : field.dataType,
        length: Object.prototype.hasOwnProperty.call(updates, 'length') ? updates.length : field.length,
        decimalPositions: Object.prototype.hasOwnProperty.call(updates, 'decimalPositions') ? updates.decimalPositions : field.decimalPositions,
        usage: Object.prototype.hasOwnProperty.call(updates, 'usage') ? updates.usage : field.usage,
      });
      if (sflrcdnbrNewReason) {
        window.alert(sflrcdnbrNewReason);
        render();
        return;
      }
      // Same choke point once more, for CHRID's own rules - introducing
      // it on a constant/hidden/message/program-to-system/ numeric field
      // or together with DUP, and adding DUP to a field that already has
      // CHRID (the Input keywords panel's DUP checkbox has no guard of
      // its own, so this is what covers it). The field's kind is taken
      // as it will be AFTER this edit, in case an update carries
      // usage/decimals alongside the keywords.
      const chridReason = DspfWriter.chridNewConflictReason(field.keywords, updates.keywords, {
        usage: Object.prototype.hasOwnProperty.call(updates, 'usage') ? updates.usage : field.usage,
        decimalPositions: Object.prototype.hasOwnProperty.call(updates, 'decimalPositions') ? updates.decimalPositions : field.decimalPositions,
        isConstant: field.nameType === 'CONSTANT',
      });
      if (chridReason) {
        window.alert(chridReason);
        render();
        return;
      }
      // The field-level side of SFLCSRPRG vs SFLLIN (see
      // commitRecordEdit for the record-level side): introducing
      // SFLCSRPRG on a field of a subfile record whose control record
      // already carries SFLLIN.
      const sflcsrprgReason = DspfWriter.sflcsrprgFieldEditConflictReason(recordName, field.keywords, updates.keywords, model.records);
      if (sflcsrprgReason) {
        window.alert(sflcsrprgReason);
        render();
        return;
      }
    }
    commitSourceChange(
      (lines) => DspfWriter.applyFieldUpdate(field, lines, updates),
      () => {
        const rec = model.records.find((r) => r.name === recordName);
        // A CONSTANT (including a system-value one - Task L16) has no
        // "name" at all, so matching by name here always failed for one -
        // selection silently dropped back to nothing after every single
        // edit, forcing a re-click each time. applyFieldUpdate only ever
        // rewrites a field's OWN existing line(s) in place - it never
        // inserts/removes lines elsewhere - so "sourceLine" is still a
        // valid, stable match for an unnamed field post-edit.
        const stillThere = rec && (field.name
          ? rec.fields.find((f) => f.name === field.name)
          : rec.fields.find((f) => f.sourceLine === field.sourceLine));
        // Task L10's own selectedKeys array must stay in sync with
        // selectedKey (see its own doc comment above) - going through
        // setSingleSelection/clearSelection here instead of assigning
        // selectedKey directly is what actually keeps that invariant, not
        // just updating selectedKey alone.
        setSingleSelection(stillThere ? stillThere.sourceLine : null);
      }
    );
  }

  // Task L73: SFLMSGKEY/SFLPGMQ rename + the queue field's 276-byte
  // toggle both live on the Message Record panel (a RECORD-level tab),
  // but they commit updates to a hidden FIELD - reusing commitEdit above
  // as-is would select that hidden field afterward (its own "stillThere"
  // re-selection logic, there so editing a field from ITS OWN Basic tab
  // keeps that same field selected), which switches the whole properties
  // panel over to the field's Basic/Position/Attributes/Keywords tabs and
  // knocks the person out of the SFLMSG tab they were just on. This
  // variant skips the reselect entirely - selection (and therefore
  // whichever record-level tab was open) is left exactly as it was.
  function commitFieldUpdateKeepingSelection(field, updates) {
    commitSourceChange((lines) => DspfWriter.applyFieldUpdate(field, lines, updates));
  }

  function commitRecordEdit(recordName, updates) {
    const rec = model.records.find((r) => r.name === recordName);
    if (!rec) return;
    // SFLRTNSEL requires SFLMLTCHC or SFLSNGCHC (DDS Reference). ONE choke
    // point for every record-level path that writes keywords - the SFLCTL
    // panel's SFLRTNSEL checkbox and type selector AND the raw keyword
    // editor (whose Remove has no guard hook of its own) - the same shape as
    // the field-level backstops in commitEdit. Blocks an edit that would
    // INTRODUCE the violation, in either direction (adding SFLRTNSEL with no
    // choice keyword, or removing the last choice keyword while SFLRTNSEL
    // stays); a record that was already invalid is not re-reported.
    // renderRecordProps puts the checkbox / selector back to the model's
    // real state.
    if (updates && updates.keywords) {
      const sflrtnselReason = DspfWriter.sflrtnselNewConflictReason(rec.keywords, updates.keywords);
      if (sflrtnselReason) {
        window.alert(sflrtnselReason);
        renderRecordProps(recordName);
        return;
      }
      // The reverse direction of the choice-list mutex -
      // SFLDROP/SFLFOLD (or the other choice keyword) added to a record
      // that already carries SFLSNGCHC/SFLMLTCHC. Same choke point and
      // diff-based shape as SFLRTNSEL just above.
      const sflChoiceReason = DspfWriter.sflChoiceListNewConflictReason(rec.keywords, updates.keywords);
      if (sflChoiceReason) {
        window.alert(sflChoiceReason);
        renderRecordProps(recordName);
        return;
      }
      // SFLLIN is not allowed with SFLCSRPRG. This is the record-level
      // side (introducing SFLLIN on a control record, or pointing one that
      // has it at a subfile record via SFLCTL, when that subfile record
      // has a SFLCSRPRG field); the field-level side is in commitEdit.
      // Same choke point, same diff-based shape as SFLRTNSEL just above.
      const sfllinReason = DspfWriter.sfllinRecordEditConflictReason(rec, updates.keywords, model.records);
      if (sfllinReason) {
        window.alert(sfllinReason);
        renderRecordProps(recordName);
        return;
      }
      // SFLSCROLL is not allowed when SFLSIZ equals SFLPAG - the
      // record-level side (an edit that makes the two equal on a control
      // record that has a SFLSCROLL field); the field-level side is the
      // checkbox and commitEdit. Diff-based.
      const sflscrollSizeReason = DspfWriter.sflscrollSizeRecordEditConflictReason(rec, updates.keywords);
      if (sflscrollSizeReason) {
        window.alert(sflscrollSizeReason);
        renderRecordProps(recordName);
        return;
      }
      // SFLMSGID's optional &msg-data must name a character (A) field with
      // usage P in this (subfile-control) record - a NEW name only, so a
      // hand-written one is never re-reported.
      const sflmsgidDataReason = DspfWriter.messageIdMsgDataNewConflictReason('SFLMSGID', rec.keywords, updates.keywords, rec.fields);
      if (sflmsgidDataReason) {
        window.alert(sflmsgidDataReason);
        renderRecordProps(recordName);
        return;
      }
      // SFLCSRRRN(&relative-record) - parameter required, with a leading
      // ampersand, naming an S / length 5 / 0 decimals / usage H field of this
      // record. A NEW or changed parameter only.
      const sflcsrrrnReason = DspfWriter.sflcsrrrnNewConflictReason(rec.keywords, updates.keywords, rec.fields);
      if (sflcsrrrnReason) {
        window.alert(sflcsrrrnReason);
        renderRecordProps(recordName);
        return;
      }
      // SFLEND's parameter grammar - the second parameter only after *SCRBAR. A
      // NEW or changed parameter text only.
      const sflendReason = DspfWriter.sflendNewConflictReason(rec.keywords, updates.keywords);
      if (sflendReason) {
        window.alert(sflendReason);
        renderRecordProps(recordName);
        return;
      }
    }
    commitSourceChange((lines) => DspfWriter.applyRecordUpdate(rec, lines, updates));
  }

  // First auto-rewrites every structurally-recognized reference to the old
  // name (SFLCTL/WINDOW/MNUBARCHC - see DspfWriter.renameRecordReferences),
  // then renames the record's own R-line, then re-scans what's left with
  // the advisory-only findLikelyNameReferences - anything reported at that
  // point genuinely couldn't be auto-fixed (an unusual keyword shape, or a
  // reference sitting inside a comment) and needs a manual look.
  function commitRecordRename(oldName) {
    const errorEl = document.getElementById('p-record-rename-error');
    const nameInput = document.getElementById('p-record-name');
    if (errorEl) errorEl.textContent = '';
    const newName = (nameInput.value || '').trim().toUpperCase();
    if (!newName) { if (errorEl) errorEl.textContent = 'Enter a record format name.'; return; }
    if (newName === oldName) return;
    if (!WebviewClientHelpers.isValidDdsName(newName)) {
      if (errorEl) errorEl.textContent = 'Not a valid DDS name (1-10 chars, starts with a letter or $#@).';
      return;
    }
    if (model.records.some((r) => r.name === newName)) {
      if (errorEl) errorEl.textContent = 'A record format named ' + newName + ' already exists.';
      return;
    }

    const rec = model.records.find((r) => r.name === oldName);
    if (!rec) return;

    commitSourceChange(
      (lines) => {
        const withRefs = DspfWriter.renameRecordReferences(model, lines, oldName, newName);
        return DspfWriter.renameRecordFormat(rec, withRefs, newName);
      },
      () => {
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
      }
    );
    // Setting recordSelect.value to newName here (before this commitSourceChange
    // call has returned) would be a silent no-op - the <option> for newName
    // doesn't exist until commitSourceChange's OWN render() call has rebuilt the
    // dropdown, and assigning .value to a name with no matching <option> yet just
    // leaves the select on whatever it already had selected instead of erroring
    // or clearing (this previously only "worked" by coincidence in single-record
    // files, where the freshly-rebuilt dropdown's own natural default happens to
    // be its one remaining option). Has to happen out here, after the call above
    // returns, same fix as commitCopyRecord/the "+ Add record" handler use.
    if (model.records.some((r) => r.name === newName)) {
      recordSelect.value = newName;
      render();
    }
  }

  // Duplicates the whole record via DspfWriter.copyRecord (own conditions/
  // keywords + every field/constant/help entry, all under a fresh
  // auto-generated name) and immediately selects the new record - same
  // "land somewhere sensible, then let the user pick it up from there"
  // spirit as commitCopy for a single field.
  function commitCopyRecord(recordName) {
    const rec = model.records.find((r) => r.name === recordName);
    if (!rec) return;
    let copiedName = null;
    commitSourceChange(
      (lines) => {
        copiedName = DspfWriter.nextAvailableRecordName(model, rec.name);
        return DspfWriter.copyRecord(model, lines, rec, { name: copiedName });
      },
      () => {
        clearSelection();
        selectedHelpSourceLine = null;
        showFileProps = false;
      }
    );
    // Same gotcha as "+ Add record" above: recordSelect.value only "sticks" once
    // the new <option> genuinely exists, which only happens after commitSourceChange's
    // OWN render() call above has already run - so this has to happen out here,
    // after that call returns, not inside the afterReparse callback passed into it.
    if (copiedName && model.records.some((r) => r.name === copiedName)) {
      recordSelect.value = copiedName;
      render();
    }
  }

  // No confirmation prompt - same "it's a normal WorkspaceEdit, Ctrl+Z
  // undoes it" stance commitDelete already takes for a single field, just
  // one level up. Doesn't scan for other keywords elsewhere in the file
  // that might reference this record by name (SFLCTL/WINDOW/MNUBARCHC) -
  // unlike a rename, there's no sensible auto-fix target for a deleted
  // record's references, so this is the same "advisory scan only" gap
  // commitDelete's own doc comment already documents for a deleted field;
  // a genuinely thorough warning here would need the same
  // findLikelyNameReferences-style scan run against the record's own name.
  // After deletion, falls back to whichever record recordSelect's own
  // rebuild picks as the new first option (or the empty-file state if that
  // was the last record in the file).
  function commitDeleteRecord(recordName) {
    const rec = model.records.find((r) => r.name === recordName);
    if (!rec) return;
    const references = WebviewClientHelpers.findLikelyNameReferences(sourceText, rec.name, DspfWriter.getFullRecordLineRange(rec));
    commitSourceChange(
      (lines) => DspfWriter.deleteRecord(rec, lines),
      () => {
        clearSelection();
        selectedHelpSourceLine = null;
        showFileProps = false;
        if (references.length > 0) {
          vscode.postMessage({
            type: 'error',
            message:
              'iSDA: line(s) ' + references.join(', ') + ' in this source look like they might still reference "' + rec.name +
              '" (e.g. SFLCTL, WINDOW, MNUBARCHC) - deleting a record never rewrites other keywords that reference it. Review those manually.',
          });
        }
      }
    );
  }

  function commitHelpEdit(recordName, help, updates) {
    commitSourceChange(
      (lines) => DspfWriter.applyFieldUpdate(help, lines, updates),
      () => {
        // Help entries have no stable name to re-find by (unlike fields), so
        // just return to the record view rather than guessing which entry to reselect.
        selectedHelpSourceLine = null;
      }
    );
  }

  // Delete/Backspace deletes the currently-selected field/constant, or (Task
  // L10) every field in the current multi-select at once via
  // commitDeleteSelection; Ctrl+D (Cmd+D on macOS) duplicates the selection
  // in place, one row below, in the SAME record (see commitCopy/
  // commitCopySelection's own doc comments) - same guards as delete (not
  // while typing in a props-panel input, not mid-drag). Ctrl+X/C/V are a
  // SEPARATE cut/copy/paste pair built on top of the in-memory
  // clipboardField (see its own doc comment above) - unlike Ctrl+D, Ctrl+V's
  // paste target is whichever record is CURRENTLY being viewed, which may
  // differ from where the field(s) were cut/copied from. Arrow keys nudge
  // the selection by one grid cell (Shift = 5) - see nudgeSelected's own
  // doc comment for how a multi-select nudges as one block via
  // commitGroupEdit. None of Ctrl+D/X/C/V are the OS/browser's own reserved
  // shortcuts in any way that matters inside a webview with no text
  // selection or bookmark bar for them to collide with.
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const isDuplicateShortcut = mod && e.key.toLowerCase() === 'd';
    const isDeleteShortcut = e.key === 'Delete' || e.key === 'Backspace';
    const isCutShortcut = mod && e.key.toLowerCase() === 'x';
    const isCopyShortcut = mod && e.key.toLowerCase() === 'c';
    const isPasteShortcut = mod && e.key.toLowerCase() === 'v';
    const isArrowKey = e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight';
    if (!isDuplicateShortcut && !isDeleteShortcut && !isCutShortcut && !isCopyShortcut && !isPasteShortcut && !isArrowKey) return;
    if (dragState) return;
    // Task L44: Ctrl+D/Ctrl+V can themselves now ENTER placement mode
    // (beginCopyPlacement) - if one's already active (a placement click
    // still pending, or the placement props panel already open waiting
    // on Line/Column/Place), a second shortcut firing on top of it would
    // silently clobber pendingCopySource/pendingPlacement out from under
    // whichever placement was already in progress. Escape already exists
    // to back out of a placement in progress (see the window keydown
    // handler above) - so this doesn't leave a way to cancel, just
    // prevents accidentally starting a second one.
    if (placementMode || pendingPlacement) return;
    if (document.querySelector('.confirm-overlay')) return;
    const tag = (e.target && e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

    if (isPasteShortcut) {
      if (sourceKind === 'sfgr') { if (!sfgrClipboard) return; e.preventDefault(); sfgrPasteEntries(); return; } // E12a
      if (!clipboardField) return;
      e.preventDefault();
      commitPaste();
      return;
    }
    const selected = getSelectedFields();
    if (sourceKind === 'sfgr' && selected.length === 0 && selectedHelpSourceLine && (isCutShortcut || isCopyShortcut)) {
      e.preventDefault(); sfgrCopyEntries(isCutShortcut); return; // E12a: a help area
    }
    if (selected.length === 0) return;
    if (sourceKind === 'sfgr' && (isCutShortcut || isCopyShortcut)) { e.preventDefault(); sfgrCopyEntries(isCutShortcut); return; } // E12a
    if (sourceKind === 'sfgr' && (isDeleteShortcut || isDuplicateShortcut)) {
      // E11h1: Delete removes the selected entries, Ctrl+D copies one; each is one edit
      e.preventDefault();
      const lines = selected.map((x) => x.field.sfgr.line).filter((l, i, a) => a.indexOf(l) === i);
      if (isDeleteShortcut) sfgrDeleteEntries(lines, 'sfgrFieldError');
      else if (lines.length === 1) sfgrDuplicateEntry(lines[0], 'sfgrFieldError', false);
      return;
    }
    if (isArrowKey) {
      e.preventDefault();
      const step = e.shiftKey ? 5 : 1;
      if (e.key === 'ArrowUp') nudgeSelected(-step, 0);
      else if (e.key === 'ArrowDown') nudgeSelected(step, 0);
      else if (e.key === 'ArrowLeft') nudgeSelected(0, -step);
      else nudgeSelected(0, step);
      return;
    }
    e.preventDefault();
    if (isDuplicateShortcut) commitCopySelection(selected[0].record.name);
    else if (isCutShortcut) commitCutSelection();
    else if (isCopyShortcut) commitClipboardCopySelection();
    else commitDeleteSelection();
  });

  // Task E10c / E10f - the CHCCTL / SFLCHCCTL control-value editor. previewStateAccordion renders it for a choice field,
  // wirePreviewState stores a picked value (or clears it for "default") in the E3f store and redraws; nothing is written
  // to the DDS source. The value is kept per file in workspaceState (see persistSimulatorState).
  function choiceControlValue(key) {
    const v = IndicatorSim.getValue(fieldValues, 'choiceControl', key);
    return v == null ? '' : v;
  }

  // Task E3f - sets (or, for null, removes) one stored program-to-system value, persists the store and redraws.
  function setFieldValue(namespace, key, value) {
    const result = IndicatorSim.setValue(fieldValues, namespace, key, value);
    if (result.ok) {
      fieldValues = result.values;
      simulatorMessage = '';
      persistSimulatorState();
    } else {
      simulatorMessage = result.error;
    }
    render();
  }

  // Tasks E3c / E3f - hands the file's scenarios and stored values to the extension host, which keeps them in
  // workspaceState. Never touches the DDS source.
  function persistSimulatorState() {
    vscode.postMessage({ type: 'saveSimulatorState', scenarios: scenarios, values: fieldValues });
  }

  function previewStateAccordion(field, ownerKey, recordName) {
    const html = WebviewClientHelpers.choicePreviewStateHtml(
      field.keywords,
      ownerKey,
      (id) => choiceControlValue(DspfEngine.choiceStateKey(recordName, field.name, id))
    );
    return html ? accordionHtml('field-' + field.sourceLine + '::choice-preview-state', 'Preview state (CHCCTL)', html, false) : '';
  }

  // Task E10d - a selection-list subfile (SFLSNGCHC / SFLMLTCHC on the control record) whose subfile record has an
  // SFLCHCCTL field: { record, field, rows } (rows = SFLPAG, at most 24), else null. The hidden control field is not
  // drawn, so its per-row preview-state selector lives on the control record's panel.
  function sflChoicePreviewInfo(rec) {
    if (!rec.keywords.some((k) => k.name === 'SFLSNGCHC' || k.name === 'SFLMLTCHC')) return null;
    const ctlKw = rec.keywords.find((k) => k.name === 'SFLCTL');
    const sflRec = ctlKw && model.records.find((r) => r.name === String(ctlKw.parameters || '').trim().toUpperCase());
    const ctlField = sflRec && sflRec.fields.find((f) => (f.keywords || []).some((k) => k.name === 'SFLCHCCTL'));
    if (!ctlField) return null;
    const pagKw = rec.keywords.find((k) => k.name === 'SFLPAG');
    const pag = pagKw ? parseInt(pagKw.parameters, 10) : NaN;
    return { record: sflRec.name, field: ctlField.name, rows: Math.max(1, Math.min(24, pag > 0 ? pag : 10)) };
  }

  function wireSflRowPreviewState(info, ownerKey) {
    WebviewClientHelpers.wireChoicePreviewState(ownerKey, (id, value) => {
      setFieldValue('choiceControl', DspfEngine.choiceStateKey(info.record, info.field, id), value);
    });
  }

  function wirePreviewState(field, ownerRecordName, ownerKey) {
    WebviewClientHelpers.wireChoicePreviewState(ownerKey, (id, value) => {
      setFieldValue('choiceControl', DspfEngine.choiceStateKey(ownerRecordName, field.name, id), value);
    });
  }

  // Task E7h - resetViewState: puts every piece of session-only view state back to what a freshly
  // opened page has, then loads msg.text as the source, so the test suite can build one page per group
  // of scenarios instead of one per scenario (jsdom page construction is the cost - see FEATURE-ROADMAP.md).
  // Not sent by the extension host. Toggles go through their real change listeners (so their side
  // effects run); everything else is assigned directly. Keep in step with the state declarations above
  // - e7hResetParity.test.js compares a reset page with a fresh one for a set of sources.
  function resetViewState(text) {
    [compareOverlayToggle, compareModeToggle, previewRowsToggle, rulerToggle, crosshairToggle, modTrackingSeqToggle, modTrackingToggle].forEach((toggle) => {
      if (toggle && toggle.checked) { toggle.checked = false; toggle.dispatchEvent(new Event('change')); }
    });
    if (document.body.dataset.uiStyle !== 'modern') document.getElementById('uiStyleToggle').click();
    const themeSelect = document.getElementById('uiThemeSelect');
    if (themeSelect && themeSelect.value !== 'green') { themeSelect.value = 'green'; themeSelect.dispatchEvent(new Event('change')); }
    setAddRecordMode(false);
    placementMode = null; pendingPlacement = null; pendingCopySource = null; pendingDbFieldsSource = null;
    placeFieldBtn.classList.remove('active');
    placeConstantBtn.classList.remove('active');
    if (fabWindowBtn) fabWindowBtn.classList.remove('active');
    placementHint.classList.add('hidden');
    leftPanelCollapsed = false; rightPanelCollapsed = false; applyPanelCollapse();
    keywordFinderInput.value = '';
    closeKeywordFinderResults();
    hideCrosshair();
    rulerCols.innerHTML = ''; rulerRows.innerHTML = '';
    canvasMessage.classList.remove('ok', 'fail');
    Array.from(document.querySelectorAll('.confirm-overlay')).forEach((el) => el.remove());
    modTrackingEnabled = false; modTrackingTag = ''; modTrackingPosition = 'end'; modTrackingSessionTouched = false;
    modTrackingTagInput.value = '';
    syncModTrackingSeqRow();
    keepRemovedLinesSetting = false;
    sourceLineMax = undefined;
    DspfEngine.setJobDateFormat(null);
    DspfEngine.setDateSeparatorSetting(null);
    suppressNextExternalUpdate = false;
    updateSaveButtonDirtyState(false);
    codeForIInitial.badges.forEach((b) => { if (b) { b.badge.className = b.className; b.badge.textContent = b.text; b.badge.title = b.title; } });
    codeForIInitial.gated.forEach((g) => { if (g) g.btn.classList.toggle('hidden', g.hidden); });
    selectedHelpSourceLine = null; showFileProps = false; activePulldown = null;
    compareFullOverlay = false; compareSelectedRecords.clear();
    previewMultipleRows = false; sflFoldFlipped = false; sflEndLastPage = false; fieldValues = {}; scenarios = []; selectedScenarioName = ''; simulatorMessage = ''; indicatorScope = 'screen'; indicatorShowAll = false;
    rulerEnabled = false; crosshairEnabled = false;
    selectedSizeIndex = 0; lastScreen = null;
    active.clear(); expandedKeywordConditioning.clear(); accordionOpenState.clear();
    activeFieldTab = 'basic'; activeRecordTab = 'basic'; activeFileTab = 'general'; activeRecordKwTab = 'general';
    dragState = null; clipboardField = null;
    resolvedReferences = {};
    clearSelection();
    recordSelect.innerHTML = '';
    if (toolbarRecordSelect) toolbarRecordSelect.innerHTML = '';
    sizeSelect.innerHTML = '';
    if (toolbarSizeSelect) toolbarSizeSelect.innerHTML = '';
    sourceText = text;
    model = parseSource(sourceText);
    render();
  }

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg.type === 'resetViewState') {
      resetViewState(msg.text);
    } else if (msg.type === 'externalUpdate') {
      if (suppressNextExternalUpdate) { suppressNextExternalUpdate = false; return; }
      sourceText = msg.text;
      model = parseSource(sourceText);
      clearSelection();
      render();
    } else if (msg.type === 'sfgrDialect') {
      // E13f: the isda.sfgr.dialect setting
      SfgrParser.setForcedDialect(msg.value);
      model = parseSource(sourceText);
      render();
    } else if (msg.type === 'wsuDefinitions') {
      wsuDefinitions = (msg.files || []).map((f) => f.text);
      model = parseSource(sourceText);
      render();
    } else if (msg.type === 'referencesResolved') {
      // See resolvedReferences' own comment.
      (msg.entries || []).forEach((entry) => { resolvedReferences[entry.key] = entry.definition; });
      render();
    } else if (msg.type === 'databaseFieldsResult') {
      // Task L14 - see showDatabaseFieldsPicker's own comment for why this
      // hook lives on the overlay element rather than module-level state.
      const overlay = document.querySelector('.dbfields-overlay');
      if (overlay && overlay.__onDatabaseFieldsResult) overlay.__onDatabaseFieldsResult(msg);
    } else if (msg.type === 'messageFileList') {
      // Task E4d - the host's answer to a Browse... listing (see showMessagePicker).
      const picker = document.querySelector('.msgpicker-overlay');
      if (picker && picker.__onMessageFileList) picker.__onMessageFileList(msg);
    } else if (msg.type === ScreenExportUi.SETTINGS_TYPE) {
      // Task E5e - the isda.export.* settings (default format, PNG scale, ruler, text style).
      exportController.applySettings(msg);
    } else if (msg.type === ScreenExportUi.REQUEST_TYPE) {
      // Task E5e - the iSDA: Export Screen Preview command, asking this (the active) designer for its current screen.
      void exportController.handleRequest(msg);
    } else if (msg.type === 'messageFiles') {
      // Task E4f - the isda.messageFiles setting (read by showMessagePicker when it opens).
      defaultMessageFiles = Array.isArray(msg.files) ? msg.files.filter((f) => f && typeof f.name === 'string') : [];
      ignoredMessageFiles = Array.isArray(msg.ignored) ? msg.ignored.map(String) : [];
    } else if (msg.type === 'messageTexts') {
      // Task E4c - the host's answer for the messages asked for (see requestMessageTexts).
      (msg.entries || []).forEach((entry) => {
        if (entry && typeof entry.key === 'string') messageTexts[entry.key] = entry;
      });
      render();
    } else if (msg.type === 'codeForIStatus') {
      updateCodeForIBadge(msg.installed, msg.connected);
      // Task E4c - connecting to IBM i is the moment messages that could not be read ('not connected') are asked again.
      const nowConnected = !!msg.connected;
      if (nowConnected && !codeForIConnected) {
        Object.keys(messageTexts).forEach((key) => {
          if (messageTexts[key] && messageTexts[key].ok === false && messageTexts[key].code === 'not-connected') {
            delete messageTexts[key];
            messageTextsAsked.delete(key);
          }
        });
        render();
      }
      // Task E4f - an open picker that could not list because IBM i was not connected lists again on connecting.
      if (nowConnected && !codeForIConnected) {
        const picker = document.querySelector('.msgpicker-overlay');
        if (picker && picker.__onConnected) picker.__onConnected();
      }
      codeForIConnected = nowConnected;
    } else if (msg.type === 'jobDateFormat') {
      // The connected job's DATFMT / DATSEP (QUSRJOBI JOBI0400). Only the
      // engine's DATE preview and width follow it; an unusable value clears
      // it back to the design-time assumption (MDY, slash).
      DspfEngine.setJobDateFormat(msg.ok === false ? null : { dateFormat: msg.dateFormat, dateSeparator: msg.dateSeparator });
      render();
    } else if (msg.type === 'previewDateSeparator') {
      // isda.previewDateSeparator (Task E9b): the offline fallback for the
      // Y / W edit-code separator; the connected job's DATSEP wins when known.
      DspfEngine.setDateSeparatorSetting(msg.value);
      render();
    } else if (msg.type === 'simulatorState') {
      // Tasks E3c / E3f - this file's saved scenarios and stored run-time values, from the extension host's
      // workspaceState. Normalised again here so a hand-edited state can never reach the panel in a bad shape.
      // Not posted back: loading is not a change.
      const state = IndicatorSim.normalizeState(msg);
      scenarios = state.scenarios;
      fieldValues = state.values;
      if (!IndicatorSim.findScenario(scenarios, selectedScenarioName)) selectedScenarioName = '';
      render();
    } else if (msg.type === 'sourceLineWidth') {
      // See sourceLineMax. A missing / non-positive maxLength means "no limit".
      sourceLineMax = typeof msg.maxLength === 'number' && msg.maxLength > 0 ? Math.floor(msg.maxLength) : Infinity;
      render();
    } else if (msg.type === 'modTrackingConfig') {
      // Task L38 - only ever the STARTING values (see this message's own
      // sendModTrackingConfig() doc comment in extension.ts); if the person
      // has already toggled either control this session, a live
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
    } else if (msg.type === 'compileMessages') {
      // Task E2e - the host's current compile messages for this document (it re-sends them when an edit moves or drops some);
      // 'fresh' is a compile that just ended, which brings back a panel the person had dismissed.
      compileMessages = Array.isArray(msg.messages) ? msg.messages : [];
      if (msg.fresh) compilePanelDismissed = false;
      render();
    } else if (msg.type === 'dirtyState') {
      updateSaveButtonDirtyState(msg.isDirty);
    } else if (msg.type === 'compileResult' || msg.type === 'saveResult') {
      // Bug fix - Save/Compile errors previously only ever reached a VS
      // Code toast notification (vscode.window.show*Message), easy to
      // miss and separate from the designer canvas itself; extension.ts's
      // compileDspf/handleSaveDocument now ALSO postMessage this, and it
      // renders right below the "Click a field..." hint.
      showCanvasMessage(!!msg.ok, msg.message);
    }
  });

  recordSelect.addEventListener('change', () => { clearSelection(); selectedHelpSourceLine = null; showFileProps = false; activePulldown = null; previewMultipleRows = false; previewRowsToggle.checked = false; sflFoldFlipped = false; sflEndLastPage = false; render(); });
  // Task P5d - toolbarRecordSelect forwards to recordSelect's own real
  // listener above, same "set the authoritative element's value then
  // re-dispatch 'change'" pattern as toolbarSizeSelect - exactly one
  // behavior for switching records, regardless of which visible copy of
  // the control was actually used.
  if (toolbarRecordSelect) {
    toolbarRecordSelect.addEventListener('change', () => {
      recordSelect.value = toolbarRecordSelect.value;
      recordSelect.dispatchEvent(new Event('change'));
    });
  }

  render();
  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>
`;

const output = `/**
 * webviewTemplate.ts
 *
 * AUTO-GENERATED by src/buildWebviewTemplate.js - do not hand-edit.
 * Bakes dspfEngine.js, dspfWriter.js and the browser-bundled parser into a
 * single self-contained webview HTML string, so the extension host never
 * needs to read extra files at runtime.
 *
 * Uses a nonce-scoped CSP (VS Code webview requirement) and postMessage to
 * talk to the extension host instead of Blob downloads / free-form file access.
 *
 * The HTML is stored as one JSON-escaped string constant rather than a TS
 * template literal, because the embedded JS source contains literal backtick
 * characters (JSDoc code spans) that would otherwise break a backtick-delimited
 * literal. Runtime values are substituted via plain string .split/.join.
 */

const HTML_TEMPLATE: string = ${JSON.stringify(htmlTemplate)};

export function getWebviewHtml(cspSource: string, nonce: string, initialSource: string, fileName: string, uiStyle: string = 'modern', uiTheme: string = 'green', sourceKind: string = 'dds'): string {
  return HTML_TEMPLATE
    .split(${JSON.stringify(CSP_TOKEN)}).join(cspSource)
    .split(${JSON.stringify(NONCE_TOKEN)}).join(nonce)
    .split(${JSON.stringify(FILENAME_TOKEN)}).join(fileName)
    .split(${JSON.stringify(INITIAL_SOURCE_JSON_TOKEN)}).join(JSON.stringify(initialSource))
    .split(${JSON.stringify(UI_STYLE_TOKEN)}).join(uiStyle)
    .split(${JSON.stringify(UI_THEME_TOKEN)}).join(uiTheme)
    .split(${JSON.stringify(SOURCE_KIND_TOKEN)}).join(sourceKind === 'sfgr' ? 'sfgr' : 'dds');
}
`;

fs.writeFileSync(path.join(__dirname, 'webviewTemplate.ts'), output);
console.log('wrote src/webviewTemplate.ts (' + output.length + ' chars)');
