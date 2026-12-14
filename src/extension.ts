/**
 * extension.ts
 *
 * Extension host entry point. Opens a webview beside a DDS display-file
 * source, keeps it in sync with the document in both directions:
 *   - edits made in the visual designer are applied to the real document
 *     via a WorkspaceEdit (so undo/redo, save, and any other extension
 *     watching the document all behave normally)
 *   - edits made directly in the text editor (or by any other tool) are
 *     pushed into the webview so the visual preview never goes stale
 */
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { getWebviewHtml } from './webviewTemplate';
import { getMenuWebviewHtml, MenuCommandSourceStatus } from './menuWebviewTemplate';
import { parseDspf } from './dspfParser';
// Plain dependency-free JS (see its own file header) - required directly
// rather than ported to TS, so the exact same parsing logic the webview uses
// client-side also runs here on the extension host for the compile command.
const MnuCmdEngine: {
  parseMnuCmd(text: string): { options: Array<{ optionNumber: string; numberValue: number; command: string }> };
  applyOptionCommand(text: string, numberValue: number, command: string): string;
} = require('./mnuCmdEngine.js');
// Same reasoning: DspfEngine.resolveReferenceTarget and DspfWriter.applyFieldUpdate are
// plain, dependency-free JS shared verbatim with the webview (see their own file headers) -
// required directly here for the extension-host half of Resolve Referenced Field (the
// network round-trip to Code for i can only happen host-side; the webview only sends
// "resolve this field" and receives the refreshed document back via the normal
// onDidChangeTextDocument -> 'externalUpdate' plumbing already in place below).
const DspfEngine: {
  resolveScreen(...args: any[]): any;
  availableScreenSizes(dspfFile: any): Array<{ name: string | null; lines: number; columns: number }>;
  resolveReferenceTarget(dspfFile: any, record: any, field: any): { fieldName: string; library: string | null; file: string } | null;
  referenceKey(target: { fieldName: string; library: string | null; file: string }): string | null;
  inheritableKeywordsFromDspffdRow(row: any): Array<{ name: string; parameters: string }>;
} = require('./dspfEngine.js');
const DspfWriter: {
  applyFieldUpdate(field: any, sourceLines: string[], updates: any): string[];
  referencedFieldResolveConflictReason(field: any, updates: any): string | null;
  insertField(record: any, sourceLines: string[], newField: any): string[];
  nextAvailableFieldName(record: any, baseName: string): string;
  insertTypedRecord(dspfFile: any, sourceLines: string[], newRecord: { name: string; keywords: any[] }, pairBack: any): string[];
  insertTypedRecordWithDependent(dspfFile: any, sourceLines: string[], mainRecord: { name: string; keywords: any[] }, dependentRecord: { name: string; keywords: any[] }): string[];
} = require('./dspfWriter.js');
// Same reasoning again: plain dependency-free JS (see its own file header).
// Task the QDBRTVFD (FILD0200) receiver decoder - see
// fetchReferencedFieldValidity below for why this needs a live IBM i call at
// all (DSPFFD's own OUTFILE, used everywhere else in this file, does not
// carry validity-checking keywords or FLTPCN).
const QdbrtvfdParser: {
  parseFild0200(bytes: Uint8Array): { ok: boolean; error?: string; fields: any[] };
  inheritableValidityKeywords(field: any): Array<{ name: string; parameters: string }>;
  bytesFromRows(rows: any[]): Uint8Array | null;
} = require('./qdbrtvfdParser.js');
// The connected job's DATFMT / DATSEP via QUSRJOBI JOBI0400 (so the DATE
// keyword's preview follows the job attribute IBM says it follows). Plain
// dependency-free JS with its own fake-connection tests; see its file header.
const JobDateFormat: {
  fetchJobDateFormat(connection: any, hooks?: { ensureLibrary?: (connection: any) => Promise<string | null> }): Promise<{ ok: boolean; error?: string; dateFormat?: string; dateSeparator?: string; timeSeparator?: string | null }>;
} = require('./jobDateFormat.js');
// Message-file text (E4b / E4c): ERRMSGID, SFLMSGID and MSGID show the real message text in the preview.
// QSYS2.MESSAGE_FILE_DATA first, QMHRTVM when the release has no such view, a per-session cache. Plain
// dependency-free JS with its own fake-connection tests; see its file header.
const MessageFile: {
  createResolver(connection: any, hooks?: { ensureLibrary?: (connection: any) => Promise<string | null> }): {
    getText(id: string, msgf: string): Promise<{ ok: boolean; text?: string; secondLevel?: string; severity?: number | null; code?: string; error?: string }>;
    listMessages(msgf: string): Promise<{ ok: boolean; library?: string; messages?: { id: string; text: string; secondLevel: string; severity: number | null }[]; code?: string; error?: string }>;
    clear(msgf?: string): void;
  };
  parseMessageFilesSetting(value: unknown): { files: { library: string; name: string; ref: string }[]; ignored: string[] };
} = require('./messageFile.js');
// The longest line the source member can hold (the SRCDTA width of its source file), so the
// Comments panel keeps, shows and stores text past column 80 and warns before a line would no
// longer fit. Plain dependency-free JS with its own fake-connection tests; see its file header.
const SourceLineWidth: {
  DEFAULT_WIDTH: number;
  fetchSourceLineMax(connection: any, member: { library: string; file: string }): Promise<{ maxLength: number; source: 'member' | 'default' }>;
} = require('./sourceLineWidth.js');
// Indicator simulator (E3): scenarios and stored run-time values, kept per file in workspaceState. Pure JS
// shared with the webview; the load / save functions take anything with get / update (a vscode.Memento here).
const IndicatorSim: {
  loadFileState(memento: any, fileKey: string): { scenarios: any[]; values: any };
  saveFileState(memento: any, fileKey: string, state: { scenarios?: any; values?: any }): Thenable<void>;
} = require('./indicatorSim.js');
// Screen preview export (E5e): the command, save dialog and clipboard around the E5b / E5c / E5d building blocks. Pure JS
// with the vscode calls handed in; the page builds the file, this side asks where it goes.
const ScreenExportUi: {
  MESSAGE_TYPE: string;
  REQUEST_TYPE: string;
  SETTINGS_TYPE: string;
  readSettings(get: (key: string, fallback: unknown) => unknown): { defaultFormat: string; pngScale: number; ruler: boolean; textStyle: string };
  withFileBase(msg: any, base: string): any;
  handleMessage(
    api: {
      showSaveDialog(options: { defaultPath: string; filters: Record<string, string[]>; saveLabel: string }): Thenable<vscode.Uri | undefined> | vscode.Uri | undefined;
      writeFile(target: vscode.Uri, bytes: Uint8Array): Thenable<void> | void;
      writeClipboardText(text: string): Thenable<void> | void;
    },
    msg: any,
    opts?: { defaultFolder?: string }
  ): Promise<{ done: 'saved' | 'copied' | 'cancelled'; target?: vscode.Uri; fileName?: string; format?: string; notice?: string }>;
} = require('./screenExportUi.js');
// Batch export of the screen previews (E5f): every record and every DSPSIZ as SVG, HTML and text, plus an index page. Pure JS
// that takes the parsed display file and the two file calls; no webview is needed.
const ScreenBatch: {
  INDEX_NAME: string;
  prepare(model: any, opts: { engine: any; memberName: string; themeName: string; ruler: boolean; textStyle: string }): {
    folder: string;
    total: number;
    entries: Array<{ status: string }>;
  };
  run(
    plan: any,
    api: { createDirectory(folder: string): Thenable<void> | void; writeFile(folder: string, name: string, text: string): Thenable<void> | void },
    hooks: { isCancelled(): boolean; onProgress(done: number, total: number, label: string): void }
  ): Promise<{ folder: string; written: string[]; failed: Array<{ name: string; error: string }>; cancelled: boolean; skipped: number; indexWritten: boolean }>;
} = require('./screenBatch.js');
// Editor-side diagnostics (E1b): the one DiagnosticCollection every iSDA diagnostic goes through. Pure JS that takes
// the vscode API as an argument, so it has fake-API tests; ddsDiagnostics.js (E1a) does the analysing.
const DiagnosticsHub: {
  createHub(
    vscodeApi: any,
    options: {
      shouldAnalyze(document: vscode.TextDocument): boolean;
      shouldAnalyzeSfgr?(document: vscode.TextDocument): boolean;
      getSettings(): { enable: boolean; severity: unknown };
      onInternalErrors?(uri: vscode.Uri, errors: string[]): void;
    }
  ): {
    collection: vscode.DiagnosticCollection;
    start(): void;
    dispose(): void;
    refresh(document: vscode.TextDocument): void;
    refreshAll(): void;
    setSource(uri: vscode.Uri, source: string, diagnostics: vscode.Diagnostic[]): void;
    clearSource(uri: vscode.Uri, source: string): void;
    setTrackedSource(uri: vscode.Uri, source: string, diagnostics: CompilePlainDiagnostic[]): void;
    clearTrackedSource(uri: vscode.Uri, source: string): void;
    getTracked(uri: vscode.Uri): CompilePlainDiagnostic[];
    onDidChangeTracked(listener: (uri: vscode.Uri, diagnostics: CompilePlainDiagnostic[], reason: 'set' | 'edit' | 'close') => void): { dispose(): void };
  };
} = require('./diagnosticsHub.js');
// Compile messages (E2b, E2c, E2i, E2d): a failed CRTDSPF / CRTS36DSPF becomes diagnostics on the lines of the source.
type CompilePlainDiagnostic = { line: number; column: number; endColumn: number; severity: string; message: string; code?: string; source: string; fileLevel?: boolean };
const CompileListing: {
  beginCompile(connection: any): Promise<{ since: string | null; user: string | null }>;
} = require('./compileListing.js');
const CompileDiagnostics: {
  collectCompileFeedback(
    connection: any,
    opts: { fileName: string; source: string; sourceText: string; mark: { since: string | null; user: string | null } | null; commandText: string },
    hooks?: { ensureLibrary?: (connection: any) => Promise<string | null> }
  ): Promise<{
    ok: boolean;
    via: 'listing' | 'command';
    source: string;
    raw: string;
    diagnostics: CompilePlainDiagnostic[];
    mapped: number;
    fileLevel: number;
    listing: { ok: boolean; reason: string | null; error: string | null } | null;
    error?: string;
  }>;
} = require('./compileDiagnostics.js');
// Menu compile steps (E2f): the CRTMNU sequence as a list of steps with a report per step.
type MenuStepResult = { phase: string; verb: string; label: string; command: string; status: string; code: number | null; text: string; messages: { msgId: string; text: string }[]; alsoTried?: MenuStepResult };
type MenuCompileReport = { ok: boolean; steps: MenuStepResult[]; failed: MenuStepResult | null; phases: { phase: string; status: string; total: number; ok: number; failed: number; skipped: number }[] };
const MenuCompileSteps: {
  DIAGNOSTIC_SOURCES: string[];
  planSteps(opts: { library: string; objectName: string; srcFile: string; memberName: string; commands: { optionNumber: string; numberValue: any; command: string }[] }): any[];
  runSteps(connection: any, steps: any[], hooks?: { onStep?: (step: any, index: number, total: number) => void }): Promise<MenuCompileReport>;
  failureText(report: MenuCompileReport): string;
  stepMessage(step: MenuStepResult): string;
  formatReport(report: MenuCompileReport, options?: { title?: string }): string;
  toDiagnostics(report: MenuCompileReport, options?: { firstLineLength?: number }): { source: string; diagnostics: CompilePlainDiagnostic[] } | null;
} = require('./menuCompileSteps.js');
// Keyword hover (E1c): pure lookup in ddsHover.js, data built into dist/keywordHoverData.json at build time.
const DdsHover: {
  createProvider(
    vscodeApi: any,
    options: {
      getSettings(): { enable: boolean };
      shouldHover(document: vscode.TextDocument): boolean;
      loadData(): unknown;
      spec: unknown;
    }
  ): vscode.HoverProvider;
} = require('./ddsHover.js');
const HoverKeywordSpec: unknown = require('./keywordSpec.js');
// E11j4: quick-fixes for the E11j1 problems of SFGR source (pure module; the provider takes the API as an argument).
const SfgrQuickFix: {
  createProvider(
    api: unknown,
    options: {
      getSettings: () => { enable: boolean };
      shouldProvide: (document: vscode.TextDocument) => boolean;
    }
  ): vscode.CodeActionProvider;
} = require('./sfgrQuickFix.js');
// E11j3: outline and go to definition on SFGR source (pure module; the provider takes the API as an argument).
const SfgrSymbols: {
  createProvider(
    api: unknown,
    options: {
      getSettings: () => { outline: boolean; definition: boolean };
      shouldProvide: (document: vscode.TextDocument) => boolean;
    }
  ): vscode.DocumentSymbolProvider & vscode.DefinitionProvider;
} = require('./sfgrSymbols.js');
// E11j2: hover on the columns of SFGR source (pure lookup in sfgrHover.js).
const SfgrHover: {
  createProvider(
    vscodeApi: any,
    options: {
      getSettings(): { enable: boolean };
      shouldHover(document: vscode.TextDocument): boolean;
    }
  ): vscode.HoverProvider;
} = require('./sfgrHover.js');
// E13e: the file definition members of a WSU program.
const SfgrWsuFiles: {
  members(text: string): string[];
  matching(wanted: string[], names: string[], own: string): string[];
} = require('./sfgrWsuFiles.js');
// E13f: the isda.sfgr.dialect setting (the parser instance every SFGR module of the host uses).
const SfgrParser: { setForcedDialect(value: unknown): void } = require('./sfgrParser.js');
const sfgrDialectSetting = () => vscode.workspace.getConfiguration('isda').get<string>('sfgr.dialect', 'auto');
// E11b: tells System/36 SFGR source (DSPF36) from DDS, so the DDS tooling below leaves SFGR alone.
const SourceKind: {
  isSfgrSource(pathOrUri: string, text?: string | (() => string)): boolean;
} = require('./sourceKind.js');
// E11g1: System/36 SFGR source -> the same record and field model the DDS parser gives.
const SfgrModel: { buildModel(source: string): ReturnType<typeof parseDspf> } = require('./sfgrModel.js');
// E1d: keyword completion (pure module; the provider takes the API as an argument)
// E1e: outline and go to definition (pure module; the provider takes the API as an argument)
const DdsOutline: {
  createProvider(
    api: unknown,
    options: {
      getSettings: () => { outline: boolean; definition: boolean };
      shouldProvide: (document: vscode.TextDocument) => boolean;
    }
  ): vscode.DocumentSymbolProvider & vscode.DefinitionProvider;
} = require('./ddsOutline.js');
const DdsCompletion: {
  createProvider(
    api: unknown,
    options: {
      getSettings: () => { enable: boolean; filterByRules: boolean };
      shouldComplete: (document: vscode.TextDocument) => boolean;
      loadData: () => unknown;
      spec: unknown;
    }
  ): vscode.CompletionItemProvider;
} = require('./ddsCompletion.js');
const DdsQuickFix: {
  createProvider(
    api: unknown,
    options: {
      getSettings: () => { enable: boolean; openInDesigner: boolean };
      getEditSettings: () => { keepRemoved: boolean; tracking: { enabled: boolean; tag: string; position: 'end' | 'sequence' } };
      shouldProvide: (document: vscode.TextDocument) => boolean;
      designerViewType: (document: vscode.TextDocument) => string | null;
    }
  ): vscode.CodeActionProvider;
} = require('./ddsQuickFix.js');
// Column aids (E1g): the fixed DDS columns drawn on the line the cursor is on, with a hover per column. Off by default.
const DdsColumnAids: {
  createHoverProvider(
    api: unknown,
    options: {
      getSettings: () => { enable: boolean };
      shouldProvide: (document: vscode.TextDocument) => boolean;
      getActiveLine: (document: vscode.TextDocument) => number;
    }
  ): vscode.HoverProvider;
  createController(
    api: unknown,
    options: { getSettings: () => { enable: boolean }; shouldProvide: (document: vscode.TextDocument) => boolean }
  ): { refresh(editor: vscode.TextEditor): void; refreshAll(): void; dispose(): void };
} = require('./ddsColumnAids.js');
// Same reasoning as MnuCmdEngine/DspfEngine above: plain dependency-free JS
// shared verbatim with the webview. buildTypedRecordPlan is the "+ Add
// record" wizard's own record-type decision table (what keywords/companion
// SFLCTL record/hidden fields each of the 9 real-SDA record types needs) -
// reused here for "Create New Display File"'s record-type picker so the two
// entry points can never silently drift into different starter DDS for the
// same type.
const WebviewClientHelpers: {
  RECORD_TYPES: Array<{ value: string; label: string }>;
  isSflFamilyRecordType(type: string): boolean;
  buildTypedRecordPlan(
    type: string,
    name: string,
    sflctlName: string | null,
    windowDepValue: string | null,
    sflmsgOpts: { line: number; keyName: string; queueName: string; use276: boolean } | null
  ): { mainKeywords: any[]; dependent: { name: string; keywords: any[] } | null; extraFields: Array<{ name: string; usage: string; keywords: any[] }> } | null;
} = require('./webviewClientHelpers.js');

// Matches local .dspf/.mnudds/.mnucmd files by extension/language, PLUS
// remote IBM i source members and IFS streamfiles opened through Code for i
// (scheme 'member' / 'streamfile' - see
// https://codefori.github.io/docs/dev/examples/). Those don't reliably carry
// a matching resourceExtname in every case, so the scheme match is
// intentionally broader at THIS selector stage; isLikelyDisplayFile()/
// isLikelyMenuFile() below narrow it back down to the specific source types
// this task exists to design (DSPF/DSPF38/DSPF36 for the screen designer,
// MNUDDS/MNUCMD for the menu designer), keeping the CodeLens from firing on
// unrelated member types (RPGLE, CLLE, PF, ...) the way it used to (Task L-40).
// 'dds.dspf' is the language ID the (optional) companion "IBMi Languages"
// extension assigns to display-file source specifically - verified against
// its package.json rather than assumed, since e.g. plain '.pf'/'.dds' map to
// 'dds.pf' (physical files, not display files) and would be the wrong match.
// A MNUDDS member is *also* plain DDS (see isLikelyMenuFile), so it's matched
// by 'dds.dspf' too when the IBMi Languages extension is present.
const DDS_LANGUAGE_SELECTOR: vscode.DocumentSelector = [
  { scheme: 'file', pattern: '**/*.{dspf,DSPF,dspf38,dspf36,mnudds,MNUDDS,mnucmd,MNUCMD}' },
  { language: 'dds.dspf' },
  { scheme: 'member' },
  { scheme: 'streamfile' },
];

// The IBM i source-type names (case-insensitive) that gate each designer's
// CodeLens - see getDocumentSourceType() and Task L-40 in LIMITATIONS-PLAN.md.
const DISPLAY_SOURCE_TYPES = new Set(['DSPF', 'DSPF38', 'DSPF36']);
const MENU_SOURCE_TYPE = 'MNUDDS';
const MENU_COMMAND_SOURCE_TYPE = 'MNUCMD';

/**
 * Extracts the IBM i source-type attribute a document's URI carries as its
 * extension, uppercased. For a `member:` scheme URI (.../LIBRARY/FILE/NAME.TYPE)
 * this IS the real source-type attribute, same convention parseMemberUri()
 * and getMenuCommandMemberUri() already rely on. For `file:`/`streamfile:`
 * scheme URIs it's the ordinary file extension, which this project already
 * treats as a type-alike (see compileDspf()'s own branch on a member's
 * '.dspf36' extension to pick CRTS36DSPF over CRTDSPF). Returns null when no
 * extension is present to key off of (e.g. a member URI with a bare name, or
 * an 'untitled:' document) - callers fall back to content-based sniffing in
 * that case, same as before Task L-40 narrowed the type-known case.
 */
function getDocumentSourceType(uri: vscode.Uri): string | null {
  const last = uri.path.split('/').pop() || '';
  const dot = last.lastIndexOf('.');
  if (dot <= 0) return null;
  return last.slice(dot + 1).toUpperCase();
}

// Shared between the DSPF and menu designers, so toggling the UI style in
// either one is reflected in the other next time it's opened. Defaults to
// 'modern' - the animation/focus/spacing layer added on top of the original
// (now 'classic') look - with a one-click way back via #uiStyleToggle in
// each webview.
const UI_STYLE_KEY = 'isda.uiStyle';
// Independent of UI_STYLE_KEY - a theme picked in either style is
// remembered when switching to the other (Task L56: the accent color
// picker now themes classic UI's own screen-default color too, not just
// modern's panel chrome, so this is no longer a "modern-only" setting).
const UI_THEME_KEY = 'isda.uiTheme';

function getUiStyle(context: vscode.ExtensionContext): string {
  return context.globalState.get<string>(UI_STYLE_KEY, 'modern');
}

function getUiTheme(context: vscode.ExtensionContext): string {
  return context.globalState.get<string>(UI_THEME_KEY, 'green');
}

// Task E5e - the open designers, so the iSDA: Export Screen Preview command can ask the one in front for its screen.
const exportDesigners = new Set<{ panel: vscode.WebviewPanel; document: vscode.TextDocument }>();

function getExportSettings() {
  const cfg = vscode.workspace.getConfiguration('isda');
  return ScreenExportUi.readSettings((key, fallback) => cfg.get('export.' + key, fallback as any));
}

function sendExportSettings(webview: vscode.Webview): void {
  void webview.postMessage({ type: ScreenExportUi.SETTINGS_TYPE, ...getExportSettings() });
}

/** The page built an export (a file's text or a PNG) or copied an image; this side asks where to save it or copies the text. */
async function handleExportScreen(document: vscode.TextDocument, msg: any): Promise<void> {
  try {
    const name = document.uri.path.split('/').pop() || document.fileName.split(/[\\/]/).pop() || '';
    const folder = document.uri.scheme === 'file'
      ? document.uri.fsPath.replace(/[\\/][^\\/]*$/, '')
      : vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const result = await ScreenExportUi.handleMessage(
      {
        showSaveDialog: (options) => {
          const isAbsolute = /^([A-Za-z]:)?[\\/]/.test(options.defaultPath);
          const defaultUri = isAbsolute ? vscode.Uri.file(options.defaultPath) : undefined;
          return vscode.window.showSaveDialog({ defaultUri, filters: options.filters, saveLabel: options.saveLabel });
        },
        writeFile: (target, bytes) => vscode.workspace.fs.writeFile(target, bytes),
        writeClipboardText: (text) => vscode.env.clipboard.writeText(text),
      },
      ScreenExportUi.withFileBase(msg, name),
      { defaultFolder: folder }
    );
    if (result.done === 'saved') {
      const saved = (result.target as vscode.Uri).path.split('/').pop() || result.fileName || 'the file';
      vscode.window.showInformationMessage('iSDA: Saved the screen preview as ' + saved + '.' + (result.notice ? ' ' + result.notice : ''));
    } else if (result.done === 'copied') {
      vscode.window.showInformationMessage('iSDA: Copied the screen preview to the clipboard' + (result.format === 'png' ? ' as an image.' : '.'));
    }
  } catch (err) {
    vscode.window.showErrorMessage('iSDA: Could not export the screen preview: ' + (err instanceof Error ? err.message : String(err)));
  }
}

/** The designer the export commands act on: the active one, else the only visible one, else none. */
function findExportDesigner(): { panel: vscode.WebviewPanel; document: vscode.TextDocument } | undefined {
  const open = Array.from(exportDesigners);
  return open.find((d) => d.panel.active) || (open.filter((d) => d.panel.visible).length === 1 ? open.find((d) => d.panel.visible) : undefined);
}

/** Task E5f - every record and every DSPSIZ of the designer's file, into MEMBER-screens in a folder the user picks. */
async function exportAllScreenPreviews(context: vscode.ExtensionContext): Promise<void> {
  const target = findExportDesigner();
  if (!target) {
    vscode.window.showWarningMessage('iSDA: Open a display file or a menu in the iSDA designer first, then export its screen previews.');
    return;
  }
  const document = target.document;
  const memberName = document.uri.path.split('/').pop() || document.fileName.split(/[\\/]/).pop() || 'display-file';
  try {
    const settings = getExportSettings();
    const plan = ScreenBatch.prepare(isSfgrDocument(document) ? SfgrModel.buildModel(document.getText()) : parseDspf(document.getText()), { engine: DspfEngine, memberName, themeName: getUiTheme(context), ruler: settings.ruler, textStyle: settings.textStyle });
    if (plan.entries.length === 0) {
      vscode.window.showWarningMessage('iSDA: There is no record format in this file to export.');
      return;
    }
    const localFolder = document.uri.scheme === 'file' ? document.uri.fsPath.replace(/[\\/][^\\/]*$/, '') : vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      defaultUri: localFolder ? vscode.Uri.file(localFolder) : undefined,
      openLabel: 'Export screens here',
      title: 'iSDA: Export all screen previews of ' + memberName + ' into a folder named ' + plan.folder,
    });
    if (!picked || picked.length === 0) return;
    const dirUri = vscode.Uri.joinPath(picked[0], plan.folder);
    let exists = false;
    try { await vscode.workspace.fs.stat(dirUri); exists = true; } catch { exists = false; }
    if (exists) {
      const answer = await vscode.window.showWarningMessage(
        'iSDA: The folder ' + plan.folder + ' already exists there. Files with the same names are replaced; other files are left alone.',
        { modal: true },
        'Replace'
      );
      if (answer !== 'Replace') return;
    }
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'iSDA: Exporting screen previews of ' + memberName, cancellable: true },
      (progress, token) => {
        let last = 0;
        return ScreenBatch.run(
          plan,
          {
            createDirectory: () => vscode.workspace.fs.createDirectory(dirUri),
            writeFile: (_folder, name, text) => vscode.workspace.fs.writeFile(vscode.Uri.joinPath(dirUri, name), Buffer.from(text, 'utf8')),
          },
          {
            isCancelled: () => !!token?.isCancellationRequested,
            onProgress: (done, total, label) => {
              const pct = Math.floor((done / total) * 100);
              progress.report({ increment: Math.max(0, pct - last), message: label + ' (' + done + ' of ' + total + ')' });
              last = Math.max(last, pct);
            },
          }
        );
      }
    );
    if (result.cancelled) {
      vscode.window.showWarningMessage('iSDA: Export cancelled. ' + result.written.length + ' file' + (result.written.length === 1 ? ' was' : 's were') + ' written to ' + plan.folder + '; no index page was made.');
    } else if (result.failed.length > 0) {
      vscode.window.showErrorMessage('iSDA: ' + result.failed.length + ' file' + (result.failed.length === 1 ? '' : 's') + ' could not be written to ' + plan.folder + ' (first: ' + result.failed[0].name + ': ' + result.failed[0].error + ').');
    } else {
      const shots = (result.written.length - (result.indexWritten ? 1 : 0)) / 3;
      const skipped = result.skipped > 0 ? ' ' + result.skipped + ' not shown at their size, listed in the index.' : '';
      const choice = await vscode.window.showInformationMessage('iSDA: Exported ' + shots + ' screen' + (shots === 1 ? '' : 's') + ' to ' + plan.folder + '.' + skipped, 'Reveal folder');
      if (choice === 'Reveal folder') void vscode.commands.executeCommand('revealFileInOS', dirUri);
    }
  } catch (err) {
    vscode.window.showErrorMessage('iSDA: Could not export the screen previews: ' + (err instanceof Error ? err.message : String(err)));
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const provider = new DspfDesignerEditorProvider(context);
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(DspfDesignerEditorProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
      // Text-backed documents: VS Code owns save/revert/undo entirely through the
      // normal TextDocument mechanism once we edit via WorkspaceEdit, so there's
      // no custom backup/serialization to implement here.
      supportsMultipleEditorsPerDocument: false,
    })
  );

  const menuProvider = new MenuDesignerEditorProvider(context);
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(MenuDesignerEditorProvider.viewType, menuProvider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: false,
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('dspfDesigner.openPreview', () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showWarningMessage('Open a DDS display file source (.dspf) first.');
        return;
      }
      openDesigner(editor.document.uri);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('dspfDesigner.openMenuPreview', () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showWarningMessage('Open a menu source (MNUDDS) first.');
        return;
      }
      const uri = editor.document.uri;
      if (getDocumentSourceType(uri) === MENU_COMMAND_SOURCE_TYPE) {
        const menuUri = getMenuSourceUriFromCommandUri(uri);
        if (!menuUri) {
          const name = uri.path.split('/').pop() || uri.path;
          vscode.window.showWarningMessage(
            `iSDA: couldn't find the menu paired with ${name} - expected a "<menu>QQ" name.`
          );
          return;
        }
        openMenuDesigner(menuUri);
        return;
      }
      openMenuDesigner(uri);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('dspfDesigner.compileMenu', (targetUri?: vscode.Uri) => {
      const uri = targetUri || vscode.window.activeTextEditor?.document.uri;
      if (!uri) {
        vscode.window.showWarningMessage('Open a menu source (MNUDDS) first.');
        return;
      }
      return compileMenu(uri);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('dspfDesigner.compileDspf', (targetUri?: vscode.Uri) => {
      const uri = targetUri || vscode.window.activeTextEditor?.document.uri;
      if (!uri) {
        vscode.window.showWarningMessage('Open a display file source (DSPF) first.');
        return;
      }
      return compileDspf(uri);
    })
  );

  // Task E5e - exports the current record of the designer in front, in its current indicator state, in the default format
  // (isda.export.defaultFormat). The designer builds the file; handleExportScreen asks where it goes.
  context.subscriptions.push(
    vscode.commands.registerCommand('dspfDesigner.exportScreenPreview', () => {
      const target = findExportDesigner();
      if (!target) {
        vscode.window.showWarningMessage('iSDA: Open a display file or a menu in the iSDA designer first, then export its screen preview.');
        return;
      }
      void target.panel.webview.postMessage({ type: ScreenExportUi.REQUEST_TYPE });
    })
  );

  // Task E5f - the whole file at once (the designer in front, as for Export Screen Preview).
  context.subscriptions.push(vscode.commands.registerCommand('dspfDesigner.exportAllScreenPreviews', () => exportAllScreenPreviews(context)));

  context.subscriptions.push(vscode.commands.registerCommand('dspfDesigner.createNewDspf', (targetUri?: vscode.Uri) => createNewDspf(targetUri)));

  context.subscriptions.push(vscode.commands.registerCommand('dspfDesigner.createNewMenu', (targetUri?: vscode.Uri) => createNewMenu(targetUri)));

  // Convenience: an editor title button when the active file looks like a DSPF or
  // MNUDDS source. Both lenses can appear together - a menu source IS a display
  // file (see isLikelyMenuFile), so offering both designers is intentional, not a bug.
  context.subscriptions.push(
    vscode.languages.registerCodeLensProvider(DDS_LANGUAGE_SELECTOR, {
      provideCodeLenses(document) {
        const range = new vscode.Range(0, 0, 0, 0);
        const lenses: vscode.CodeLens[] = [];
        if (isLikelyDisplayFile(document)) {
          lenses.push(
            new vscode.CodeLens(range, {
              title: '$(open-preview) Open Screen Design',
              command: 'dspfDesigner.openPreview',
            })
          );
        }
        if (isLikelyMenuFile(document)) {
          lenses.push(
            new vscode.CodeLens(range, {
              title: '$(list-selection) Open Menu Design',
              command: 'dspfDesigner.openMenuPreview',
            })
          );
        }
        return lenses;
      },
    })
  );

  // E1b: rule violations in the Problems panel for DDS sources opened in the text editor. A MNUCMD member is
  // not DDS (it is the option-to-command mapping), so it is left out; everything else the CodeLens treats as a
  // display or menu source is analysed.
  const diagnosticsHub = DiagnosticsHub.createHub(vscode, {
    shouldAnalyze: isDdsTextDocument,
    shouldAnalyzeSfgr: isSfgrTextDocument, // E11j1
    getSettings: () => {
      const config = vscode.workspace.getConfiguration('isda');
      return { enable: config.get<boolean>('diagnostics.enable', true), severity: config.get<unknown>('diagnostics.severity', {}) };
    },
    onInternalErrors: (uri, errors) => console.warn('iSDA diagnostics: a rule failed on ' + uri.toString() + ': ' + errors.join('; ')),
  });
  SfgrParser.setForcedDialect(sfgrDialectSetting());
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (!e.affectsConfiguration('isda.sfgr.dialect')) return;
    SfgrParser.setForcedDialect(sfgrDialectSetting());
    diagnosticsHub.refreshAll();
  }));
  diagnosticsHub.start();
  context.subscriptions.push(diagnosticsHub);
  // E2d: compile messages join the same collection (source CRTDSPF / CRTS36DSPF) and the same Problems panel.
  compileHub = diagnosticsHub;
  context.subscriptions.push({
    dispose: () => {
      compileHub = null;
      if (compileChannel && typeof compileChannel.dispose === 'function') compileChannel.dispose();
      compileChannel = null;
    },
  });

  // E11j2: hover on SFGR source, the same setting. Registered before the DDS keyword hover below, which never answers on SFGR.
  context.subscriptions.push(
    vscode.languages.registerHoverProvider(
      DDS_LANGUAGE_SELECTOR,
      SfgrHover.createProvider(vscode, {
        getSettings: () => ({ enable: vscode.workspace.getConfiguration('isda').get<boolean>('hover.enable', true) }),
        shouldHover: isSfgrTextDocument,
      })
    )
  );

  // E1c: keyword hover over the same documents. The data file is read on the first hover, not at start-up.
  context.subscriptions.push(
    vscode.languages.registerHoverProvider(
      DDS_LANGUAGE_SELECTOR,
      DdsHover.createProvider(vscode, {
        getSettings: () => ({ enable: vscode.workspace.getConfiguration('isda').get<boolean>('hover.enable', true) }),
        shouldHover: isDdsTextDocument,
        loadData: () => JSON.parse(fs.readFileSync(path.join(__dirname, 'keywordHoverData.json'), 'utf8')),
        spec: HoverKeywordSpec,
      })
    )
  );

  // E1d: keyword completion over the same documents; it reads the hover's data file, once, on the first request.
  let completionData: unknown = null;
  context.subscriptions.push(
    vscode.languages.registerCompletionItemProvider(
      DDS_LANGUAGE_SELECTOR,
      DdsCompletion.createProvider(vscode, {
        getSettings: () => ({
          enable: vscode.workspace.getConfiguration('isda').get<boolean>('completion.enable', true),
          filterByRules: vscode.workspace.getConfiguration('isda').get<boolean>('completion.filterByRules', true),
        }),
        shouldComplete: isDdsTextDocument,
        loadData: () => {
          if (!completionData) completionData = JSON.parse(fs.readFileSync(path.join(__dirname, 'keywordHoverData.json'), 'utf8'));
          return completionData;
        },
        spec: HoverKeywordSpec,
      })
    )
  );

  // E11j3: the outline and go to definition for SFGR source, with the same two settings. Registered before the DDS
  // ones below, which never answer on SFGR.
  const sfgrSymbolProvider = SfgrSymbols.createProvider(vscode, {
    getSettings: () => ({
      outline: vscode.workspace.getConfiguration('isda').get<boolean>('outline.enable', true),
      definition: vscode.workspace.getConfiguration('isda').get<boolean>('definition.enable', true),
    }),
    shouldProvide: isSfgrTextDocument,
  });
  context.subscriptions.push(
    vscode.languages.registerDocumentSymbolProvider(DDS_LANGUAGE_SELECTOR, sfgrSymbolProvider, { label: 'I-SDA SFGR' }),
    vscode.languages.registerDefinitionProvider(DDS_LANGUAGE_SELECTOR, sfgrSymbolProvider)
  );

  // E1e: the outline (Outline view, breadcrumbs, Go to Symbol) and go to definition on a record-format name in
  // SFLCTL(...), WINDOW(...) and MNUBARCHC(...), over the same documents.
  const outlineProvider = DdsOutline.createProvider(vscode, {
    getSettings: () => ({
      outline: vscode.workspace.getConfiguration('isda').get<boolean>('outline.enable', true),
      definition: vscode.workspace.getConfiguration('isda').get<boolean>('definition.enable', true),
    }),
    shouldProvide: isDdsTextDocument,
  });
  context.subscriptions.push(
    vscode.languages.registerDocumentSymbolProvider(DDS_LANGUAGE_SELECTOR, outlineProvider, { label: 'I-SDA DDS' }),
    vscode.languages.registerDefinitionProvider(DDS_LANGUAGE_SELECTOR, outlineProvider)
  );

  // E11j4 / E12c: quick-fixes for the SFGR problems (a value out of range, a missing continuation line, a duplicate name,
  // an H after a D, ignored keys in a key mask, a field past the last row) and the fix-all over the file
  // (source.fixAll.isda, which the editor's own source.fixAll asks for), with the same setting. Registered before the DDS
  // ones below, which never answer on SFGR.
  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider(
      DDS_LANGUAGE_SELECTOR,
      SfgrQuickFix.createProvider(vscode, {
        getSettings: () => ({ enable: vscode.workspace.getConfiguration('isda').get<boolean>('quickFix.enable', true) }),
        shouldProvide: isSfgrTextDocument,
      }),
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix, vscode.CodeActionKind.SourceFixAll.append('isda')] }
    )
  );

  // E1f: quick-fixes for the E1b diagnostics (remove the conflicting keyword, add a missing companion, open in the
  // designer). The edits go through the same writer the designers use and follow the same modification-tracking and
  // keep-removed-lines settings, so a fix keeps the source the way a designer edit would.
  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider(
      DDS_LANGUAGE_SELECTOR,
      DdsQuickFix.createProvider(vscode, {
        getSettings: () => {
          const config = vscode.workspace.getConfiguration('isda');
          return { enable: config.get<boolean>('quickFix.enable', true), openInDesigner: config.get<boolean>('quickFix.openInDesigner', true) };
        },
        getEditSettings: () => {
          const tracking = getModTrackingConfig();
          return { keepRemoved: tracking.keepRemoved, tracking: { enabled: tracking.enabled, tag: tracking.tag, position: tracking.position } };
        },
        shouldProvide: isDdsTextDocument,
        designerViewType: (document: vscode.TextDocument) =>
          isLikelyMenuFile(document) ? MenuDesignerEditorProvider.viewType : isLikelyDisplayFile(document) ? DspfDesignerEditorProvider.viewType : null,
      }),
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
    )
  );

  // E1g: column aids on the active line (bands plus a hover per column), switched by isda.columnAids.enable (default off).
  const columnAidsSettings = () => ({ enable: vscode.workspace.getConfiguration('isda').get<boolean>('columnAids.enable', false) });
  const columnAids = DdsColumnAids.createController(vscode, { getSettings: columnAidsSettings, shouldProvide: isDdsTextDocument });
  context.subscriptions.push(columnAids);
  context.subscriptions.push(
    vscode.languages.registerHoverProvider(
      DDS_LANGUAGE_SELECTOR,
      DdsColumnAids.createHoverProvider(vscode, {
        getSettings: columnAidsSettings,
        shouldProvide: isDdsTextDocument,
        getActiveLine: (document: vscode.TextDocument) => {
          const editor = vscode.window.activeTextEditor;
          return editor && editor.document === document ? editor.selection.active.line : -1;
        },
      })
    )
  );
  columnAids.refreshAll();
}

// E11b: System/36 SFGR source (a DSPF36 member or .dspf36 file) is not DDS. The source type decides; the text is read
// only when the type does not (see sourceKind.js). Takes anything with a uri, so a test double without getText works.
function isSfgrDocument(document: { uri: vscode.Uri; getText?: () => string }): boolean {
  return SourceKind.isSfgrSource(document.uri.path, () => (typeof document.getText === 'function' ? document.getText() : ''));
}

// A display-file or menu source opened in the text editor: what the diagnostics and the hover work on. A MNUCMD
// member is not DDS (it is the option-to-command mapping), so it is left out.
function isDdsTextDocument(document: vscode.TextDocument): boolean {
  return (
    vscode.languages.match(DDS_LANGUAGE_SELECTOR, document) > 0 &&
    !isSfgrDocument(document) &&
    getDocumentSourceType(document.uri) !== MENU_COMMAND_SOURCE_TYPE &&
    (isLikelyDisplayFile(document) || isLikelyMenuFile(document))
  );
}

// E11j1: System/36 SFGR source opened in the text editor: the Problems panel runs the SFGR rules on it (never the DDS ones).
function isSfgrTextDocument(document: vscode.TextDocument): boolean {
  return vscode.languages.match(DDS_LANGUAGE_SELECTOR, document) > 0 && isSfgrDocument(document);
}

// DDS display files declare record formats with 'R' in column 17; a quick,
// cheap heuristic rather than a full parse just to decide whether to show the
// CodeLens. Used only when the document's source type can't be determined
// (see getDocumentSourceType) or is itself a DSPF-family type - a menu screen
// IS a display file, so this is also isLikelyMenuFile's own fallback signal.
function hasDisplayFileShapedContent(document: vscode.TextDocument): boolean {
  const text = document.getText();
  return /^.{16}R\s+\S/m.test(text) || /DSPSIZ\(/i.test(text);
}

function isLikelyDisplayFile(document: vscode.TextDocument): boolean {
  if (isSfgrDocument(document)) return true; // E11g1: System/36 SFGR source is a display file the designer reads (as a viewer for now)
  const type = getDocumentSourceType(document.uri);
  // A known, non-DSPF-family type (RPGLE, CLLE, PF, ...) is a hard no,
  // regardless of what the content happens to look like (Task L-40 - this is
  // the actual narrowing; before this, ANY member/streamfile whose content
  // coincidentally matched the regexes below got the CodeLens).
  if (type) return DISPLAY_SOURCE_TYPES.has(type);
  // No extension to key off of at all - fall back to the original content sniff.
  return hasDisplayFileShapedContent(document);
}

/**
 * An IBM i SDA-style menu (MNUDDS source) is *plain DDS* - CRTMNU just compiles
 * it into a *DSPF like any other display file - so there's no structural marker
 * that says "this is a menu" the way e.g. a MSGF source would declare its type.
 * The one thing that reliably distinguishes a menu screen, absent a MNUDDS
 * source type, is that it lays its options out as constants shaped like
 * "1. Do a thing" / "12) Do a thing" - each of those numbers is what the
 * companion MNUCMD member's option-to-command mapping keys off of (see
 * mnuCmdEngine.js). Two or more such constants is a good enough signal to
 * offer the menu designer without false-triggering on ordinary numbered lists
 * that occasionally show up on non-menu screens.
 * A MNUCMD source (the companion option-to-command mapping file, not DDS at
 * all) also gets the lens - see getMenuSourceUriFromCommandUri() and the
 * 'dspfDesigner.openMenuPreview' command, which resolve it to its paired
 * MNUDDS member/file and open THAT in the designer, rather than trying to
 * parse MNUCMD's own non-DDS content (Task L-40).
 */
function isLikelyMenuFile(document: vscode.TextDocument): boolean {
  if (isSfgrDocument(document)) return false; // E11b
  const type = getDocumentSourceType(document.uri);
  if (type === MENU_SOURCE_TYPE) return true;
  if (type === MENU_COMMAND_SOURCE_TYPE) return true;
  // A known type that's neither MNUDDS/MNUCMD nor DSPF-family - hard no
  // (Task L-40's narrowing; a menu screen must at least look like a display
  // file before the numbered-option sniff below even applies).
  if (type && !DISPLAY_SOURCE_TYPES.has(type)) return false;
  if (!hasDisplayFileShapedContent(document)) return false;
  const matches = document.getText().match(/'\s*\d{1,2}[.)]\s+\S/g);
  return !!matches && matches.length >= 2;
}

/**
 * SDA stores a menu's option-to-command mapping in a companion source member
 * named "<menu>QQ", type MNUCMD, in the SAME source file/library as the MNUDDS
 * member (see https://wiki.midrange.com/index.php/Create_Menu_Message_FIle_(UTMNUMSGF)
 * and CHANGELOG for how this was confirmed). For a remote `member:` scheme
 * document that's a literal derivation of the real IBM i naming convention.
 * For a local `file:` scheme document, or a Code for i IFS `streamfile:`
 * scheme document, there's no equivalent IBM i source-member convention to
 * derive from (streamfiles aren't source members - they don't have a
 * companion "<n>QQ" member the way a MNUDDS source member does), so both use
 * the closest local analogue instead: a sibling file in the same directory
 * named `<basename>QQ.mnucmd` (lowercase, matching how `.mnudds` itself is
 * used locally) - e.g. `MYMENU.mnudds` pairs with `MYMENUQQ.mnucmd` next to
 * it. Returns null for anything else (there's no equivalent workspace
 * convention for other schemes, e.g. `untitled:` has no directory to place a
 * sibling in), which callers treat as "nowhere to save option commands for
 * this document".
 */
function getMenuCommandMemberUri(uri: vscode.Uri): vscode.Uri | null {
  if (uri.scheme === 'member') {
    const segments = uri.path.split('/').filter(Boolean);
    if (segments.length < 3) return null; // not a well-formed .../LIBRARY/FILE/NAME.TYPE member path
    const last = segments[segments.length - 1];
    const dot = last.lastIndexOf('.');
    if (dot <= 0) return null; // no source type to key off of
    const name = last.slice(0, dot);
    const newSegments = segments.slice(0, -1).concat(`${name}QQ.MNUCMD`);
    return uri.with({ path: '/' + newSegments.join('/') });
  }
  if (uri.scheme === 'file' || uri.scheme === 'streamfile') {
    // IFS streamfiles (Code for i's 'streamfile' scheme) are real files with a
    // real path/extension, same shape as a local 'file' scheme URI - just
    // backed by a different FileSystemProvider (vscode.workspace.fs already
    // routes reads/writes through whichever provider owns the scheme, so no
    // extra branching is needed below this function). No IBM i naming
    // convention applies to streamfiles the way it does to source members, so
    // this reuses the same local-analogue sibling-file convention as 'file'.
    const lastSlash = uri.path.lastIndexOf('/');
    const dir = uri.path.slice(0, lastSlash + 1);
    const fileName = uri.path.slice(lastSlash + 1);
    const dot = fileName.lastIndexOf('.');
    if (dot <= 0) return null; // no extension to key off of
    const base = fileName.slice(0, dot);
    return uri.with({ path: dir + base + 'QQ.mnucmd' });
  }
  return null;
}

/**
 * Inverse of getMenuCommandMemberUri: given the MNUCMD companion source's own
 * URI, returns its paired MNUDDS menu source's URI, or null when the name
 * doesn't follow the "<menu>QQ" convention (nowhere reliable to resolve to).
 * Used so that when an MNUCMD member/file is the active editor, "Open Menu
 * Design" still opens the actual menu DESIGN rather than trying to parse
 * MNUCMD's own content (a completely different, non-DDS format) as if it
 * were the menu screen itself (Task L-40).
 */
function getMenuSourceUriFromCommandUri(uri: vscode.Uri): vscode.Uri | null {
  if (uri.scheme === 'member') {
    const segments = uri.path.split('/').filter(Boolean);
    if (segments.length < 3) return null;
    const last = segments[segments.length - 1];
    const m = /^(.+)QQ\.MNUCMD$/i.exec(last);
    if (!m) return null;
    const newSegments = segments.slice(0, -1).concat(`${m[1]}.MNUDDS`);
    return uri.with({ path: '/' + newSegments.join('/') });
  }
  if (uri.scheme === 'file' || uri.scheme === 'streamfile') {
    const lastSlash = uri.path.lastIndexOf('/');
    const dir = uri.path.slice(0, lastSlash + 1);
    const fileName = uri.path.slice(lastSlash + 1);
    const m = /^(.+)QQ\.mnucmd$/i.exec(fileName);
    if (!m) return null;
    return uri.with({ path: dir + m[1] + '.mnudds' });
  }
  return null;
}

// ---- E2d: compile messages in the editor ----------------------------------------------------------------------
let compileHub: {
  setTrackedSource(uri: vscode.Uri, source: string, diagnostics: CompilePlainDiagnostic[]): void;
  clearTrackedSource(uri: vscode.Uri, source: string): void;
  getTracked(uri: vscode.Uri): CompilePlainDiagnostic[];
  onDidChangeTracked(listener: (uri: vscode.Uri, diagnostics: CompilePlainDiagnostic[], reason: 'set' | 'edit' | 'close') => void): { dispose(): void };
} | null = null;
let compileChannel: vscode.OutputChannel | null = null;
/** The sources a compile can put diagnostics under; a compile of the member clears both, then sets the one that ran. */
const COMPILE_DIAGNOSTIC_SOURCES = ['CRTDSPF', 'CRTS36DSPF', ...MenuCompileSteps.DIAGNOSTIC_SOURCES];

function getCompileChannel(): vscode.OutputChannel | null {
  if (!compileChannel && typeof vscode.window.createOutputChannel === 'function') compileChannel = vscode.window.createOutputChannel('iSDA Compile');
  return compileChannel;
}

/** A compile of this member is starting (or it succeeded): the messages of the last one are no longer current. */
function clearCompileFeedback(uri: vscode.Uri): void {
  if (!compileHub) return;
  for (const source of COMPILE_DIAGNOSTIC_SOURCES) compileHub.clearTrackedSource(uri, source);
}

/**
 * A compile of `uri` failed. Gets the compile listing from the IBM i (fallback: the command's own error text), maps the
 * messages to the lines of `sourceText` and publishes them to the Problems panel; the raw text goes to the "iSDA Compile"
 * Output channel. Never throws. Returns what was published, or null when nothing could be.
 */
async function showCompileFeedback(
  connection: any,
  uri: vscode.Uri,
  opts: { fileName: string; source: string; sourceText: string; mark: { since: string | null; user: string | null } | null; commandText: string }
): Promise<{ via: 'listing' | 'command'; mapped: number; fileLevel: number } | null> {
  try {
    clearCompileFeedback(uri);
    const fb = await CompileDiagnostics.collectCompileFeedback(connection, opts, { ensureLibrary: ensureIsdaTempLibrary });
    if (!fb.ok) return null;
    if (compileHub) compileHub.setTrackedSource(uri, fb.source, fb.diagnostics);
    const channel = getCompileChannel();
    if (channel) {
      channel.clear();
      channel.appendLine(`=== ${opts.source} ${opts.fileName} - ${new Date().toLocaleString()} ===`);
      channel.appendLine(fb.via === 'listing' ? '(compile listing)' : `(the command's error text${fb.listing && fb.listing.reason ? '; the listing was not available: ' + fb.listing.reason : ''})`);
      channel.appendLine(fb.raw);
    }
    return { via: fb.via, mapped: fb.mapped, fileLevel: fb.fileLevel };
  } catch {
    return null;
  }
}

/**
 * E2f: a step of the menu compile other than the display file failed. Publishes its messages as file-level diagnostics under the
 * step's own source (CRTMSGF, ADDMSGD or CRTMNU) and writes the per-step report to the "iSDA Compile" Output channel.
 * Never throws. Returns what was published, or null when nothing could be.
 */
function showMenuStepFeedback(
  uri: vscode.Uri,
  report: MenuCompileReport,
  sourceText: string,
  menuName: string
): { mapped: number; fileLevel: number } | null {
  try {
    const firstLine = String(sourceText || '').split(/\r\n|\r|\n/)[0] || '';
    const d = MenuCompileSteps.toDiagnostics(report, { firstLineLength: firstLine.length });
    if (d && compileHub) compileHub.setTrackedSource(uri, d.source, d.diagnostics);
    const channel = getCompileChannel();
    if (channel) {
      channel.clear();
      channel.appendLine(MenuCompileSteps.formatReport(report, { title: `=== CRTMNU ${menuName} - ${new Date().toLocaleString()} ===` }));
    }
    return d ? { mapped: 0, fileLevel: d.diagnostics.length } : null;
  } catch {
    return null;
  }
}

/** The toast for a failed compile; when messages were published it also offers to open the Output channel. */
function showCompileFailureToast(text: string, published: { mapped: number; fileLevel: number } | null): void {
  if (!published) {
    vscode.window.showErrorMessage(text);
    return;
  }
  void Promise.resolve(vscode.window.showErrorMessage(text, 'Show Compile Output')).then((choice) => {
    if (choice === 'Show Compile Output' && compileChannel) compileChannel.show(true);
  });
}

/** E2e: what the designer is told about the compile messages: line, severity, code, text, whether they belong to a line. */
function postCompileMessages(webview: vscode.Webview, diagnostics: CompilePlainDiagnostic[], fresh: boolean): void {
  webview.postMessage({
    type: 'compileMessages',
    fresh,
    messages: diagnostics.map((d) => ({ line: d.line, column: d.column, severity: d.severity, code: d.code || '', message: d.message, source: d.source, fileLevel: !!d.fileLevel })),
  });
}

function compilePublishedNote(published: { mapped: number; fileLevel: number } | null): string {
  if (!published) return '';
  const total = published.mapped + published.fileLevel;
  if (total === 0) return '';
  return `\n\n${total} message${total === 1 ? '' : 's'} in the Problems panel (${published.mapped} on a source line).`;
}

/**
 * Breaks a `member:` scheme URI's path (`/LIBRARY/FILE/NAME.TYPE`, or with a
 * leading ASP name) into its parts, for building CL commands. See
 * getMemberUri in codefori/vscode-ibmi for the URI shape this mirrors.
 */
function parseMemberUri(uri: vscode.Uri): { library: string; file: string; name: string; extension: string } | null {
  if (uri.scheme !== 'member') return null;
  const segments = uri.path.split('/').filter(Boolean);
  if (segments.length < 3) return null;
  const last = segments[segments.length - 1];
  const dot = last.lastIndexOf('.');
  if (dot <= 0) return null;
  const file = segments[segments.length - 2];
  const library = segments[segments.length - 3];
  if (!file || !library) return null;
  return { library, file, name: last.slice(0, dot), extension: last.slice(dot + 1) };
}

/**
 * Compiles an SDA-style menu (CRTMNU) from the two source members iSDA edits.
 * Uses Code for i's `code-for-ibmi.runCommand` API (see
 * https://codefori.github.io/docs/dev/examples/#running-commands-with-the-user-library-list) -
 * NOT a shipped IBM utility for the display-file -> message-file step (there
 * isn't a universally-installed one; UTMNUMSGF, sometimes mentioned for this,
 * is a third-party MidrangeWiki tool most shops won't have) - instead it
 * rebuilds the message file directly with ADDMSGD, one message per option,
 * using the `USRnnnn` message ID format that TYPE(*DSPF) menus expect
 * (confirmed against an IBM support document - see README/CHANGELOG). The
 * message file is deleted and recreated each compile rather than diffed
 * against whatever IDs already happen to exist there, since idempotent
 * beats clever for a "compile" button. Every step's real IBM i error text is
 * surfaced verbatim (via CommandResult.stderr/stdout) rather than swallowed
 * or reworded, and the whole thing stops at the first failing step.
 */
async function compileMenu(uri: vscode.Uri): Promise<void> {
  const parsed = parseMemberUri(uri);
  if (!parsed) {
    vscode.window.showErrorMessage('iSDA: Compile Menu only works for a MNUDDS member opened from an IBM i connection (Code for i).');
    return;
  }
  const ext = vscode.extensions.getExtension('halcyontechltd.code-for-ibmi');
  if (!ext) {
    vscode.window.showErrorMessage(
      'iSDA: Compile Menu requires the Code for IBM i extension (halcyontechltd.code-for-ibmi) to be installed and connected.'
    );
    return;
  }
  // Same reasoning as getConnectedCodeForIBMi()/fetchReferencedFieldAttributes():
  // code-for-ibmi.runCommand is registered at Code for i's OWN activation
  // time, not declared in contributes.commands, so VS Code's usual
  // auto-activate-on-command mechanism doesn't cover it - calling
  // executeCommand on it before Code for i has activated genuinely throws
  // "command not found", surfacing as a confusing "CRTDSPF failed: command
  // ... not found" error rather than the clear guard message above, even
  // though Code for i is installed and would work fine once active. A
  // lazily-activated extension simply not having activated yet in this
  // VS Code session isn't the same as "not installed".
  if (!ext.isActive) {
    try {
      await ext.activate();
    } catch {
      // fall through - the runCommand calls below will surface any
      // real problem with a specific error, same as always
    }
  }
  // Bug fix (screenshot report - "DSPFFD failed for .../...: Error: command
  // 'code-for-ibmi.runCommand' not found"): this used to run every step
  // through vscode.commands.executeCommand('code-for-ibmi.runCommand', ...),
  // which depends on Code for i having finished registering that command in
  // the VS Code command registry - a genuinely separate thing from
  // ext.isActive being true, and the activate() nudge above only narrows
  // that race, it doesn't close it. Getting the connection object directly
  // (same as fetchReferencedFieldAttributes/fetchDatabaseFileFields do) and
  // calling connection.runCommand() removes the dependency on the command
  // registry entirely.
  const instance: any = ext.exports && ext.exports.instance;
  const connection = instance && typeof instance.getConnection === 'function' ? instance.getConnection() : undefined;
  if (!connection || typeof connection.runCommand !== 'function') {
    vscode.window.showErrorMessage('iSDA: Compile Menu requires an active connection - connect via the Code for IBM i panel first.');
    return;
  }

  // Compiles read from the SAVED member on the IBM i, not this editor's live
  // buffer - save first (both source members, if open/dirty) so the compile
  // picks up whatever's currently showing in the designer, not stale content.
  const openDoc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
  if (openDoc?.isDirty) await openDoc.save();
  const commandUri = getMenuCommandMemberUri(uri);
  const openCommandDoc = commandUri ? vscode.workspace.textDocuments.find((d) => d.uri.toString() === commandUri.toString()) : undefined;
  if (openCommandDoc?.isDirty) await openCommandDoc.save();

  // CRTMNU TYPE(*DSPF) requires the display file's own record format to be
  // named the same as the menu object - a hard IBM requirement, not an iSDA
  // choice, so this is checked up front with an actionable message rather
  // than left to fail cryptically partway through the compile sequence.
  const sourceText = openDoc ? openDoc.getText() : Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
  const model = parseDspf(sourceText);
  const objectName = parsed.name;
  const hasMatchingRecord = model.records.some((r) => r.name.toUpperCase() === objectName.toUpperCase());
  if (!hasMatchingRecord) {
    vscode.window.showErrorMessage(
      `iSDA: CRTMNU requires a record format named exactly "${objectName.toUpperCase()}" (same as the menu member) - found: ${
        model.records.map((r) => r.name).join(', ') || '(none)'
      }. Rename the record format (or the member) and try again.`
    );
    return;
  }

  let commandSource = '';
  if (commandUri) {
    try {
      commandSource = openCommandDoc ? openCommandDoc.getText() : Buffer.from(await vscode.workspace.fs.readFile(commandUri)).toString('utf8');
    } catch {
      commandSource = '';
    }
  }
  const commands = MnuCmdEngine.parseMnuCmd(commandSource).options;
  if (commands.length === 0) {
    const proceed = await vscode.window.showWarningMessage(
      'iSDA: no option-to-command mappings found for this menu - every option will show "not correct" when selected. Compile anyway?',
      'Compile Anyway',
      'Cancel'
    );
    if (proceed !== 'Compile Anyway') return;
  }

  const library = parsed.library;
  const srcFile = parsed.file;

  // E2f: the compile is a list of steps (CRTDSPF, CRTMSGF, one ADDMSGD per option, CRTMNU); each keeps its own result, so a failure
  // names the step and its messages. The old comments on why each step is the way it is are in menuCompileSteps.js.
  const steps = MenuCompileSteps.planSteps({ library, objectName, srcFile, memberName: parsed.name, commands });
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `iSDA: Compiling menu ${library}/${objectName}` }, async (progress) => {
    clearCompileFeedback(uri);
    let mark: { since: string | null; user: string | null } | null = null;
    try {
      mark = await CompileListing.beginCompile(connection);
    } catch {
      mark = null;
    }
    const report = await MenuCompileSteps.runSteps(connection, steps, {
      onStep: (step) => {
        progress.report({
          message:
            step.phase === 'CRTDSPF' ? 'Creating display file (CRTDSPF)...' : step.phase === 'CRTMSGF' ? 'Updating message file...' : step.phase === 'CRTMNU' ? 'Creating menu object (CRTMNU)...' : `Updating message file (${step.label})...`,
        });
      },
    });
    if (!report.ok && report.failed) {
      const failedStep = report.failed;
      if (failedStep.phase === 'CRTDSPF') {
        // E2d: the DSPF step of a menu compile reports through the same path as a display file compile, with line-level messages.
        const message = MenuCompileSteps.stepMessage(failedStep);
        const published = await showCompileFeedback(connection, uri, { fileName: objectName.toUpperCase(), source: 'CRTDSPF', sourceText, mark, commandText: message });
        showCompileFailureToast('iSDA: ' + message, published);
        return;
      }
      // E2f: the other steps work on objects, not source lines - their messages are file-level, under the step's own source.
      const published = showMenuStepFeedback(uri, report, sourceText, `${library}/${objectName}`);
      showCompileFailureToast('iSDA: ' + MenuCompileSteps.failureText(report), published);
      return;
    }

    vscode.window.showInformationMessage(`iSDA: Menu ${library}/${objectName} compiled. Try it with GO ${library}/${objectName}.`);
  });
}

/**
 * Task L8 - Compiles a plain DSPF member (CRTDSPF), the single-step
 * counterpart to compileMenu() above for a MNUDDS member. Uses the exact
 * same Code for i `code-for-ibmi.runCommand` API, save-dirty-editor-first,
 * and verbatim-error-surfacing pattern - just without any of compileMenu()'s
 * MNUDDS-specific steps (no record-format-name-matching requirement to
 * pre-validate - that's a CRTMNU-only constraint - and no message-file
 * rebuild/CRTMNU afterward, since a plain DSPF member has neither).
 *
 * Task S36-5 - A member whose actual IBM i source type is `DSPF36` (real
 * System/36 SFGR screen-format-generator source, NOT DDS - a different
 * thing from this project's `.dspf36` naming convention discussed in the
 * S36-series plan) cannot be compiled with `CRTDSPF` at all; IBM's own
 * `CRTS36DSPF` (Create System/36 Display File) is the command that reads
 * SFGR source, not `CRTDSPF`. `parsed.extension` (from the `member:` URI
 * Code for i already exposes, which reflects the member's real IBM i
 * source-type attribute) tells the two apart, so this branches on it:
 * `DSPF36` uses `CRTS36DSPF DSPFILE(...)`, everything else keeps the
 * original `CRTDSPF FILE(...)` call unchanged.
 */
async function compileDspf(uri: vscode.Uri, webview?: vscode.Webview): Promise<void> {
  // Bug fix - Compile FAILURES previously only ever reached a VS Code
  // toast notification (easy to miss, and separate from the designer
  // itself); when this was triggered from a webview's own Compile button
  // (the only caller that has one - see the 'compileDspf' message handler
  // below), also post a 'compileResult' the webview renders inline in the
  // canvas below its "Click a field..." hint. Kept ADDITIVE (the
  // vscode.window.showErrorMessage calls below are untouched) since
  // dspfDesigner.compileDspf is also reachable with no webview at all
  // (command palette / context menu on a member with no designer open),
  // where the toast is the only surface available. Deliberately NOT
  // mirroring the success toast too - a one-off confirmation is enough
  // there, and a lingering "compiled OK" banner in the canvas would just
  // be clutter for something that already worked.
  function reportFailure(message: string): void {
    if (webview) webview.postMessage({ type: 'compileResult', ok: false, message });
  }
  const parsed = parseMemberUri(uri);
  if (!parsed) {
    const msg = 'iSDA: Compile Display File only works for a DSPF member opened from an IBM i connection (Code for i).';
    vscode.window.showErrorMessage(msg);
    reportFailure(msg);
    return;
  }
  const ext = vscode.extensions.getExtension('halcyontechltd.code-for-ibmi');
  if (!ext) {
    const msg = 'iSDA: Compile Display File requires the Code for IBM i extension (halcyontechltd.code-for-ibmi) to be installed and connected.';
    vscode.window.showErrorMessage(msg);
    reportFailure(msg);
    return;
  }
  // Same reasoning as compileMenu() above (see its own comment) -
  // code-for-ibmi.runCommand needs Code for i to have already activated,
  // which VS Code's usual auto-activate-on-command mechanism doesn't
  // guarantee for a command that isn't declared in contributes.commands.
  if (!ext.isActive) {
    try {
      await ext.activate();
    } catch {
      // fall through - the runCommand call below will surface any
      // real problem with a specific error, same as always
    }
  }
  // Bug fix - see the identical comment in compileMenu() above: getting the
  // connection object directly and calling connection.runCommand() removes
  // the dependency on Code for i having finished registering
  // code-for-ibmi.runCommand in the VS Code command registry.
  const instance: any = ext.exports && ext.exports.instance;
  const connection = instance && typeof instance.getConnection === 'function' ? instance.getConnection() : undefined;
  if (!connection || typeof connection.runCommand !== 'function') {
    const msg = 'iSDA: Compile Display File requires an active connection - connect via the Code for IBM i panel first.';
    vscode.window.showErrorMessage(msg);
    reportFailure(msg);
    return;
  }

  // Same reasoning as compileMenu(): compiles read from the SAVED member on
  // the IBM i, not this editor's live buffer - save first (if dirty) so the
  // compile picks up whatever's currently showing in the designer.
  const openDoc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
  if (openDoc?.isDirty) await openDoc.save();

  const library = parsed.library;
  const srcFile = parsed.file;
  const objectName = parsed.name;
  // E2d: the text that is being compiled (saved above), for mapping the compile messages to its lines.
  let compiledText = '';
  try {
    compiledText = openDoc ? openDoc.getText() : Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
  } catch {
    compiledText = '';
  }
  clearCompileFeedback(uri);

  async function run(command: string, label: string): Promise<{ ok: boolean; message: string }> {
    try {
      const result: any = await connection.runCommand({ command, environment: 'ile' });
      if (result && typeof result.code === 'number' && result.code !== 0) {
        return { ok: false, message: `${label} failed:\n${result.stderr || result.stdout || 'unknown error'}` };
      }
      return { ok: true, message: '' };
    } catch (err) {
      return { ok: false, message: `${label} failed: ${err}` };
    }
  }

  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `iSDA: Compiling display file ${library}/${objectName}` }, async (progress) => {
    // S36-5: DSPF36 is real System/36 SFGR source - CRTS36DSPF is the
    // command that reads it (CRTDSPF only understands DDS and would fail
    // against SFGR text). Everything else (DSPF, DSPF38, or any other
    // extension) keeps using CRTDSPF exactly as before.
    const isS36SfgrSource = parsed.extension.toUpperCase() === 'DSPF36';
    let step: { ok: boolean; message: string };
    // E2d: the IBM i clock and user just before the command, so the listing that belongs to this compile can be found.
    let mark: { since: string | null; user: string | null } | null = null;
    try {
      mark = await CompileListing.beginCompile(connection);
    } catch {
      mark = null;
    }
    if (isS36SfgrSource) {
      progress.report({ message: 'Creating System/36 display file (CRTS36DSPF)...' });
      step = await run(`CRTS36DSPF DSPFILE(${library}/${objectName}) SRCFILE(${library}/${srcFile}) SRCMBR(${parsed.name}) REPLACE(*YES)`, 'CRTS36DSPF');
    } else {
      progress.report({ message: 'Creating display file (CRTDSPF)...' });
      step = await run(`CRTDSPF FILE(${library}/${objectName}) SRCFILE(${library}/${srcFile}) SRCMBR(${parsed.name}) REPLACE(*YES)`, 'CRTDSPF');
    }
    if (!step.ok) {
      progress.report({ message: 'Reading the compile messages...' });
      const published = await showCompileFeedback(connection, uri, {
        fileName: objectName.toUpperCase(),
        source: isS36SfgrSource ? 'CRTS36DSPF' : 'CRTDSPF',
        sourceText: compiledText,
        mark,
        commandText: step.message,
      });
      showCompileFailureToast('iSDA: ' + step.message, published);
      reportFailure('iSDA: ' + step.message + compilePublishedNote(published));
      return;
    }
    vscode.window.showInformationMessage(`iSDA: Display file ${library}/${objectName} compiled.`);
  });
}

/** Controls where openDesigner()/openMenuDesigner() below place the webview -
 *  see the isda.designerOpenColumn setting (package.json). Defaults to
 *  "active" - full-width in the same tab group, no split - since the
 *  designer's own side panels (record/field lists, properties) already give
 *  people the context a split source view would otherwise provide, and a
 *  full-width designer avoids the two of them fighting over horizontal
 *  space on any but the widest terminals. "beside" restores the original
 *  split-column-next-to-the-source behavior for people who want to see the
 *  raw DDS while they work, and "newWindow" pops the designer straight out
 *  into its own OS window. */
type DesignerOpenMode = 'beside' | 'active' | 'newWindow';

function getDesignerOpenMode(): DesignerOpenMode {
  const value = vscode.workspace.getConfiguration('isda').get<string>('designerOpenColumn', 'active');
  return value === 'beside' || value === 'newWindow' ? value : 'active';
}

/** Opens the visual designer via the standard "open with a specific custom
 *  editor" command, rather than a plain WebviewPanel - see
 *  DspfDesignerEditorProvider for why: this way our webview participates as a
 *  real editor (dirty dot on its own tab, close-with-unsaved-changes prompt,
 *  Ctrl+Z/Y routed to it when focused) instead of being a second-class
 *  companion panel. supportsMultipleEditorsPerDocument:false above means a
 *  second call for the same URI reveals the existing instance rather than
 *  opening a duplicate. Where exactly it opens is governed by
 *  getDesignerOpenMode() above. */
async function openInDesigner(uri: vscode.Uri, viewType: string): Promise<void> {
  const mode = getDesignerOpenMode();
  const column = mode === 'beside' ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active;
  await vscode.commands.executeCommand('vscode.openWith', uri, viewType, column);
  if (mode === 'newWindow') {
    // Operates on whichever editor is currently active - the openWith above
    // just made the designer webview that editor, so this pops IT out (not
    // the original source tab, which is left behind in the original window).
    await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
  }
}

/**
 * Field metadata fetched from a live IBM i for one referenced field - the
 * result half of "Resolve Referenced Field via Code for i". `dataType` is
 * already the real DDS position-35 type code (not a generic SQL type name -
 * see fetchReferencedFieldAttributes' own comment for why DSPFFD's OUTFILE
 * is used instead of the QSYS2.SYSCOLUMNS SQL catalog for this).
 */
type ReferencedFieldAttributes = { length: number; dataType: string; decimalPositions: number | null };

/**
 * What a resolve returns for one referenced field - its length/type/ decimals plus the
 * keywords it lets a referencing field inherit (TEXT, ALIAS, CCSID, editing, date/time
 * formats - see DspfEngine.inheritableKeywordsFromDspffdRow). Held in memory by the
 * webview, never written into the DDS source.
 */
type ResolvedReference = ReferencedFieldAttributes & {
  keywords: Array<{ name: string; parameters: string }>;
  // Whether a QDBRTVFD validity-keywords fetch was attempted for this field
  // (true on success, false on any failure - see
  // fetchReferencedFieldValidity's own doc comment). Absent on a definition
  // resolved before shipped (or, in the future, from an older cache) -
  // referenceInheritedHtml treats that the same as false. validityError is
  // the reason, shown in the fallback hint, only set when validityChecked is
  // false.
  validityChecked?: boolean;
  validityError?: string;
};

/**
 * Interprets one DSPFFD OUTFILE row (QADSPFFD/QWHDRFFD format) into DDS's
 * own length/type/decimals shape - shared by fetchReferencedFieldAttributes
 * (one named field) and fetchDatabaseFileFields (Task L14 - every field in
 * a file at once) so this char-vs-numeric interpretation only lives in one
 * place. See fetchReferencedFieldAttributes' own doc comment below for why
 * DSPFFD's OUTFILE is used at all instead of the QSYS2.SYSCOLUMNS SQL
 * catalog, and for what WHFLDB vs WHFLDD/WHFLDP each mean.
 */
function mapDspffdRowToAttributes(row: any): ReferencedFieldAttributes {
  const rowValue = (key: string) => (row[key] !== undefined ? row[key] : row[key.toLowerCase()]);
  const whfldt = String(rowValue('WHFLDT') || '').trim().toUpperCase();
  const whfldb = Number(rowValue('WHFLDB'));
  const whfldd = Number(rowValue('WHFLDD'));
  const whfldp = Number(rowValue('WHFLDP'));

  if (whfldt === 'A') {
    // Character: DDS's LENGTH column means bytes here.
    return { length: whfldb, dataType: '', decimalPositions: null };
  }
  // Numeric (and everything else): DDS's LENGTH column means total digits,
  // not bytes - WHFLDD, not WHFLDB (see this function's own doc comment).
  return { length: whfldd, dataType: whfldt, decimalPositions: whfldp > 0 ? whfldp : null };
}

/**
 * Fetches one referenced field's real length/type/decimals from a connected
 * IBM i via Code for IBM i - the network half of "Resolve Referenced Field",
 * kept separate from DspfEngine.resolveReferenceTarget (which only works out
 * WHERE to look, with no I/O of its own, so it can be unit tested without a
 * live connection).
 *
 * Deliberately uses DSPFFD's classic OUTFILE (QADSPFFD/QWHDRFFD format)
 * rather than the QSYS2.SYSCOLUMNS SQL catalog: SYSCOLUMNS reports generic
 * SQL type names (CHARACTER, DECIMAL, ...), which would need a lossy
 * best-guess mapping back to DDS's own single-character type codes
 * (position 35 - P/S/B/F/L/T/Z/blank). DSPFFD's OUTFILE instead reports the
 * field's ACTUAL DDS type code directly in WHFLDT - the same information
 * real SDA itself reads when resolving a reference field - so no mapping or
 * guessing is needed.
 */
async function fetchReferencedFieldAttributes(
  target: { fieldName: string; library: string | null; file: string }
): Promise<ResolvedReference | { error: string }> {
  const ext = vscode.extensions.getExtension('halcyontechltd.code-for-ibmi');
  if (!ext) {
    return { error: 'Resolve Referenced Field requires the Code for IBM i extension (halcyontechltd.code-for-ibmi), installed and connected.' };
  }
  if (!ext.isActive) {
    try {
      await ext.activate();
    } catch {
      // fall through - exports may still be usable, or the getConnection() check below will catch it
    }
  }
  const instance: any = ext.exports && ext.exports.instance;
  const connection = instance && typeof instance.getConnection === 'function' ? instance.getConnection() : undefined;
  if (!connection) {
    return { error: 'Not connected to an IBM i - connect via the Code for IBM i panel first.' };
  }

  const qualifiedFile = (target.library ? target.library + '/' : '') + target.file;
  const tempMember = 'ISDARFFD';
  const dspffdCmd = `DSPFFD FILE(${qualifiedFile}) OUTPUT(*OUTFILE) OUTFILE(QTEMP/${tempMember}) OUTMBR(*FIRST *REPLACE)`;
  let cmdResult: any;
  try {
    // Bug fix (screenshot report): this used to go through
    // vscode.commands.executeCommand('code-for-ibmi.runCommand', ...), which
    // depends on Code for i having registered that command in the VS Code
    // command registry - a genuinely separate thing from ext.isActive being
    // true (see the comment on ext.activate() above). connection.runSQL(),
    // called a few lines below in this SAME function, never had this problem
    // because it calls a method directly on the already-obtained connection
    // object instead of going through vscode.commands at all. Calling
    // connection.runCommand() here the same way removes the dependency on
    // VS Code's command registry entirely, closing the race instead of just
    // narrowing it with the activate() nudge.
    cmdResult = await connection.runCommand({ command: dspffdCmd, environment: 'ile' });
  } catch (err) {
    return { error: `DSPFFD failed for ${qualifiedFile}: ${err}` };
  }
  if (cmdResult && typeof cmdResult.code === 'number' && cmdResult.code !== 0) {
    return { error: `DSPFFD failed for ${qualifiedFile}: ${cmdResult.stderr || cmdResult.stdout || 'unknown error'}` };
  }

  const escapedField = target.fieldName.toUpperCase().replace(/'/g, "''");
  // SELECT * (not a column list) - the keyword columns (WHFTXT, WHALIS/WHALI2, WHCSID, WHECDE,
  // WHEWRD, WHFMT, WHSEP) are read by name from the row, so a release that lacks one of them (e.g.
  // WHALI2) just yields no keyword instead of failing the whole resolve.
  const sql = `SELECT * FROM QTEMP.${tempMember} WHERE WHFLDI = '${escapedField}' FETCH FIRST 1 ROW ONLY`;
  let rows: any[];
  try {
    rows = await connection.runSQL(sql);
  } catch (err) {
    return { error: `Could not read field metadata for "${target.fieldName}" in ${qualifiedFile}: ${err}` };
  }
  if (!rows || rows.length === 0) {
    return { error: `Field "${target.fieldName}" was not found in ${qualifiedFile}.` };
  }

  return { ...mapDspffdRowToAttributes(rows[0]), keywords: DspfEngine.inheritableKeywordsFromDspffdRow(rows[0]) };
}

/**
 * The fixed library the QDBRTVFD wrapper procedure lives in on the
 * connected system. Not a setting: every iSDA install uses the same name,
 * so the procedure this extension creates on one connection is reused (not
 * recreated) the next time iSDA connects to that same system, by any user.
 */
const ISDA_TEMP_LIBRARY = 'ISDATEMP';

/**
 * Set once ensureIsdaTempQdbrtvfdProcedure() succeeds against a given
 * connection, so a resolve of several fields (or several resolves in the
 * same VS Code session) only pays for the CRTLIB/CREATE PROCEDURE round trip
 * once. Deliberately keyed by nothing more than "this session" - a fresh
 * extension host (a new VS Code window, or a reload) checks again, which is
 * correct and cheap (the checks below are themselves idempotent no-ops when
 * the library/procedure already exist).
 */
let isdaTempQdbrtvfdEnsured = false;

/**
 * The library step of the ISDATEMP setup, shared by every procedure this
 * extension keeps there (QDBRTVFD_X for I-116, QUSRJOBI_X for the job date
 * format), so a session checks for / creates the library once no matter which
 * API asks first - and two asks at the same moment share one in-flight check
 * rather than racing two. Same checks as before: look for the schema, CRTLIB if
 * it is missing, CPF2111 (someone else just created it) is not an error.
 * Returns null on success, or a short error string. Never throws.
 */
let isdaTempLibraryEnsured = false;
let isdaTempLibraryEnsuring: Promise<string | null> | null = null;
function ensureIsdaTempLibrary(connection: any): Promise<string | null> {
  if (isdaTempLibraryEnsured) return Promise.resolve(null);
  if (!isdaTempLibraryEnsuring) {
    isdaTempLibraryEnsuring = (async (): Promise<string | null> => {
      try {
        const existing = await connection.runSQL(`SELECT 1 AS X FROM QSYS2.SYSSCHEMAS WHERE SCHEMA_NAME = '${ISDA_TEMP_LIBRARY}'`);
        if (!existing || existing.length === 0) {
          const crtlib = await connection.runCommand({
            command: `CRTLIB LIB(${ISDA_TEMP_LIBRARY}) TEXT('iSDA temporary objects - safe to delete')`,
            environment: 'ile',
          });
          // CPF2111 = library already exists (a race with another session/user is fine - not an error).
          if (crtlib && typeof crtlib.code === 'number' && crtlib.code !== 0 && !/CPF2111/.test(String(crtlib.stderr || crtlib.stdout || ''))) {
            return `Could not create library ${ISDA_TEMP_LIBRARY}: ${crtlib.stderr || crtlib.stdout || 'unknown error'}`;
          }
        }
      } catch (err) {
        return `Could not check/create library ${ISDA_TEMP_LIBRARY}: ${err}`;
      }
      isdaTempLibraryEnsured = true;
      return null;
    })().finally(() => { isdaTempLibraryEnsuring = null; });
  }
  return isdaTempLibraryEnsuring;
}

/**
 * Creates (if not already present) the library ISDA_TEMP_LIBRARY and, inside
 * it, a small CL-language external SQL procedure wrapping QSYS.QDBRTVFD
 * (format FILD0200) and returning its receiver as hex-encoded 64-byte rows -
 * the same shape docs/sda-reference/source/"Block B.txt" etc. are in, and
 * what QdbrtvfdParser.bytesFromRows() expects.
 *
 * Two things confirmed during the captures make this necessary rather than
 * simpler:
 *  - A plain `CALL QSYS.QDBRTVFD(...)` issued directly from SQL did not
 *    return data (see docs/sda-reference/source/"iSDA IBMi functionality.sql",
 *    the RTVFD_DIAG/RTVFD_DIAG3 attempts) - only a CL-language wrapper worked.
 *  - QTEMP is refused as the wrapper's own library by CRTSQLPRC/CRTPGM, so it
 *    has to be a real, permanent library - ISDA_TEMP_LIBRARY, created once,
 *    left in place (harmless to delete by hand; iSDA recreates it next time).
 *
 * Returns null on success, or a short error string. Never throws.
 */
async function ensureIsdaTempQdbrtvfdProcedure(connection: any): Promise<string | null> {
  if (isdaTempQdbrtvfdEnsured) return null;

  const libraryError = await ensureIsdaTempLibrary(connection);
  if (libraryError) return libraryError;

  // Same shape as the RTVFD_DUMP procedure worked out and captured against
  // during I-116 (see "iSDA IBMi functionality.sql"), generalized to accept
  // the file's own library rather than a hardcoded one, and to report the
  // receiver's own bytesReturned/available as an extra row (K='HDR') so the
  // caller can detect truncation without a second round trip for the common
  // case. 32,000 bytes comfortably held every field captured during I-116
  // (about 380 bytes/field observed, so roughly 80 fields); a file with more
  // fields than that reports truncated - see fetchReferencedFieldValidity.
  const createProcedureSql = `
CREATE OR REPLACE PROCEDURE ${ISDA_TEMP_LIBRARY}.RTVFD_DUMP (IN P_FILE CHAR(10), IN P_LIB CHAR(10))
  LANGUAGE SQL
  RESULT SETS 1
BEGIN
  DECLARE V_RCV     CHAR(32000) FOR BIT DATA;
  DECLARE V_RCVLEN  INTEGER DEFAULT 32000;
  DECLARE V_RTNFILE CHAR(20) DEFAULT ' ';
  DECLARE V_FMT     CHAR(8)  DEFAULT 'FILD0200';
  DECLARE V_FILE    CHAR(20) DEFAULT P_FILE || P_LIB;
  DECLARE V_RECFMT  CHAR(10) DEFAULT '*FIRST    ';
  DECLARE V_OVR     CHAR(1)  DEFAULT '0';
  DECLARE V_SYS     CHAR(10) DEFAULT '*LCL      ';
  DECLARE V_TYPE    CHAR(10) DEFAULT '*EXT      ';
  DECLARE V_ERR     CHAR(16) FOR BIT DATA DEFAULT X'00000010000000000000000000000000';
  DECLARE C1 CURSOR WITH RETURN FOR
    WITH T(N) AS (VALUES 0 UNION ALL SELECT N + 1 FROM T WHERE N < 127)
    SELECT 'RCV' AS K, N * 64 AS OFFSET, HEX(SUBSTR(V_RCV, N * 64 + 1, 64)) AS HEXDATA
      FROM T ORDER BY N;

  CALL ${ISDA_TEMP_LIBRARY}.QDBRTVFD_X(V_RCV, V_RCVLEN, V_RTNFILE, V_FMT, V_FILE, V_RECFMT, V_OVR, V_SYS, V_TYPE, V_ERR);
  OPEN C1;
END`;
  // QDBRTVFD_X is the CL-language wrapper itself (QSYS.QDBRTVFD cannot be
  // called directly from SQL - see this function's own doc comment above);
  // CRTCLMOD/CRTSQLPRC that program the same way, in the same library.
  const createWrapperSql = `
CREATE OR REPLACE PROCEDURE ${ISDA_TEMP_LIBRARY}.QDBRTVFD_X (
  INOUT P_RCV CHAR(32000) FOR BIT DATA,
  IN P_RCVLEN INTEGER,
  OUT P_RTNFILE CHAR(20),
  IN P_FMT CHAR(8),
  IN P_FILE CHAR(20),
  IN P_RECFMT CHAR(10),
  IN P_OVR CHAR(1),
  IN P_SYS CHAR(10),
  IN P_TYPE CHAR(10),
  INOUT P_ERR CHAR(16) FOR BIT DATA
)
  EXTERNAL NAME 'QSYS/QDBRTVFD'
  LANGUAGE CL
  PARAMETER STYLE GENERAL`;

  try {
    await connection.runSQL(createWrapperSql);
    await connection.runSQL(createProcedureSql);
  } catch (err) {
    return `Could not create ${ISDA_TEMP_LIBRARY}.RTVFD_DUMP: ${err}`;
  }

  isdaTempQdbrtvfdEnsured = true;
  return null;
}

/**
 * Fetches one referenced field's validity-checking keywords
 * (CHECK/COMP/RANGE/VALUES/CHKMSGID) and FLTPCN from a connected IBM i, via
 * QDBRTVFD (format FILD0200; see src/qdbrtvfdParser.js's own doc comment for
 * the receiver layout and exactly what is/isn't decoded).
 *
 * DSPFFD's own OUTFILE - used by fetchReferencedFieldAttributes above for
 * length/type/decimals and the TEXT/ALIAS/CCSID/editing/date-time keywords -
 * does not carry any of this: WHVCNE is only a validity-keyword-entry COUNT,
 * confirmed against a real DSPFFD outfile capture
 * (docs/sda-reference/source/"DSPFFD outfile.txt"), and there is no FLTPCN
 * column at all. Only QDBRTVFD returns the actual keyword parameters.
 *
 * Independent of fetchReferencedFieldAttributes's own connection lookup
 * (connection lookup is a cheap in-memory check, not a round trip - see
 * getConnectedCodeForIBMi's own doc comment) so a problem here never blocks
 * the rest of a resolve: any failure (no connection, cannot create/reach
 * ISDA_TEMP_LIBRARY's procedure, the field just isn't found, the receiver
 * doesn't decode) is returned as `{error}`, and the caller keeps the
 * definition it already has and falls back to a hint in the panel instead of
 * leaving the whole resolve half-done. Per the decision ("if connection to
 * IBM i is not [available], [show a] hint; also don't allow to edit"), these
 * keywords are shown, when available, exactly like every other inherited
 * keyword already is - read-only chips, never editable - so there is nothing
 * extra to wire for the "don't allow to edit" half; see
 * webviewClientHelpers.js's referenceInheritedHtml for the "not available"
 * hint this feeds.
 */
async function fetchReferencedFieldValidity(
  target: { fieldName: string; library: string | null; file: string }
): Promise<{ keywords: Array<{ name: string; parameters: string }> } | { error: string }> {
  const ext = vscode.extensions.getExtension('halcyontechltd.code-for-ibmi');
  if (!ext) return { error: 'Code for IBM i is not installed.' };
  if (!ext.isActive) {
    try {
      await ext.activate();
    } catch {
      // fall through - exports may still be usable, or the connection check below will catch it
    }
  }
  const instance: any = ext.exports && ext.exports.instance;
  const connection = instance && typeof instance.getConnection === 'function' ? instance.getConnection() : undefined;
  if (!connection) return { error: 'Not connected to an IBM i.' };

  const ensureError = await ensureIsdaTempQdbrtvfdProcedure(connection);
  if (ensureError) return { error: ensureError };

  const pad10 = (s: string) => (s.toUpperCase() + '          ').slice(0, 10).replace(/'/g, "''");
  const filePart = pad10(target.file);
  const libPart = pad10(target.library || '*LIBL');

  let rows: any[];
  try {
    rows = await connection.runSQL(`CALL ${ISDA_TEMP_LIBRARY}.RTVFD_DUMP('${filePart}', '${libPart}')`);
  } catch (err) {
    return { error: `QDBRTVFD failed for ${(target.library ? target.library + '/' : '') + target.file}: ${err}` };
  }

  const bytes = QdbrtvfdParser.bytesFromRows(rows || []);
  if (!bytes) return { error: 'QDBRTVFD returned no data.' };
  const parsed = QdbrtvfdParser.parseFild0200(bytes);
  if (!parsed.ok) return { error: parsed.error || 'Could not decode the QDBRTVFD receiver.' };

  const fieldName = target.fieldName.toUpperCase();
  const field = parsed.fields.find((f: any) => String(f.name).toUpperCase() === fieldName);
  if (!field) return { error: `Field "${target.fieldName}" was not found in the QDBRTVFD receiver for ${(target.library ? target.library + '/' : '') + target.file}.` };

  const keywords = QdbrtvfdParser.inheritableValidityKeywords(field);
  if (field.floatPrecision) keywords.push({ name: 'FLTPCN', parameters: field.floatPrecision });
  return { keywords };
}

/**
 * One field's metadata as listed from a database file - Task L14's own
 * result shape, a superset of ReferencedFieldAttributes (adds the field's
 * own name and description text, since unlike fetchReferencedFieldAttributes
 * this isn't looking up ONE already-known name, it's discovering every
 * field a file has).
 */
type DatabaseFileField = ResolvedReference & { name: string; text: string };

/**
 * Task L14 - "Add fields from database file". Lists EVERY field in a PF/LF
 * (not just one already-named field, unlike fetchReferencedFieldAttributes
 * above, which this otherwise mirrors closely - same DSPFFD OUTFILE
 * approach, same activation handling, same attribute mapping via
 * mapDspffdRowToAttributes). Real DSPFFD *OUTFILE column names come from
 * QWHDRFFD in QSYS/QADSPFFD; the column used here for field order is
 * WHFOBO (Output Buffer Position) - the field's position in the file's own
 * output buffer, which lines up with DDS declaration order. (There is no
 * WHFLDO column - an earlier version of this code used that name by
 * mistake, which is a real, easy mix-up: multiple midrange forums show
 * people making the same WHFLDI/WHFLDO/WHFLDE mix-up when working from
 * memory rather than the actual outfile layout. Ordering by a
 * nonexistent column surfaces as SQL0206 "Column or global variable ...
 * not found" - reported with a screenshot - rather than silently doing
 * nothing, since QTEMP.<outfile> is a real table and this is a real
 * column reference, not something any activation/connection check could
 * catch ahead of time.) Results come back in the file's own natural
 * field order, matching what you'd see paging through the file's fields
 * in real SDA's own F10 (Database) picker rather than some arbitrary SQL
 * ordering - but WHFOBO only orders correctly WITHIN one record format (a
 * multi-format logical file has its own separate 1-based WHFOBO sequence
 * PER format), so a SPECIFIC format must be selected first if the file
 * has more than one - see the `recordFormat` parameter and its own
 * reasoning below.
 *
 * `recordFormat` is optional. When omitted and the file turns out to have
 * only one format (by far the common case - most files a REFFLD points to
 * are physical files, which structurally can only ever have one), nothing
 * changes from before this scoping existed. When omitted and the file has
 * MULTIPLE formats, returns `{ formats: [...] }` instead of `{ fields }` -
 * an explicit "pick one" response - rather than silently mixing fields
 * from every format together (which would misorder WHFOBO across formats)
 * or silently guessing the first one (which could pick the WRONG format
 * for what the person actually wanted, with no indication anything was
 * even ambiguous).
 */
async function fetchDatabaseFileFields(
  library: string | null,
  file: string,
  recordFormat?: string
): Promise<{ fields: DatabaseFileField[]; recordFormat: string } | { formats: string[] } | { error: string }> {
  const ext = vscode.extensions.getExtension('halcyontechltd.code-for-ibmi');
  if (!ext) {
    return { error: 'Add fields from database file requires the Code for IBM i extension (halcyontechltd.code-for-ibmi), installed and connected.' };
  }
  if (!ext.isActive) {
    try {
      await ext.activate();
    } catch {
      // fall through - exports may still be usable, or the getConnection() check below will catch it
    }
  }
  const instance: any = ext.exports && ext.exports.instance;
  const connection = instance && typeof instance.getConnection === 'function' ? instance.getConnection() : undefined;
  if (!connection) {
    return { error: 'Not connected to an IBM i - connect via the Code for IBM i panel first.' };
  }

  const qualifiedFile = (library ? library + '/' : '') + file;
  const tempMember = 'ISDADBFF';
  const dspffdCmd = `DSPFFD FILE(${qualifiedFile}) OUTPUT(*OUTFILE) OUTFILE(QTEMP/${tempMember}) OUTMBR(*FIRST *REPLACE)`;
  let cmdResult: any;
  try {
    // Bug fix (screenshot report - "DSPFFD failed for .../...: Error: command
    // 'code-for-ibmi.runCommand' not found"): see the identical comment in
    // fetchReferencedFieldAttributes() above for the full reasoning - calling
    // connection.runCommand() directly (same object this function already
    // trusts for nothing else here, but the sibling function trusts for
    // runSQL) removes the dependency on Code for i having finished
    // registering its command in the VS Code command registry.
    cmdResult = await connection.runCommand({ command: dspffdCmd, environment: 'ile' });
  } catch (err) {
    return { error: `DSPFFD failed for ${qualifiedFile}: ${err}` };
  }
  if (cmdResult && typeof cmdResult.code === 'number' && cmdResult.code !== 0) {
    return { error: `DSPFFD failed for ${qualifiedFile}: ${cmdResult.stderr || cmdResult.stdout || 'unknown error'}` };
  }

  // WHNAME is DSPFFD's own record-format-name column (confirmed against a
  // published DSPFFD-outfile reader program's own field list - it reads
  // WHNAME per row and compares it to the previous row's to detect a
  // format change, exactly the "group by format" this function itself
  // needs to do next).
  //
  // SELECT * (not a column list), same reasoning as
  // fetchReferencedFieldAttributes - the keyword columns (WHFTXT, WHALIS/WHALI2,
  // WHCSID, WHECDE, WHEWRD, WHFMT, WHSEP) are read by name from each row, so a
  // release that lacks one of them just yields no keyword. Each listed field now
  // carries the keywords it lets a REFFLD field inherit, so "+ Fields from
  // database file" can hand the designer a full resolved definition (see
  // handleAddFieldsFromDatabase) instead of writing length/type/decimals.
  const sql = recordFormat
    ? `SELECT * FROM QTEMP.${tempMember} WHERE WHNAME = '${recordFormat.toUpperCase().replace(/'/g, "''")}' ORDER BY WHFOBO`
    : `SELECT * FROM QTEMP.${tempMember} ORDER BY WHNAME, WHFOBO`;
  let rows: any[];
  try {
    rows = await connection.runSQL(sql);
  } catch (err) {
    return { error: `Could not read field list for ${qualifiedFile}: ${err}` };
  }
  if (!rows || rows.length === 0) {
    return recordFormat
      ? { error: `Record format "${recordFormat}" was not found in ${qualifiedFile}.` }
      : { error: `${qualifiedFile} has no fields, or wasn't found.` };
  }

  const rowValue = (row: any, key: string) => (row[key] !== undefined ? row[key] : row[key.toLowerCase()]);

  if (!recordFormat) {
    const distinctFormats = Array.from(new Set(rows.map((row) => String(rowValue(row, 'WHNAME') || '').trim())));
    if (distinctFormats.length > 1) {
      return { formats: distinctFormats };
    }
  }

  const fields: DatabaseFileField[] = rows.map((row) => ({
    name: String(rowValue(row, 'WHFLDI') || '').trim(),
    text: String(rowValue(row, 'WHFTXT') || '').trim(),
    ...mapDspffdRowToAttributes(row),
    keywords: DspfEngine.inheritableKeywordsFromDspffdRow(row),
  }));
  return { fields, recordFormat: recordFormat || String(rowValue(rows[0], 'WHNAME') || '').trim() };
}



/**
 * Handles a 'resolveReferencedField'/'resolveAllReferencedFields' message
 * from the DSPF designer's webview: parses the CURRENT document, resolves each
 * target field's real attributes over Code for i, and posts every successful
 * one back to the webview as a 'referencesResolved' message.
 *
 * Nothing is written into the document any more. A resolved definition
 * (length/type/decimals plus the keywords the field inherits) lives in the
 * webview's memory, keyed by DspfEngine.referenceKey(), and is applied on top of
 * the reference field when the screen is drawn. Writing the database's absolute
 * length/type/decimals into columns 30-37 both erased a "+n"/"-n" length
 * adjustment and, per the DDS Reference (position 29), stopped the referenced
 * field's editing and validity-checking keywords from being copied at all.
 */
async function handleResolveReferencedField(
  document: vscode.TextDocument,
  webview: vscode.Webview,
  msg: { type: string; recordName: string; fieldSourceLine?: number }
): Promise<void> {
  const model = parseDspf(document.getText());
  const record = model.records.find((r) => r.name === msg.recordName);
  if (!record) {
    vscode.window.showErrorMessage('iSDA: record not found.');
    return;
  }

  const targetFields: any[] =
    msg.type === 'resolveAllReferencedFields'
      ? record.fields.filter((f: any) => f.isReference)
      : record.fields.filter((f: any) => f.sourceLine === msg.fieldSourceLine);

  if (targetFields.length === 0) {
    vscode.window.showInformationMessage('iSDA: no reference fields (position 29 "R") to resolve on this record.');
    return;
  }

  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'iSDA: Resolving referenced field(s) via Code for IBM i' },
    async (progress) => {
      const failures: string[] = [];
      const entries: Array<{ key: string; definition: ResolvedReference }> = [];
      const fetched = new Set<string>();

      for (const field of targetFields) {
        const target = DspfEngine.resolveReferenceTarget(model, record, field);
        const key = target ? DspfEngine.referenceKey(target) : null;
        if (!target || !key) {
          failures.push(`${field.name || '(field)'}: no REF/REFFLD file to resolve against.`);
          continue;
        }
        if (fetched.has(key)) continue; // several fields can point at the same database field
        fetched.add(key);

        progress.report({ message: `${target.fieldName} from ${target.library ? target.library + '/' : ''}${target.file}...` });
        const outcome = await fetchReferencedFieldAttributes(target);
        if ('error' in outcome) {
          failures.push(`${field.name}: ${outcome.error}`);
          continue;
        }

        // The database's definition is checked against the keywords the field
        // carries (WRDWRAP, PSHBTNFLD, CHRID, DUP, BLKFOLD, SFLCHCCTL), so a
        // resolve can never leave a field in a state the panels themselves refuse.
        // A field that would end up invalid is left unresolved and reported.
        const conflict = DspfWriter.referencedFieldResolveConflictReason(field, {
          length: outcome.length,
          dataType: outcome.dataType,
          decimalPositions: outcome.decimalPositions,
        });
        if (conflict) {
          const shown = `${outcome.dataType || 'A'}, length ${outcome.length}, decimals ${outcome.decimalPositions == null ? 0 : outcome.decimalPositions}`;
          failures.push(`${field.name}: left unresolved - the database definition (data type ${shown}) conflicts with a keyword on this field. ${conflict}`);
          fetched.delete(key);
          continue;
        }
        // Never blocks the resolve above - a failure here just means the
        // panel falls back to its "not available" hint for these particular
        // keywords (see fetchReferencedFieldValidity's own doc comment for
        // the reasoning and referenceInheritedHtml for the hint).
        const validity = await fetchReferencedFieldValidity(target);
        if ('error' in validity) {
          outcome.validityChecked = false;
          outcome.validityError = validity.error;
        } else {
          outcome.validityChecked = true;
          outcome.keywords = outcome.keywords.concat(validity.keywords);
        }

        entries.push({ key, definition: outcome });
      }

      if (entries.length > 0) {
        webview.postMessage({ type: 'referencesResolved', entries });
      }

      if (failures.length > 0) {
        vscode.window.showErrorMessage('iSDA: ' + failures.join(' | '));
      } else if (entries.length > 0) {
        vscode.window.showInformationMessage(`iSDA: Resolved ${entries.length} referenced field${entries.length === 1 ? '' : 's'} (held in the designer - the DDS source is not changed).`);
      }
    }
  );
}

/**
 * Task L14 - handles the 'listDatabaseFields' request from the DSPF
 * designer's webview: a pure read-only lookup (no document edits, so no
 * re-parse/model juggling needed here), just fetches the field list and
 * posts it straight back for the webview's own picker to render. `msg`
 * carries an optional `recordFormat` (blank/absent means "auto-detect" -
 * see fetchDatabaseFileFields' own doc comment for what happens for a
 * multi-format file when it's omitted).
 */
async function handleListDatabaseFields(
  webview: vscode.Webview,
  msg: { library: string | null; file: string; recordFormat?: string }
): Promise<void> {
  const outcome = await fetchDatabaseFileFields(msg.library, msg.file, msg.recordFormat);
  if ('error' in outcome) {
    webview.postMessage({ type: 'databaseFieldsResult', error: outcome.error });
  } else if ('formats' in outcome) {
    webview.postMessage({ type: 'databaseFieldsResult', library: msg.library, file: msg.file, formats: outcome.formats });
  } else {
    webview.postMessage({ type: 'databaseFieldsResult', library: msg.library, file: msg.file, recordFormat: outcome.recordFormat, fields: outcome.fields });
  }
}

/**
 * Task L14 - handles the 'addFieldsFromDatabase' commit: creates one new
 * REFFLD-based field per selected database field, stacked one screen-row
 * below the previous, same fixed column for all of them - a starting point,
 * not a final layout; each is individually draggable/editable afterward
 * like any other field, same framing Task L14's own plan-doc row uses.
 * `fields` already carries every attribute (length/dataType/
 * decimalPositions/text/keywords) from the 'listDatabaseFields' round-trip the
 * webview's picker already displayed - reusing that instead of re-querying
 * DSPFFD a second time here, since it's the exact same data the person
 * already saw and picked from a moment ago.
 *
 * Each field is written as a BARE reference field - "R" in position 29, name,
 * usage and location, plus REFFLD, and NO length, data type or decimal
 * positions. Per the DDS Reference (position 29) a field that specifies its own
 * length, data type or decimals does not inherit the referenced field's editing
 * and validity checking, and made the designer show those as inherited; writing
 * the database's absolute attributes here (what this used to do) defeated that
 * for every field it added. It also let a packed or binary type reach position
 * 35 of a display file, where IBM turns it into zoned. The definitions the
 * picker already holds are instead posted to the webview as
 * 'referencesResolved' (same message, same key, same in-memory store as Resolve
 * Referenced Field), so the preview and the "Inherited from referenced field"
 * panel are populated straight away and the source stays bare. The +n/-n length
 * adjustment keeps working on the added fields.
 *
 * Task L53: the batch's starting position now comes from `msg.location` -
 * the Line/Column the person clicked on the screen preview via the
 * click-to-place flow (see beginDbFieldsPlacement/renderDbFieldsPlacementProps
 * in buildWebviewTemplate.js) - instead of always defaulting to one row
 * below the record's own current last field at a fixed column. `location`
 * stays optional (falling back to that old default) so any other caller of
 * this same message that doesn't go through the placement UI still works.
 *
 * Re-parses the model after EACH field is inserted, same "never trust a
 * stale record/field reference after an edit" discipline
 * handleResolveReferencedField above already follows - inserting one field
 * shifts every subsequent source line number, so nextAvailableFieldName's
 * own collision check (and the running "next free screen line" count) both
 * need the freshly-reparsed record, not the one from before this field's
 * own insert.
 */
async function handleAddFieldsFromDatabase(
  document: vscode.TextDocument,
  webview: vscode.Webview,
  msg: {
    recordName: string;
    library: string | null;
    file: string;
    fields: Array<{ name: string; length: number; dataType: string; decimalPositions: number | null; text: string; keywords?: Array<{ name: string; parameters: string }> }>;
    location?: { line: number; column: number };
  }
): Promise<void> {
  const initialModel = parseDspf(document.getText());
  const initialRecord = initialModel.records.find((r) => r.name === msg.recordName);
  if (!initialRecord) {
    vscode.window.showErrorMessage('iSDA: record not found.');
    return;
  }
  if (!msg.fields || msg.fields.length === 0) {
    vscode.window.showInformationMessage('iSDA: no fields were selected.');
    return;
  }

  let text = document.getText();
  let currentModel = parseDspf(text);
  // Screen row to place the NEXT field at, and the fixed column every field
  // in the batch shares - Task L53: when a click-to-place location was
  // given, that's the starting point; otherwise falls back to the original
  // default of one row below whichever row is currently lowest among the
  // record's own existing fields (or row 1 if it has none yet) at column 2.
  // Either way, nextLine increments by 1 for each field this call adds, so
  // the whole batch stacks down the screen one row per field rather than
  // landing on top of each other.
  let nextLine = 1;
  if (!msg.location) {
    (initialRecord.fields || []).forEach((f: any) => {
      if (f.location && typeof f.location.line === 'number' && f.location.line >= nextLine) nextLine = f.location.line + 1;
    });
  } else {
    nextLine = Math.max(1, msg.location.line);
  }
  const PLACEMENT_COLUMN = msg.location ? Math.max(1, msg.location.column) : 2;

  // The name each picked database field was actually given (after
  // nextAvailableFieldName's collision handling), so its resolved definition
  // can be keyed exactly the way the designer will look it up afterwards.
  const addedNames: Array<{ fieldName: string; dbField: (typeof msg.fields)[number] }> = [];

  for (const dbField of msg.fields) {
    const rec = currentModel.records.find((r: any) => r.name === msg.recordName);
    if (!rec) break;
    const fieldName = DspfWriter.nextAvailableFieldName(rec, dbField.name);
    const qualifiedFile = (msg.library ? msg.library + '/' : '') + msg.file;
    const reffldParams = dbField.name.toUpperCase() + ' ' + qualifiedFile;

    const lines = text.split(/\r\n|\r|\n/);
    const newLines = DspfWriter.insertField(rec, lines, {
      nameType: 'FIELD',
      name: fieldName,
      // No length / dataType / decimalPositions - a bare reference field (see
      // this function's doc comment).
      length: null,
      dataType: null,
      decimalPositions: null,
      usage: 'B',
      isReference: true,
      location: { line: nextLine, column: PLACEMENT_COLUMN },
      keywords: [{ name: 'REFFLD', parameters: reffldParams }],
    });
    text = newLines.join('\n');
    currentModel = parseDspf(text);
    addedNames.push({ fieldName, dbField });
    nextLine++;
  }

  const fullRange = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, fullRange, text);
  // Same reasoning as handleResolveReferencedField's own apply-edit above:
  // this originates from the HOST (a button click plus a network
  // round-trip), not the webview's own 'applyEdit' message path, so it's
  // deliberately NOT wrapped in the applyingFromWebview suppression flag -
  // the webview needs the new fields pushed back to it via the normal
  // onDidChangeTextDocument -> 'externalUpdate' path.
  await vscode.workspace.applyEdit(edit);

  // Hand the designer the definitions the picker already fetched, keyed from the
  // fields as they now stand in the source (the same resolveReferenceTarget /
  // referenceKey pair the render path and Resolve Referenced Field use), so the added
  // fields draw at their real width and list what they inherit without a second DSPFFD
  // round-trip. Nothing is written into the document for this.
  const finalRecord = currentModel.records.find((r: any) => r.name === msg.recordName);
  const entries: Array<{ key: string; definition: ResolvedReference }> = [];
  if (finalRecord) {
    for (const added of addedNames) {
      const addedField = (finalRecord.fields || []).find((f: any) => f.name === added.fieldName);
      const target = addedField ? DspfEngine.resolveReferenceTarget(currentModel, finalRecord, addedField) : null;
      const key = target ? DspfEngine.referenceKey(target) : null;
      if (!key || entries.some((e) => e.key === key)) continue;
      entries.push({
        key,
        definition: {
          length: added.dbField.length,
          dataType: added.dbField.dataType,
          decimalPositions: added.dbField.decimalPositions,
          keywords: added.dbField.keywords || [],
        },
      });
    }
  }
  if (entries.length > 0) {
    webview.postMessage({ type: 'referencesResolved', entries });
  }

  vscode.window.showInformationMessage(`iSDA: Added ${msg.fields.length} field${msg.fields.length === 1 ? '' : 's'} from ${msg.library ? msg.library + '/' : ''}${msg.file}. Length, data type and decimals are inherited from the database file, not written into the source.`);
}

/**
 * Handles a 'saveDocument' message from either designer's own left-panel
 * "Save" button. Every edit already lands in the document's live buffer
 * via 'applyEdit' (a WorkspaceEdit), which marks it dirty the same as
 * typing would - but nothing was actually WRITING that buffer to disk
 * until now; the only place document.save() was ever called was as a
 * side effect of "Compile", which needs the on-disk copy since a compile
 * command reads the SAVED member, not this editor's live buffer (see
 * compileDspf/compileMenu's own comments for that same reasoning). A
 * dedicated Save button doesn't need that "compile reads from disk"
 * justification - it exists simply because relying on VS Code's own
 * Ctrl+S (or Auto Save) isn't obvious from inside a webview panel, which
 * doesn't show the tab's own dirty-dot the way a normal text editor does.
 * No-ops quietly if a document is already clean (nothing to save) -
 * matches isDirty guards elsewhere in this file rather than calling
 * save() unconditionally. `companionDocument` covers the menu designer's
 * own MNUCMD companion (only passed when it's actually open, same as
 * compileMenu's own openCommandDoc handling above) - the button saves
 * BOTH documents together, same scope "Compile" already saves before it
 * reads from disk.
 */
async function handleSaveDocument(document: vscode.TextDocument, companionDocument?: vscode.TextDocument, webview?: vscode.Webview): Promise<void> {
  // Bug fix - same "also surface FAILURES in the canvas, not just a
  // toast" treatment as compileDspf() above (see its own doc comment for
  // why success isn't mirrored here too). document.save() rejecting is
  // rare in practice, but wasn't handled here at all before - any
  // rejection would have propagated as an unhandled rejection from the
  // message handler rather than reaching the person at all.
  try {
    if (document.isDirty) {
      await document.save();
    }
    if (companionDocument && companionDocument.isDirty) {
      await companionDocument.save();
    }
  } catch (err) {
    const msg = `iSDA: Save failed: ${err}`;
    if (webview) webview.postMessage({ type: 'saveResult', ok: false, message: msg });
    else vscode.window.showErrorMessage(msg);
  }
}

/**
 * Suggestion C - pushes the Save button's own dirty-state indicator. The
 * button we just added has no visual signal for whether there's actually
 * anything TO save - this closes that gap. `docs` is every document the
 * button's own save covers (see handleSaveDocument above - one for the
 * DSPF designer, up to two for the menu designer's own MNUDDS+MNUCMD
 * pair) - dirty if ANY of them is.
 */
function postDirtyState(webview: vscode.Webview, ...docs: vscode.TextDocument[]): void {
  webview.postMessage({ type: 'dirtyState', isDirty: docs.some((d) => d.isDirty) });
}

function openDesigner(uri: vscode.Uri): void {
  void openInDesigner(uri, DspfDesignerEditorProvider.viewType);
}

/** Same as openDesigner() above, but for the menu designer's custom editor. */
function openMenuDesigner(uri: vscode.Uri): void {
  void openInDesigner(uri, MenuDesignerEditorProvider.viewType);
}

/**
 * CustomTextEditorProvider for the visual designer. The underlying vscode.TextDocument
 * remains the single source of truth throughout: this class only ever reads it (to
 * build the initial/refreshed webview HTML) and writes to it via WorkspaceEdit (via
 * the same 'applyEdit' message handling the plain-WebviewPanel version used) - it never
 * holds its own separate copy of "the real state" the way a binary CustomEditorProvider
 * document model would.
 */
class DspfDesignerEditorProvider implements vscode.CustomTextEditorProvider {
  static readonly viewType = 'dspfDesigner.editor';

  constructor(private readonly context: vscode.ExtensionContext) {}

  resolveCustomTextEditor(document: vscode.TextDocument, webviewPanel: vscode.WebviewPanel, _token: vscode.CancellationToken): void {
    webviewPanel.webview.options = { enableScripts: true };

    const nonce = getNonce();
    const fileName = document.fileName.split(/[\\/]/).pop() || '';
    webviewPanel.webview.html = getWebviewHtml(webviewPanel.webview.cspSource, nonce, document.getText(), fileName, getUiStyle(this.context), getUiTheme(this.context), isSfgrDocument(document) ? 'sfgr' : 'dds');

    // Scoped per editor instance (resolveCustomTextEditor runs once per opened tab),
    // same echo-suppression pattern as before: ignore the onDidChangeTextDocument
    // event our OWN applyEdit call below produces, so we don't immediately re-push
    // the just-applied text back into the webview as if it were an external change.
    let applyingFromWebview = false;

    const changeSub = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() !== document.uri.toString()) return;
      // Dirty-state push (Suggestion C) happens regardless of applyingFromWebview
      // below - our OWN applyEdit calls mark the document dirty exactly the same
      // way a real edit would, so the Save button's own indicator needs to know
      // about it too, not just externally-originated changes.
      postDirtyState(webviewPanel.webview, e.document);
      if (applyingFromWebview) return;
      webviewPanel.webview.postMessage({ type: 'externalUpdate', text: e.document.getText() });
    });
    // Catches the "just saved, now clean" transition - onDidChangeTextDocument
    // alone doesn't fire on save (no text changes), so without this the Save
    // button's indicator would keep showing dirty after a successful save,
    // whether via this panel's own Save button or VS Code's native Ctrl+S.
    const saveSub = vscode.workspace.onDidSaveTextDocument((saved) => {
      if (saved.uri.toString() !== document.uri.toString()) {
        void sendWsuDefinitions(); // a saved file definition member may change a length
        return;
      }
      postDirtyState(webviewPanel.webview, saved);
    });
    // Initial state - the document could already be dirty when the designer
    // opens (e.g. edited just before opening it here), so the button needs to
    // reflect that from the very first render, not just after the next edit.
    postDirtyState(webviewPanel.webview, document);

    // E13e: a WSU program's field lengths may be in its file definition members, files beside it named after them
    const sendWsuDefinitions = async () => {
      if (!isSfgrDocument(document)) return;
      const wanted = SfgrWsuFiles.members(document.getText());
      const files: { name: string; text: string }[] = [];
      if (wanted.length) {
        try {
          const folder = vscode.Uri.joinPath(document.uri, '..');
          const entries = await vscode.workspace.fs.readDirectory(folder);
          const own = document.uri.path.split('/').pop() || '';
          for (const name of SfgrWsuFiles.matching(wanted, entries.filter((e) => e[1] !== vscode.FileType.Directory).map((e) => e[0]), own)) {
            const uri = vscode.Uri.joinPath(folder, name);
            const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
            files.push({ name, text: open ? open.getText() : Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8') });
          }
        } catch {
          // a folder that cannot be listed leaves the lengths unknown; the panel says so
        }
      }
      webviewPanel.webview.postMessage({ type: 'wsuDefinitions', files });
    };

    // Task L18: pushes a fresh "IBM i: Connected/Not connected/Not installed"
    // status to the webview's badge. Called on 'ready' (so the badge is
    // populated immediately, before the person clicks anything that needs a
    // connection), right after every Code-for-i-dependent action below (so a
    // just-established or just-dropped connection is reflected without waiting
    // for the next poll), on a cheap poll while the panel is open (catches a
    // connection made/lost from OUTSIDE this panel - e.g. Code for i's own
    // connection tree), and on vscode.extensions.onDidChange (catches Code for
    // i being installed or uninstalled while this panel is already open). once
    // per panel and per connection, ask the connected job for its DATFMT /
    // DATSEP and hand them to the webview. Failures are silent on purpose - the
    // preview keeps its MDY / slash assumption (a missing procedure library, no
    // authority, an older system); the badge already says whether IBM i is
    // connected.
    let jobDateSent = false;
    let jobDateAttempts = 0;
    const sendJobDateFormat = async () => {
      const connection = await getConnectedCodeForIBMi();
      if (!connection) { jobDateSent = false; jobDateAttempts = 0; return; }
      // At most three tries per connection (a transient failure may clear; a
      // missing authority will not - never hammer the system every poll).
      if (jobDateSent || jobDateAttempts >= 3) return;
      jobDateSent = true;
      jobDateAttempts++;
      const result = await JobDateFormat.fetchJobDateFormat(connection, { ensureLibrary: ensureIsdaTempLibrary });
      if (result.ok) {
        webviewPanel.webview.postMessage({ type: 'jobDateFormat', ok: true, dateFormat: result.dateFormat, dateSeparator: result.dateSeparator });
      } else {
        jobDateSent = false;
      }
    };
    // Tells the webview how long a line the source can hold. An IBM i member answers with its
    // source file's SRCDTA width (80 if that cannot be read - and it is asked again on the next
    // connection poll while only the default is known); a local or stream file has no limit, sent
    // as null.
    let sourceLineWidthSent = false;
    let lastSourceLineWidth: number | null | undefined;
    // Posts only when the answer differs from the last one: the webview re-renders on every message, and
    // this runs on the 10-second connection poll.
    const postSourceLineWidth = (maxLength: number | null, source: string) => {
      if (lastSourceLineWidth === maxLength) return;
      lastSourceLineWidth = maxLength;
      webviewPanel.webview.postMessage({ type: 'sourceLineWidth', maxLength, source });
    };
    const sendSourceLineWidth = async () => {
      if (sourceLineWidthSent) return;
      const member = parseMemberUri(document.uri);
      if (!member) {
        sourceLineWidthSent = true;
        postSourceLineWidth(null, 'local');
        return;
      }
      const connection = await getConnectedCodeForIBMi();
      if (!connection) {
        postSourceLineWidth(SourceLineWidth.DEFAULT_WIDTH, 'default');
        return;
      }
      const result = await SourceLineWidth.fetchSourceLineMax(connection, member);
      sourceLineWidthSent = result.source === 'member';
      postSourceLineWidth(result.maxLength, result.source);
    };
    const sendCodeForIStatus = async () => {
      const status = await getCodeForIStatus();
      webviewPanel.webview.postMessage({ type: 'codeForIStatus', installed: status.installed, connected: status.connected });
      void sendSourceLineWidth();
      if (status.connected) void sendJobDateFormat();
      else { jobDateSent = false; jobDateAttempts = 0; }
    };
    const statusPollInterval = setInterval(() => { void sendCodeForIStatus(); }, 10000);
    const extChangeSub = vscode.extensions.onDidChange(() => { void sendCodeForIStatus(); });

    // Task L38: pushes the global modification-tracking defaults to the
    // webview - once up front (on 'ready', same timing sendCodeForIStatus
    // uses) and again whenever either setting changes while this panel is
    // still open, so a settings.json edit made mid-session is reflected
    // without needing to reopen the designer. The webview's own session
    // state (checkbox/tag box) only reads this as a STARTING value - see
    // getModTrackingConfig's own doc comment.
    const sendModTrackingConfig = () => {
      const cfg = getModTrackingConfig();
      webviewPanel.webview.postMessage({ type: 'modTrackingConfig', enabled: cfg.enabled, tag: cfg.tag, position: cfg.position, keepRemoved: cfg.keepRemoved });
    };
    // Task E9b: the offline date-separator fallback for the Y / W edit-code preview.
    const sendPreviewDateSeparator = () => {
      const value = vscode.workspace.getConfiguration('isda').get<string>('previewDateSeparator', '');
      webviewPanel.webview.postMessage({ type: 'previewDateSeparator', value });
    };
    // Task E4f: isda.messageFiles - the message files the Browse... picker offers. Sent with the entries that are not
    // valid names, so the picker can say which ones were ignored; a change is sent at once (the picker reads it on open).
    const sendMessageFiles = () => {
      const parsed = MessageFile.parseMessageFilesSetting(vscode.workspace.getConfiguration('isda').get<unknown>('messageFiles', []));
      webviewPanel.webview.postMessage({ type: 'messageFiles', files: parsed.files.map((f) => ({ library: f.library, name: f.name, ref: f.ref })), ignored: parsed.ignored });
    };
    const messageFilesSub = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('isda.messageFiles')) sendMessageFiles();
    });
    // Task E5e: isda.export.* (default format, PNG scale, ruler, text style) - sent on 'ready' and again on a change.
    const exportEntry = { panel: webviewPanel, document };
    exportDesigners.add(exportEntry);
    const exportSettingsSub = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('isda.export')) sendExportSettings(webviewPanel.webview);
    });
    const previewDateSeparatorSub = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('isda.previewDateSeparator')) sendPreviewDateSeparator();
    });
    const modTrackingConfigSub = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('isda.trackSourceModifications') || e.affectsConfiguration('isda.modificationTag') || e.affectsConfiguration('isda.modificationTagPosition') || e.affectsConfiguration('isda.keepRemovedLines')) {
        sendModTrackingConfig();
      }
    });

    const sendSfgrDialect = () => {
      if (isSfgrDocument(document)) webviewPanel.webview.postMessage({ type: 'sfgrDialect', value: sfgrDialectSetting() });
    };
    const sfgrDialectSub = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('isda.sfgr.dialect')) sendSfgrDialect();
    });

    const messageSub = webviewPanel.webview.onDidReceiveMessage(async (msg) => {
      if (msg.type === 'applyEdit') {
        const fullRange = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
        const edit = new vscode.WorkspaceEdit();
        edit.replace(document.uri, fullRange, msg.text);
        applyingFromWebview = true;
        await vscode.workspace.applyEdit(edit);
        applyingFromWebview = false;
      } else if (msg.type === 'error') {
        vscode.window.showErrorMessage('iSDA: ' + msg.message);
      } else if (msg.type === 'resolveReferencedField' || msg.type === 'resolveAllReferencedFields') {
        await handleResolveReferencedField(document, webviewPanel.webview, msg);
        await sendCodeForIStatus();
      } else if (msg.type === 'listDatabaseFields') {
        await handleListDatabaseFields(webviewPanel.webview, msg);
        await sendCodeForIStatus();
      } else if (msg.type === 'addFieldsFromDatabase') {
        await handleAddFieldsFromDatabase(document, webviewPanel.webview, msg);
        await sendCodeForIStatus();
      } else if (msg.type === 'compileDspf') {
        await compileDspf(document.uri, webviewPanel.webview);
        await sendCodeForIStatus();
      } else if (msg.type === 'saveDocument') {
        await handleSaveDocument(document, undefined, webviewPanel.webview);
      } else if (msg.type === 'setUiStyle') {
        await this.context.globalState.update(UI_STYLE_KEY, msg.value);
      } else if (msg.type === 'setUiTheme') {
        await this.context.globalState.update(UI_THEME_KEY, msg.value);
      } else if (msg.type === 'saveSimulatorState') {
        // Tasks E3c / E3f: the file's scenarios and stored run-time values. workspaceState only - the DDS source is never written.
        await IndicatorSim.saveFileState(this.context.workspaceState, document.uri.toString(), { scenarios: msg.scenarios, values: msg.values });
      } else if (msg.type === 'requestMessageTexts') {
        await handleRequestMessageTexts(webviewPanel.webview, msg);
      } else if (msg.type === 'listMessageFile') {
        await handleListMessageFile(webviewPanel.webview, msg);
      } else if (msg.type === ScreenExportUi.MESSAGE_TYPE) {
        await handleExportScreen(document, msg);
      } else if (msg.type === 'ready') {
        // A (re)loaded webview starts with no line width, so the next answer is always posted.
        lastSourceLineWidth = undefined;
        sourceLineWidthSent = false;
        const simulatorState = IndicatorSim.loadFileState(this.context.workspaceState, document.uri.toString());
        webviewPanel.webview.postMessage({ type: 'simulatorState', scenarios: simulatorState.scenarios, values: simulatorState.values });
        await sendCodeForIStatus();
        sendModTrackingConfig();
        sendMessageFiles();
        sendSfgrDialect();
        await sendWsuDefinitions();
        sendExportSettings(webviewPanel.webview);
        // E2e: a designer opened (or reloaded) after a failed compile still shows the messages that are in the Problems panel.
        const existing = compileHub ? compileHub.getTracked(document.uri) : [];
        if (existing.length) postCompileMessages(webviewPanel.webview, existing, false);
        sendPreviewDateSeparator();
      }
    });

    // E2e: the compile messages of this document follow into the designer (moved or dropped by edits, replaced by a compile).
    const documentKey = document.uri.toString();
    const compileMessagesSub = compileHub
      ? compileHub.onDidChangeTracked((changedUri, diagnostics, reason) => {
          if (changedUri.toString() === documentKey && reason !== 'close') postCompileMessages(webviewPanel.webview, diagnostics, reason === 'set');
        })
      : { dispose() {} };

    webviewPanel.onDidDispose(() => {
      changeSub.dispose();
      saveSub.dispose();
      sfgrDialectSub.dispose();
      messageSub.dispose();
      clearInterval(statusPollInterval);
      extChangeSub.dispose();
      modTrackingConfigSub.dispose();
      previewDateSeparatorSub.dispose();
      messageFilesSub.dispose();
      exportSettingsSub.dispose();
      exportDesigners.delete(exportEntry);
      compileMessagesSub.dispose();
    });
  }
}

/**
 * CustomTextEditorProvider for the menu designer. The MNUDDS document itself
 * follows the exact same single-source-of-truth / WorkspaceEdit pattern as
 * DspfDesignerEditorProvider (it IS a DSPF, reusing the same parser/engine in
 * the webview - see menuWebviewTemplate.ts). The companion MNUCMD member is
 * different: it's a *separate* document that usually isn't open in any
 * editor, so this writes to it directly via vscode.workspace.fs by default -
 * the same approach createNewDspf() below already uses to create a brand-new
 * file - EXCEPT when that member happens to already be open in its own
 * editor tab, in which case it's edited via WorkspaceEdit against that
 * document instead (keeping its buffer, dirty-dot, and undo stack correct),
 * and external edits to it are echoed back into the options panel the same
 * way external edits to the MNUDDS document already are. What's still not
 * handled: reconciling the companion member being open in a *second* menu
 * designer at the same time (two designer instances racing to write it) -
 * a genuinely rarer case than "someone has the plain text member open",
 * left for later.
 */
class MenuDesignerEditorProvider implements vscode.CustomTextEditorProvider {
  static readonly viewType = 'dspfDesigner.menuEditor';

  constructor(private readonly context: vscode.ExtensionContext) {}

  async resolveCustomTextEditor(document: vscode.TextDocument, webviewPanel: vscode.WebviewPanel, _token: vscode.CancellationToken): Promise<void> {
    webviewPanel.webview.options = { enableScripts: true };

    const nonce = getNonce();
    const fileName = document.fileName.split(/[\\/]/).pop() || '';
    const commandUri = getMenuCommandMemberUri(document.uri);
    const commandFileName = commandUri ? commandUri.path.split('/').pop() || '' : '';

    let commandSource = '';
    let commandStatus: MenuCommandSourceStatus = 'unsupported';
    if (commandUri) {
      try {
        const bytes = await vscode.workspace.fs.readFile(commandUri);
        commandSource = Buffer.from(bytes).toString('utf8');
        commandStatus = 'loaded';
      } catch {
        commandStatus = 'missing'; // no MNUCMD member yet - created on first edit
      }
    }

    webviewPanel.webview.html = getMenuWebviewHtml(
      webviewPanel.webview.cspSource,
      nonce,
      document.getText(),
      commandSource,
      fileName,
      commandFileName,
      commandStatus,
      getUiStyle(this.context),
      getUiTheme(this.context)
    );

    // Same echo-suppression pattern as DspfDesignerEditorProvider, scoped to this
    // editor instance's own applyEdit calls against the MNUDDS document.
    let applyingFromWebview = false;
    // Same idea, scoped to our own writes to the companion MNUCMD document -
    // only meaningful when that document is actually open (see below).
    let applyingCommandFromWebview = false;

    // Suggestion C - the Save button covers BOTH documents for the menu
    // designer (see handleSaveDocument's own doc comment), so its dirty
    // indicator needs to reflect BOTH too - dirty if either is. The
    // companion document only has meaningful isDirty/save semantics while
    // it's actually open in some editor (same "only meaningful when open"
    // scoping commandChangeSub below already uses) - vscode.workspace.
    // textDocuments is searched fresh each call rather than cached, since
    // whether it's open can change over this panel's own lifetime.
    function pushMenuDirtyState(): void {
      const openCommandDoc = commandUri ? vscode.workspace.textDocuments.find((d) => d.uri.toString() === commandUri!.toString()) : undefined;
      postDirtyState(webviewPanel.webview, document, ...(openCommandDoc ? [openCommandDoc] : []));
    }

    const changeSub = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() !== document.uri.toString()) return;
      pushMenuDirtyState();
      if (applyingFromWebview) return;
      webviewPanel.webview.postMessage({ type: 'externalUpdate', text: e.document.getText() });
    });

    // If someone edits the companion MNUCMD member directly (its own editor
    // tab, another extension, etc.) while this menu designer is open, reflect
    // that back into the options panel - the same "stay in sync with the real
    // document" contract the MNUDDS side already has via changeSub above.
    const commandChangeSub = commandUri
      ? vscode.workspace.onDidChangeTextDocument((e) => {
          if (!commandUri || e.document.uri.toString() !== commandUri.toString()) return;
          pushMenuDirtyState();
          if (applyingCommandFromWebview) return;
          webviewPanel.webview.postMessage({ type: 'externalCommandUpdate', text: e.document.getText() });
        })
      : undefined;

    // Task L18: same badge-status pattern as DspfDesignerEditorProvider -
    // Compile Menu (CRTMNU) is this designer's own Code-for-i-dependent
    // action, so the same reasoning applies (upfront visibility beats
    // finding out via a failed compile).
    const sendCodeForIStatus = async () => {
      const status = await getCodeForIStatus();
      webviewPanel.webview.postMessage({ type: 'codeForIStatus', installed: status.installed, connected: status.connected });
    };
    const statusPollInterval = setInterval(() => { void sendCodeForIStatus(); }, 10000);
    const extChangeSub = vscode.extensions.onDidChange(() => { void sendCodeForIStatus(); });

    // Task M8: same modification-tracking config push as
    // DspfDesignerEditorProvider's own sendModTrackingConfig/
    // modTrackingConfigSub (see that copy's own doc comment) - the setting
    // is shared across both designers (isda.trackSourceModifications/
    // isda.modificationTag), so the menu designer's webview needs the exact
    // same 'modTrackingConfig' push on 'ready' and on a live settings.json
    // change while this panel is open.
    const sendModTrackingConfig = () => {
      const cfg = getModTrackingConfig();
      webviewPanel.webview.postMessage({ type: 'modTrackingConfig', enabled: cfg.enabled, tag: cfg.tag, position: cfg.position, keepRemoved: cfg.keepRemoved });
    };
    const modTrackingConfigSub = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('isda.trackSourceModifications') || e.affectsConfiguration('isda.modificationTag') || e.affectsConfiguration('isda.modificationTagPosition') || e.affectsConfiguration('isda.keepRemovedLines')) {
        sendModTrackingConfig();
      }
    });

    // Same "just saved, now clean" transition as the DSPF designer's own
    // saveSub - covers both documents, since either one being saved
    // (independently - e.g. someone Ctrl+S's just the MNUCMD tab) should
    // update the SAME combined indicator.
    const saveSub = vscode.workspace.onDidSaveTextDocument((saved) => {
      if (saved.uri.toString() !== document.uri.toString() && (!commandUri || saved.uri.toString() !== commandUri.toString())) return;
      pushMenuDirtyState();
    });
    pushMenuDirtyState();


    const messageSub = webviewPanel.webview.onDidReceiveMessage(async (msg) => {
      if (msg.type === 'applyEdit') {
        const fullRange = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
        const edit = new vscode.WorkspaceEdit();
        edit.replace(document.uri, fullRange, msg.text);
        applyingFromWebview = true;
        await vscode.workspace.applyEdit(edit);
        applyingFromWebview = false;
      } else if (msg.type === 'applyMenuCmdOptionEdit') {
        // Task M4 - concurrency-safe companion-file writes. The webview no
        // longer computes the full new command source itself (which would
        // mean applying its own edit against a commandText/cmdModel copy
        // that was only ever fresh at resolveCustomTextEditor() time,
        // possibly minutes ago) - it sends the structured edit(s) instead
        // (`{ numberValue, command }[]` - a delete/single-option-change
        // sends one, a swap sends two, applied together as one write so a
        // reader never observes a half-swapped intermediate state), and
        // THIS handler always re-reads the current base text immediately
        // before applying, right here, every time. That's what actually
        // closes the race: a second menu designer instance (a different
        // VS Code window/session, or a Code for i member editor, open on
        // the SAME menu's companion member) may have written a newer
        // version since this webview's own commandSource was captured: the
        // fresh read means an edit to option 3 from over here can no
        // longer clobber an edit to option 7 that landed over there in the
        // meantime - each write starts from whatever is actually on disk
        // (or in the open document's live buffer, if it's open) right now.
        // A genuinely concurrent edit to the EXACT SAME option is still
        // last-write-wins (no CRDT/OT here), which is an acceptable,
        // inherent limit for a plain-text companion file - the data-loss
        // risk this task called out was UNRELATED edits stomping each
        // other, and that's what this fixes.
        if (!commandUri) {
          vscode.window.showErrorMessage(
            'iSDA: this menu was not opened from an IBM i source member, so there is nowhere to save option-to-command mappings.'
          );
          return;
        }
        const openCommandDoc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === commandUri!.toString());
        let baseText: string;
        if (openCommandDoc) {
          baseText = openCommandDoc.getText();
        } else {
          try {
            const bytes = await vscode.workspace.fs.readFile(commandUri);
            baseText = Buffer.from(bytes).toString('utf8');
          } catch {
            baseText = ''; // no companion member yet - this edit creates it, same as before
          }
        }
        let newText = baseText;
        for (const oneEdit of msg.edits as { numberValue: number; command: string }[]) {
          newText = MnuCmdEngine.applyOptionCommand(newText, oneEdit.numberValue, oneEdit.command);
        }
        try {
          if (openCommandDoc) {
            const fullRange = new vscode.Range(openCommandDoc.positionAt(0), openCommandDoc.positionAt(openCommandDoc.getText().length));
            const edit = new vscode.WorkspaceEdit();
            edit.replace(openCommandDoc.uri, fullRange, newText);
            applyingCommandFromWebview = true;
            await vscode.workspace.applyEdit(edit);
            applyingCommandFromWebview = false;
          } else {
            await vscode.workspace.fs.writeFile(commandUri, Buffer.from(newText, 'utf8'));
          }
          // applyingCommandFromWebview (open-doc path) and the plain
          // writeFile path (no listener at all) both mean THIS webview
          // never gets its own write echoed back via commandChangeSub - so
          // tell it directly what the new merged truth is, both to keep
          // its own commandText/cmdModel from drifting stale after its own
          // edit, and so the NEXT edit from this same webview (before any
          // further external change) still starts from accurate data even
          // though the fresh-read above is what actually guarantees safety.
          webviewPanel.webview.postMessage({ type: 'menuCmdSaved', text: newText });
        } catch (err) {
          vscode.window.showErrorMessage(`iSDA: failed to save menu commands to ${commandUri.path}: ${err}`);
        }
      } else if (msg.type === 'requestMenuMessages') {
        await handleRequestMenuMessages(webviewPanel.webview, document.uri, msg);
      } else if (msg.type === 'compileMenu') {
        await compileMenu(document.uri);
        // E4e: the compile rewrote the messages, so what was read before is stale.
        const compiled = parseMemberUri(document.uri);
        if (compiled && messageResolver) messageResolver.clear(`${compiled.library}/${compiled.name}`);
        webviewPanel.webview.postMessage({ type: 'menuMessagesStale' });
        await sendCodeForIStatus();
      } else if (msg.type === 'openCommandSource') {
        // Bug fix (direct request) - opens the MNUCMD companion source
        // shown just above the Compile Menu button. commandUri is already
        // resolved (see its own declaration above) by
        // getMenuCommandMemberUri(document.uri) - the SAME source
        // file/library as this open MNUDDS member drives where this
        // opens, never anything separately configured.
        if (!commandUri) {
          vscode.window.showWarningMessage('iSDA: no command source location available for this document.');
        } else {
          let exists = true;
          try {
            await vscode.workspace.fs.stat(commandUri);
          } catch {
            exists = false;
          }
          if (!exists) {
            vscode.window.showInformationMessage(
              `iSDA: ${commandUri.path.split('/').pop()} doesn't exist yet - it's created automatically the first time you edit an option's command.`
            );
          } else {
            try {
              await vscode.window.showTextDocument(commandUri, { preview: false });
            } catch (err) {
              vscode.window.showErrorMessage(`iSDA: failed to open ${commandUri.path}: ${err}`);
            }
          }
        }
      } else if (msg.type === 'saveDocument') {
        const openCommandDocForSave = commandUri ? vscode.workspace.textDocuments.find((d) => d.uri.toString() === commandUri!.toString()) : undefined;
        await handleSaveDocument(document, openCommandDocForSave);
      } else if (msg.type === 'error') {
        vscode.window.showErrorMessage('iSDA: ' + msg.message);
      } else if (msg.type === 'setUiStyle') {
        await this.context.globalState.update(UI_STYLE_KEY, msg.value);
      } else if (msg.type === 'setUiTheme') {
        await this.context.globalState.update(UI_THEME_KEY, msg.value);
      } else if (msg.type === 'saveSimulatorState') {
        // Task E3g (E3c / E3f for the menu designer): the file's scenarios and stored run-time values. workspaceState
        // only - the DDS source is never written. Same entry (keyed by the member's URI) as the DSPF designer's, so a
        // scenario saved in one designer is there in the other.
        await IndicatorSim.saveFileState(this.context.workspaceState, document.uri.toString(), { scenarios: msg.scenarios, values: msg.values });
      } else if (msg.type === ScreenExportUi.MESSAGE_TYPE) {
        // Task E5e - the page built an export of the menu's screen.
        await handleExportScreen(document, msg);
      } else if (msg.type === 'ready') {
        const simulatorState = IndicatorSim.loadFileState(this.context.workspaceState, document.uri.toString());
        webviewPanel.webview.postMessage({ type: 'simulatorState', scenarios: simulatorState.scenarios, values: simulatorState.values });
        await sendCodeForIStatus();
        sendModTrackingConfig();
        sendExportSettings(webviewPanel.webview);
      }
    });

    // Task E5e: isda.export.* for the menu designer's Export screen, and the entry the command finds this panel by.
    const exportEntry = { panel: webviewPanel, document };
    exportDesigners.add(exportEntry);
    const exportSettingsSub = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('isda.export')) sendExportSettings(webviewPanel.webview);
    });

    webviewPanel.onDidDispose(() => {
      changeSub.dispose();
      commandChangeSub?.dispose();
      saveSub.dispose();
      messageSub.dispose();
      clearInterval(statusPollInterval);
      extChangeSub.dispose();
      modTrackingConfigSub.dispose();
      exportSettingsSub.dispose();
      exportDesigners.delete(exportEntry);
    });
  }
}

function getNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let text = '';
  for (let i = 0; i < 32; i++) text += chars.charAt(Math.floor(Math.random() * chars.length));
  return text;
}

// ---------------------------------------------------------------------
// Create New Display File
// ---------------------------------------------------------------------

interface DdsLineSpec {
  seq?: string;
  comment?: string;
  nameType?: string;
  name?: string;
  length?: string;
  dataType?: string;
  decimals?: string;
  usage?: string;
  line?: string;
  col?: string;
  func?: string;
}

/** Places each value at its exact 1-based DDS column - the same discipline as the
 *  test fixtures use, since fixed-column DDS punishes hand-spaced strings badly
 *  and a boilerplate is exactly the kind of thing that should never be hand-typed. */
function buildDdsLine(spec: DdsLineSpec): string {
  const chars: string[] = new Array(80).fill(' ');
  const put = (startCol: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      const idx = startCol - 1 + i;
      if (idx < 80) chars[idx] = text[i];
    }
  };
  put(1, (spec.seq ?? '').padEnd(5, ' ').slice(0, 5));
  put(6, 'A');
  if (spec.comment !== undefined) {
    put(7, '*');
    put(8, spec.comment);
    return chars.join('').replace(/\s+$/, '');
  }
  put(17, spec.nameType ?? ' ');
  put(19, spec.name ?? '');
  put(30, (spec.length ?? '').toString().padStart(5, ' ').slice(-5));
  put(35, spec.dataType ?? '');
  put(36, (spec.decimals ?? '').toString().padStart(2, ' ').slice(-2));
  put(38, spec.usage ?? '');
  put(39, (spec.line ?? '').toString().padStart(3, ' ').slice(-3));
  put(42, (spec.col ?? '').toString().padStart(3, ' ').slice(-3));
  put(45, spec.func ?? '');
  return chars.join('').replace(/\s+$/, '');
}

/** Fallback boilerplate for the plain 'RECORD' type (and buildTypedBoilerplateDspf's
 *  own defensive fallback below) - a title constant plus one sample output field,
 *  hand-built via buildDdsLine since there's no companion record or hidden fields
 *  to worry about for this type. */
function buildBoilerplateDspf(recordName: string, titleText: string): string {
  const lines = [
    buildDdsLine({ seq: '00010', comment: ' Generated by iSDA - Interactive Screen Design Aid' }),
    buildDdsLine({ seq: '00020', func: 'DSPSIZ(24 80 *DS3)' }),
    buildDdsLine({ seq: '00030', nameType: 'R', name: recordName }),
    buildDdsLine({ seq: '00040', line: '1', col: '2', func: "'" + titleText.replace(/'/g, "''") + "'" }),
    buildDdsLine({ seq: '00050', func: 'DSPATR(HI)' }),
    buildDdsLine({ seq: '00060', name: 'FIELD1', length: '10', dataType: 'A', usage: 'O', line: '3', col: '2' }),
  ];
  return lines.join('\n') + '\n';
}

/** Auto-generates a companion record name at CREATE time by appending
 *  `suffix`, truncating the main name to leave room within DDS's 10-char
 *  name limit, and falling back to a numbered variant on the vanishingly
 *  unlikely collision (e.g. a main name already ending in the same
 *  suffix after truncation). Shared by defaultSflctlName (SFL-family's
 *  SFLCTL companion) and buildTypedBoilerplateDspf's own MNUBAR-\>PULDWN
 *  companion below. */
function deriveCompanionName(mainName: string, suffix: string): string {
  const room = Math.max(1, 10 - suffix.length);
  const base = mainName.length > room ? mainName.slice(0, room) : mainName;
  const candidate = (base + suffix).slice(0, 10);
  if (candidate !== mainName) return candidate;
  const shorterRoom = Math.max(1, room - 1);
  return (base.slice(0, shorterRoom) + suffix + '2').slice(0, 10);
}

/** Auto-generates the SFLCTL companion record name for an SFL-family type
 *  at CREATE time, rather than prompting for it (unlike the in-designer "+
 *  Add record" wizard, which always asks) - "Create New Display File" stays
 *  a fast, few-question start; the name can be changed afterward in the
 *  designer like any other record. */
function defaultSflctlName(mainName: string): string {
  return deriveCompanionName(mainName, 'CTL');
}

/** Plain keyword-object literal shape every DspfWriter insert* function
 *  expects (same shape WebviewClientHelpers.buildTypedRecordPlan's own
 *  internal `kw` closure builds) - a bare valueless keyword when
 *  `parameters` is ''. */
function kw(name: string, parameters: string): any {
  return { name, parameters, conditions: [], raw: '', sourceLines: [] };
}

/** A single-choice pulldown/menu-bar-dropdown field: SNGCHCFLD plus three
 *  sample CHOICE(id 'text') entries ('New'/'Open'/'Save', the same
 *  placeholder trio a blank Windows-style File menu would show) - the
 *  real, functioning content a PULDWN record's own field needs (matching
 *  the CHOICE(id 'text')/SNGCHCFLD shape already verified elsewhere in
 *  this codebase - see dspfEngine.js's parseChoiceParams), not just a
 *  bare keyword with nothing to look at. `name` lets the MNUBAR case
 *  below and the standalone PULDWN case share this without a field-name
 *  collision when both exist in the same file. */
function sampleChoiceField(name: string, line: number): any {
  return {
    nameType: 'FIELD',
    name,
    length: 2,
    dataType: 'Y',
    decimalPositions: 0,
    usage: 'B',
    location: { line, column: 2 },
    keywords: [kw('SNGCHCFLD', ''), kw('CHOICE', "1 'New'"), kw('CHOICE', "2 'Open'"), kw('CHOICE', "3 'Save'")],
  };
}

/** Builds starter DDS source for a brand-new display file whose primary record
 *  is one of WebviewClientHelpers.RECORD_TYPES - reusing buildTypedRecordPlan,
 *  the exact same keywords/companion-record/hidden-fields decision table the
 *  in-designer "+ Add record" wizard uses, so the two entry points can't
 *  silently drift into different starter DDS for the same *structural*
 *  shape (SFLCTL companion, SFLMSG's hidden fields, etc.). On top of that
 *  shared foundation, this function adds a fuller, type-specific WORKED
 *  EXAMPLE - deliberately NOT pushed into buildTypedRecordPlan itself,
 *  since that table is shared with the in-designer "+ Add record" wizard
 *  (adding a record to a screen that already has content), where a full
 *  illustrative example would be unwanted clutter; a brand-new, otherwise
 *  empty display file benefits from one:
 *   - RECORD/USRDFN/WINDOW: title constant + one sample output field
 *     (unchanged from the original plain boilerplate).
 *   - SFL/SFLMSG/WDWSFL/PDNSFL: the SFLCTL companion gets the keyword set
 *     an SFL-family record actually needs to DISPLAY anything at runtime
 *     (`SFLSIZ`/`SFLPAG`/`SFLDSP`/`SFLDSPCTL`/`SFLCLR` - the in-designer
 *     wizard leaves these for the user to add via the SFLCTL picker's own
 *     panels, appropriate there since it's editing an already-considered
 *     screen; a brand-new file gets a subfile that actually WORKS out of
 *     the box) plus a title and "Opt"/"Description" column headers
 *     (skipped for SFLMSG, which has no user-defined columns); the detail
 *     record gets a numbered `OPTN` option field ahead of the sample
 *     output field, the standard SDA 1=Select/2=Change/4=Delete
 *     convention's own field (skipped entirely for SFLMSG, which needs no
 *     visible field beyond its two hidden ones - the message text itself
 *     is drawn by the system via `SFLMSGRCD`).
 *   - PULDWN: a real `SNGCHCFLD`/`CHOICE` selection field (sampleChoiceField)
 *     in place of the generic title+field - a title constant doesn't
 *     serve a standalone dropdown the way it does a full screen.
 *   - MNUBAR: keeps its title constant, but replaces the generic sample
 *     field with one real `MNUBARCHC` choice field wired to a NEW,
 *     auto-created PULDWN companion record (deriveCompanionName, 'P1'
 *     suffix) - inserted alongside it in this same call, itself carrying
 *     the same sampleChoiceField content as the standalone PULDWN case -
 *     so opening the designer shows an actual working "File" menu-bar
 *     item with a dropdown under it, not just a bare unwired keyword.
 *     This wiring is Create-New-Display-File-only, same reasoning as
 *     above: the in-designer wizard's own MNUBAR/PULDWN entries in
 *     RECORD_TYPES stay independently created, matching real SDA. */
function buildTypedBoilerplateDspf(recordName: string, titleText: string, type: string): string {
  let sourceLines = [
    buildDdsLine({ seq: '00010', comment: ' Generated by iSDA - Interactive Screen Design Aid' }),
    buildDdsLine({ seq: '00020', func: 'DSPSIZ(24 80 *DS3)' }),
  ];
  const baseModel = parseDspf(sourceLines.join('\n') + '\n');

  const sflFamily = WebviewClientHelpers.isSflFamilyRecordType(type);
  const sflctlName = sflFamily ? defaultSflctlName(recordName) : null;
  const sflmsgOpts = type === 'SFLMSG' ? { line: 24, keyName: 'MSGKEY', queueName: 'PGMQ', use276: false } : null;
  const plan = WebviewClientHelpers.buildTypedRecordPlan(type, recordName, sflctlName, null, sflmsgOpts);
  if (!plan) {
    // Shouldn't happen - sflctlName is always supplied above whenever the
    // type needs one - but a plain record is a safe, always-valid fallback
    // rather than throwing.
    return buildBoilerplateDspf(recordName, titleText);
  }

  // The SFLCTL companion's keyword set gets the "actually displays at
  // runtime" additions here (SFLSIZ/SFLPAG/SFLDSP/SFLDSPCTL/SFLCLR) -
  // appended to plan.dependent's own keywords rather than folded into
  // buildTypedRecordPlan itself, since that table is shared with the
  // in-designer wizard (see this function's own header comment for why).
  const dependent = plan.dependent
    ? { name: plan.dependent.name, keywords: plan.dependent.keywords.concat([kw('SFLSIZ', '0011'), kw('SFLPAG', '0010'), kw('SFLDSP', ''), kw('SFLDSPCTL', ''), kw('SFLCLR', '')]) }
    : null;

  sourceLines = dependent
    ? DspfWriter.insertTypedRecordWithDependent(baseModel, sourceLines, { name: recordName, keywords: plan.mainKeywords }, dependent)
    : DspfWriter.insertTypedRecord(baseModel, sourceLines, { name: recordName, keywords: plan.mainKeywords }, null);

  // SFLMSG's two hidden fields, one at a time with a reparse between each -
  // same reasoning as the in-designer wizard (buildWebviewTemplate.js): the
  // freshly created record doesn't exist in a stale model reference yet,
  // and skipping the reparse would place the second field back at the same
  // spot as the first.
  (plan.extraFields || []).forEach((spec) => {
    const midModel = parseDspf(sourceLines.join('\n') + '\n');
    const rec = midModel.records.find((r: any) => r.name === recordName);
    if (!rec) return;
    sourceLines = DspfWriter.insertField(rec, sourceLines, {
      nameType: 'FIELD',
      name: spec.name,
      location: { line: null, column: null },
      usage: spec.usage,
      keywords: spec.keywords,
    });
  });

  // PULDWN skips the generic title+field entirely in favor of a real
  // SNGCHCFLD/CHOICE selection field - a title constant doesn't serve a
  // standalone dropdown record the way it does a full screen.
  if (type === 'PULDWN') {
    const midModel = parseDspf(sourceLines.join('\n') + '\n');
    const rec = midModel.records.find((r: any) => r.name === recordName);
    if (rec) sourceLines = DspfWriter.insertField(rec, sourceLines, sampleChoiceField('PULOPT', 1));
    return sourceLines.join('\n') + '\n';
  }

  const titleRecordName = dependent ? dependent.name : recordName;
  let midModel = parseDspf(sourceLines.join('\n') + '\n');
  const titleRecord = midModel.records.find((r: any) => r.name === titleRecordName);
  if (titleRecord) {
    sourceLines = DspfWriter.insertField(titleRecord, sourceLines, {
      nameType: 'CONSTANT',
      constantValue: titleText,
      location: { line: 1, column: 2 },
      keywords: [kw('DSPATR', 'HI')],
    });
  }

  // SFL-family list types get "Opt"/"Description" column headers on the
  // control record (matching the OPTN/FIELD1 pair landed on the detail
  // record below) - skipped for SFLMSG, which has no user-defined columns
  // (the message text itself is drawn by the system via SFLMSGRCD).
  if (sflFamily && type !== 'SFLMSG' && titleRecord) {
    midModel = parseDspf(sourceLines.join('\n') + '\n');
    const ctlRecord = midModel.records.find((r: any) => r.name === titleRecordName);
    if (ctlRecord) {
      sourceLines = DspfWriter.insertField(ctlRecord, sourceLines, { nameType: 'CONSTANT', constantValue: 'Opt', location: { line: 3, column: 2 } });
      const afterOpt = parseDspf(sourceLines.join('\n') + '\n');
      const ctlRecord2 = afterOpt.records.find((r: any) => r.name === titleRecordName);
      if (ctlRecord2) sourceLines = DspfWriter.insertField(ctlRecord2, sourceLines, { nameType: 'CONSTANT', constantValue: 'Description', location: { line: 3, column: 8 } });
    }
  }

  // Sample content on the record the picked type is actually FOR: SFL-family
  // list types get a numbered OPTN option field (the standard SDA
  // 1=Select/2=Change/4=Delete convention's own field) ahead of a wider
  // FIELD1, matching a real subfile detail line - SFLMSG needs neither (no
  // visible field beyond its own two hidden ones). MNUBAR gets one real
  // MNUBARCHC choice field wired to a new PULDWN companion instead of the
  // generic field. Everything else keeps the original plain FIELD1.
  midModel = parseDspf(sourceLines.join('\n') + '\n');
  const mainRecord = midModel.records.find((r: any) => r.name === recordName);
  if (!mainRecord) return sourceLines.join('\n') + '\n';

  if (sflFamily && type === 'SFLMSG') {
    // Nothing further - the two hidden fields above are all this record needs.
  } else if (sflFamily) {
    sourceLines = DspfWriter.insertField(mainRecord, sourceLines, { nameType: 'FIELD', name: 'OPTN', length: 2, dataType: 'Y', decimalPositions: 0, usage: 'B', location: { line: 1, column: 2 } });
    const afterOptn = parseDspf(sourceLines.join('\n') + '\n');
    const detailRecord = afterOptn.records.find((r: any) => r.name === recordName);
    if (detailRecord) sourceLines = DspfWriter.insertField(detailRecord, sourceLines, { nameType: 'FIELD', name: 'FIELD1', length: 30, dataType: 'A', usage: 'O', location: { line: 1, column: 8 } });
  } else if (type === 'MNUBAR') {
    const pulldownName = deriveCompanionName(recordName, 'P1');
    sourceLines = DspfWriter.insertTypedRecord(parseDspf(sourceLines.join('\n') + '\n'), sourceLines, { name: pulldownName, keywords: [] }, null);
    const afterPulldown = parseDspf(sourceLines.join('\n') + '\n');
    const pulldownRecord = afterPulldown.records.find((r: any) => r.name === pulldownName);
    if (pulldownRecord) sourceLines = DspfWriter.insertField(pulldownRecord, sourceLines, sampleChoiceField('PULOPT', 1));
    const withPulldownField = parseDspf(sourceLines.join('\n') + '\n');
    const mnubarRecord = withPulldownField.records.find((r: any) => r.name === recordName);
    if (mnubarRecord) {
      sourceLines = DspfWriter.insertField(mnubarRecord, sourceLines, {
        nameType: 'FIELD',
        name: 'MNUFLD',
        length: 2,
        dataType: 'Y',
        decimalPositions: 0,
        usage: 'B',
        location: { line: 2, column: 2 },
        keywords: [kw('MNUBARCHC', "1 " + pulldownName + " 'File'")],
      });
    }
  } else {
    sourceLines = DspfWriter.insertField(mainRecord, sourceLines, {
      nameType: 'FIELD',
      name: 'FIELD1',
      length: 10,
      dataType: 'A',
      usage: 'O',
      location: { line: titleRecordName === recordName ? 3 : 1, column: 2 },
    });
  }

  return sourceLines.join('\n') + '\n';
}

/** DDS names: up to 10 chars, must start with a letter, alphanumeric plus @#$ after that. */
function validateDdsName(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return 'Required';
  if (trimmed.length > 10) return 'Cannot exceed 10 characters';
  if (!/^[A-Za-z][A-Za-z0-9@#$]*$/.test(trimmed)) return 'Must start with a letter, and contain only letters, digits, @, #, $';
  return null;
}

async function createNewDspf(targetUri?: vscode.Uri): Promise<void> {
  const codeForIBMi = await getConnectedCodeForIBMi();

  let destination: 'local' | 'remote' = 'local';
  if (codeForIBMi) {
    const choice = await vscode.window.showQuickPick(
      [
        { label: '$(folder) Local workspace', value: 'local' as const },
        { label: '$(server) Connected IBM i system', value: 'remote' as const, description: 'Adds a member via ADDPFM' },
      ],
      { placeHolder: 'Where should the new display file be created?' }
    );
    if (!choice) return;
    destination = choice.value;
  }

  const recordInfo = await promptForRecordInfo(destination === 'remote' ? 'SCREEN1' : 'SCREEN1');
  if (!recordInfo) return;
  const { source, baseName } = recordInfo;

  if (destination === 'remote') {
    await createRemoteMember(codeForIBMi!, baseName, source);
  } else {
    await createLocalFile(targetUri, baseName, source);
  }
}

/** Prompts for member/file name, record TYPE, record name, and title; returns
 *  the built, self-validated boilerplate source (parsed with our own parser
 *  before being handed back, so a boilerplate bug fails loudly here rather
 *  than shipping a broken starter file either locally or - worse - as a real
 *  member on the IBM i).
 *
 *  The record-type step reuses WebviewClientHelpers.RECORD_TYPES - the same
 *  9 real-SDA types the in-designer "+ Add record" wizard offers - so a new
 *  display file can start from a subfile, window, pull-down menu, etc.
 *  instead of always the plain basic-screen boilerplate. Deliberately stays
 *  a fast, few-question flow: SFL-family types auto-name their SFLCTL
 *  companion and SFLMSG takes the wizard's own defaults (line 24,
 *  MSGKEY/PGMQ fields, no 276-byte queue) rather than prompting for any of
 *  that up front - all of it can be changed afterward in the designer like
 *  any other record/field. */
async function promptForRecordInfo(defaultBaseName: string): Promise<{ baseName: string; source: string } | undefined> {
  const nameInput = await vscode.window.showInputBox({
    prompt: 'Display file / member name',
    placeHolder: defaultBaseName,
    value: defaultBaseName,
    validateInput: (value) => validateDdsName(value.trim().replace(/\.dspf$/i, '')),
  });
  if (!nameInput) return undefined;
  const baseName = nameInput.trim().replace(/\.dspf$/i, '').toUpperCase();

  const typeChoice = await vscode.window.showQuickPick(
    WebviewClientHelpers.RECORD_TYPES.map((t) => ({ label: t.label, value: t.value })),
    { placeHolder: 'Starting record type (same as the designer\u2019s "+ Add record" wizard - you can add more records afterward)' }
  );
  if (!typeChoice) return undefined;
  const type = typeChoice.value;

  const recordName = await vscode.window.showInputBox({
    prompt: 'Primary record format name',
    placeHolder: 'RECORD1',
    value: 'RECORD1',
    validateInput: validateDdsName,
  });
  if (!recordName) return undefined;

  const titleText = (await vscode.window.showInputBox({
    prompt: 'Screen title (shown as a constant on the first line)',
    placeHolder: baseName,
    value: baseName,
  })) ?? baseName;

  const source = buildTypedBoilerplateDspf(recordName.trim().toUpperCase(), titleText, type);

  const parsed = parseDspf(source);
  if (parsed.errors.length > 0) {
    vscode.window.showErrorMessage('iSDA: generated boilerplate failed to parse - not writing anything. This is a bug in iSDA itself, please report it.');
    return undefined;
  }

  return { baseName, source };
}

async function createLocalFile(targetUri: vscode.Uri | undefined, baseName: string, source: string): Promise<void> {
  let folderUri = targetUri;
  if (folderUri) {
    const stat = await vscode.workspace.fs.stat(folderUri);
    if (stat.type !== vscode.FileType.Directory) {
      folderUri = vscode.Uri.joinPath(folderUri, '..');
    }
  } else {
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders || workspaceFolders.length === 0) {
      vscode.window.showErrorMessage('iSDA: open a workspace folder before creating a display file.');
      return;
    }
    folderUri =
      workspaceFolders.length === 1
        ? workspaceFolders[0].uri
        : (await vscode.window.showWorkspaceFolderPick())?.uri;
    if (!folderUri) return; // user cancelled the folder pick
  }

  const fileName = baseName + '.dspf';
  const fileUri = vscode.Uri.joinPath(folderUri, fileName);
  try {
    await vscode.workspace.fs.stat(fileUri);
    const overwrite = await vscode.window.showWarningMessage(`${fileName} already exists. Overwrite?`, { modal: true }, 'Overwrite');
    if (overwrite !== 'Overwrite') return;
  } catch {
    // File doesn't exist - normal case, proceed.
  }

  try {
    await vscode.workspace.fs.writeFile(fileUri, Buffer.from(source, 'utf8'));
    const doc = await vscode.workspace.openTextDocument(fileUri);
    await vscode.window.showTextDocument(doc);
    openDesigner(doc.uri);
  } catch (err) {
    vscode.window.showErrorMessage(`iSDA: failed to create display file: ${err}`);
  }
}

// ---------------------------------------------------------------------
// Create New Menu
// ---------------------------------------------------------------------

/** Menu-shaped boilerplate: same DDS mechanics as buildBoilerplateDspf(), but
 *  with two numbered option constants instead of an input field, so the
 *  result satisfies isLikelyMenuFile()'s own "2+ numbered-option constants"
 *  heuristic the moment it's created (verified again in promptForMenuInfo()
 *  below rather than just assumed). recordName MUST equal the menu member
 *  name - CRTMNU's own requirement (see "Compile Menu" in README/CHANGELOG) -
 *  so unlike buildBoilerplateDspf() there's no separate record-name prompt. */
function buildBoilerplateMnu(recordName: string, titleText: string): string {
  const lines = [
    buildDdsLine({ seq: '00010', comment: ' Generated by iSDA - Interactive Screen Design Aid' }),
    buildDdsLine({ seq: '00020', func: 'DSPSIZ(24 80 *DS3)' }),
    buildDdsLine({ seq: '00030', nameType: 'R', name: recordName }),
    buildDdsLine({ seq: '00040', line: '1', col: '2', func: "'" + titleText.replace(/'/g, "''") + "'" }),
    buildDdsLine({ seq: '00050', func: 'DSPATR(HI)' }),
    buildDdsLine({ seq: '00060', line: '4', col: '5', func: "'1. Option 1'" }),
    buildDdsLine({ seq: '00070', line: '5', col: '5', func: "'2. Option 2'" }),
  ];
  return lines.join('\n') + '\n';
}

/** The companion MNUCMD member starts empty (just a header comment - a
 *  comment line round-trips fine through mnuCmdEngine.parseMnuCmd, see its
 *  own header) rather than pre-guessing commands for the two starter
 *  options: the menu designer already handles an empty/missing companion
 *  member gracefully (an option with no mapped command just shows "not
 *  correct" if selected, and Compile Menu warns rather than failing - see
 *  compileMenu() above), so there's nothing meaningful to fill in here
 *  without inventing a command the person didn't ask for. */
function buildBoilerplateMnuCmd(): string {
  return '* Generated by iSDA - Interactive Screen Design Aid\n';
}

/** Same self-validation discipline as promptForRecordInfo(): the built
 *  boilerplate is parsed with our own parser, AND checked against the same
 *  "2+ numbered-option constants" shape isLikelyMenuFile() looks for,
 *  before ever being handed back to write anywhere. */
async function promptForMenuInfo(defaultBaseName: string): Promise<{ baseName: string; source: string; commandSource: string } | undefined> {
  const nameInput = await vscode.window.showInputBox({
    prompt: 'Menu / member name (also the DDS record format name - CRTMNU requires them to match)',
    placeHolder: defaultBaseName,
    value: defaultBaseName,
    validateInput: (value) => validateDdsName(value.trim().replace(/\.mnudds$/i, '')),
  });
  if (!nameInput) return undefined;
  const baseName = nameInput.trim().replace(/\.mnudds$/i, '').toUpperCase();

  const titleText = (await vscode.window.showInputBox({
    prompt: 'Menu title (shown as a constant on the first line)',
    placeHolder: baseName,
    value: baseName,
  })) ?? baseName;

  const source = buildBoilerplateMnu(baseName, titleText);
  const commandSource = buildBoilerplateMnuCmd();

  const parsed = parseDspf(source);
  if (parsed.errors.length > 0) {
    vscode.window.showErrorMessage('iSDA: generated menu boilerplate failed to parse - not writing anything. This is a bug in iSDA itself, please report it.');
    return undefined;
  }
  const optionMatches = source.match(/'\s*\d{1,2}[.)]\s+\S/g);
  if (!optionMatches || optionMatches.length < 2) {
    vscode.window.showErrorMessage('iSDA: generated menu boilerplate did not look like a menu - not writing anything. This is a bug in iSDA itself, please report it.');
    return undefined;
  }

  return { baseName, source, commandSource };
}

async function createNewMenu(targetUri?: vscode.Uri): Promise<void> {
  const codeForIBMi = await getConnectedCodeForIBMi();

  let destination: 'local' | 'remote' = 'local';
  if (codeForIBMi) {
    const choice = await vscode.window.showQuickPick(
      [
        { label: '$(folder) Local workspace', value: 'local' as const },
        { label: '$(server) Connected IBM i system', value: 'remote' as const, description: 'Adds both members via ADDPFM' },
      ],
      { placeHolder: 'Where should the new menu be created?' }
    );
    if (!choice) return;
    destination = choice.value;
  }

  const menuInfo = await promptForMenuInfo('MENU1');
  if (!menuInfo) return;
  const { baseName, source, commandSource } = menuInfo;

  if (destination === 'remote') {
    await createRemoteMenuMembers(codeForIBMi!, baseName, source, commandSource);
  } else {
    await createLocalMenuFiles(targetUri, baseName, source, commandSource);
  }
}

/** Writes the MNUDDS member and its paired MNUCMD companion together, since
 *  (per README's "Known limitations") a menu is unusable without both - the
 *  whole point of this command. Local convention (see getMenuCommandMemberUri)
 *  is a sibling `<basename>QQ.mnucmd` file next to `<basename>.mnudds`. */
async function createLocalMenuFiles(targetUri: vscode.Uri | undefined, baseName: string, source: string, commandSource: string): Promise<void> {
  let folderUri = targetUri;
  if (folderUri) {
    const stat = await vscode.workspace.fs.stat(folderUri);
    if (stat.type !== vscode.FileType.Directory) {
      folderUri = vscode.Uri.joinPath(folderUri, '..');
    }
  } else {
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders || workspaceFolders.length === 0) {
      vscode.window.showErrorMessage('iSDA: open a workspace folder before creating a menu.');
      return;
    }
    folderUri =
      workspaceFolders.length === 1
        ? workspaceFolders[0].uri
        : (await vscode.window.showWorkspaceFolderPick())?.uri;
    if (!folderUri) return; // user cancelled the folder pick
  }

  const fileName = baseName + '.mnudds';
  const commandFileName = baseName + 'QQ.mnucmd';
  const fileUri = vscode.Uri.joinPath(folderUri, fileName);
  const commandFileUri = vscode.Uri.joinPath(folderUri, commandFileName);

  const existingNames: string[] = [];
  for (const candidate of [
    { uri: fileUri, name: fileName },
    { uri: commandFileUri, name: commandFileName },
  ]) {
    try {
      await vscode.workspace.fs.stat(candidate.uri);
      existingNames.push(candidate.name);
    } catch {
      // Doesn't exist - normal case, proceed.
    }
  }
  if (existingNames.length > 0) {
    const verb = existingNames.length > 1 ? 'already exist' : 'already exists';
    const overwrite = await vscode.window.showWarningMessage(`${existingNames.join(' and ')} ${verb}. Overwrite?`, { modal: true }, 'Overwrite');
    if (overwrite !== 'Overwrite') return;
  }

  try {
    await vscode.workspace.fs.writeFile(fileUri, Buffer.from(source, 'utf8'));
    await vscode.workspace.fs.writeFile(commandFileUri, Buffer.from(commandSource, 'utf8'));
    const doc = await vscode.workspace.openTextDocument(fileUri);
    await vscode.window.showTextDocument(doc);
    openMenuDesigner(doc.uri);
  } catch (err) {
    vscode.window.showErrorMessage(`iSDA: failed to create menu: ${err}`);
  }
}

/**
 * Minimal, loosely-typed access to the Code for i extension's API - deliberately not
 * importing @halcyontech/vscode-ibmi-types, since this integration must degrade
 * gracefully (no hard dependency) when Code for i isn't installed or isn't connected,
 * and the API surface is explicitly documented as subject to change between versions.
 * See https://codefori.github.io/docs/dev/api/ and .../dev/examples/.
 */
// Deliberately mirrors fetchReferencedFieldAttributes' own activation
// handling below - a soft/lazy-activated extension like Code for i may
// simply not have activated yet in this VS Code session (e.g. its own
// panel hasn't been opened), which is NOT the same as "not installed" or
// "not connected". Without the activate() attempt here, Create New Display
// File/Menu would silently never offer the "Connected IBM i system" option
// even when Code for i is installed and would connect fine once active -
// no error shown, just a missing choice, which is exactly what made this
// bug hard to notice.
async function getConnectedCodeForIBMi(): Promise<{ runCommand: (info: { command: string; environment: string }) => Promise<{ code: number; stdout: string; stderr: string }> } | undefined> {
  const ext = vscode.extensions.getExtension('halcyontechltd.code-for-ibmi');
  if (!ext) return undefined;
  if (!ext.isActive) {
    try {
      await ext.activate();
    } catch {
      // fall through - exports may still be usable, or the checks below will catch it
    }
  }
  if (!ext.exports) return undefined;
  const instance = ext.exports.instance;
  const connection = instance && typeof instance.getConnection === 'function' ? instance.getConnection() : undefined;
  if (!connection || typeof connection.runCommand !== 'function') return undefined;
  return connection;
}

// One resolver per connection: its cache and its library list belong to the system it was asked on. A new connection
// (or none) starts a fresh one; text that could not be read (not connected, a failed call) is never cached by it.
let messageResolver: ReturnType<typeof MessageFile.createResolver> | null = null;
let messageResolverConnection: any = null;

/**
 * E4c: the webview asks for the text of the messages its keywords name (ERRMSGID, SFLMSGID, MSGID) and gets one
 * 'messageTexts' answer back, an entry per key. Never throws; a failure is an entry with ok false and a code, which
 * the preview shows as "text unavailable (<reason>)".
 */
async function currentMessageResolver(): Promise<NonNullable<typeof messageResolver>> {
  const connection: any = await getConnectedCodeForIBMi();
  if (!messageResolver || connection !== messageResolverConnection) {
    messageResolverConnection = connection;
    messageResolver = MessageFile.createResolver(() => messageResolverConnection, { ensureLibrary: ensureIsdaTempLibrary });
  }
  return messageResolver;
}

async function handleRequestMessageTexts(webview: vscode.Webview, msg: any): Promise<void> {
  const refs: any[] = Array.isArray(msg && msg.refs) ? msg.refs.slice(0, 200) : [];
  if (refs.length === 0) return;
  const messageResolver = await currentMessageResolver();
  const entries: any[] = [];
  for (const ref of refs) {
    if (!ref || typeof ref.key !== 'string' || typeof ref.id !== 'string' || typeof ref.msgf !== 'string') continue;
    const r = await messageResolver.getText(ref.id, ref.msgf);
    entries.push(r.ok
      ? { key: ref.key, ok: true, text: r.text, secondLevel: r.secondLevel, severity: r.severity }
      : { key: ref.key, ok: false, code: r.code, error: r.error });
  }
  if (entries.length > 0) webview.postMessage({ type: 'messageTexts', entries });
}

/**
 * E4e: the menu designer asks for the messages Compile Menu writes for the menu's options (USRnnnn in the message file
 * named like the menu member, in the member's library). One 'menuMessages' answer: msgf is null when the document is not
 * an IBM i member (no message file to look at), otherwise one entry per ID. Never throws.
 */
async function handleRequestMenuMessages(webview: vscode.Webview, uri: vscode.Uri, msg: any): Promise<void> {
  const parsed = parseMemberUri(uri);
  if (!parsed) {
    webview.postMessage({ type: 'menuMessages', msgf: null, entries: [] });
    return;
  }
  const msgf = `${parsed.library}/${parsed.name}`;
  const ids: string[] = (Array.isArray(msg && msg.ids) ? msg.ids : []).filter((id: any) => typeof id === 'string' && /^USR\d{4}$/.test(id)).slice(0, 200);
  const resolver = await currentMessageResolver();
  const entries: any[] = [];
  for (const id of ids) {
    const r = await resolver.getText(id, msgf);
    entries.push(r.ok ? { id, ok: true, text: r.text } : { id, ok: false, code: r.code });
  }
  webview.postMessage({ type: 'menuMessages', msgf, entries });
}

/** The most messages one picker list carries; a message file can hold thousands and the list is a webview message. */
const MESSAGE_LIST_LIMIT = 3000;

/**
 * E4d: the message-ID picker asks for every message of a message file ('LIB/FILE' or 'FILE'). One 'messageFileList'
 * answer, carrying the requestId it was asked with. The list needs QSYS2.MESSAGE_FILE_DATA (IBM i 7.3 TR6 or later);
 * on an older release the answer is ok: false with code 'unsupported'. Never throws.
 */
async function handleListMessageFile(webview: vscode.Webview, msg: any): Promise<void> {
  const requestId = msg && msg.requestId;
  const msgf = msg && typeof msg.msgf === 'string' ? msg.msgf : '';
  const resolver = await currentMessageResolver();
  const r = await resolver.listMessages(msgf);
  if (!r.ok) {
    webview.postMessage({ type: 'messageFileList', requestId, msgf, ok: false, code: r.code, error: r.error });
    return;
  }
  const all = r.messages || [];
  webview.postMessage({
    type: 'messageFileList', requestId, msgf, ok: true, library: r.library,
    messages: all.slice(0, MESSAGE_LIST_LIMIT).map((m) => ({ id: m.id, text: m.text, severity: m.severity })),
    truncated: all.length > MESSAGE_LIST_LIMIT,
    total: all.length,
  });
}

/** Task L18 (docs/sda-reference/LIMITATIONS-PLAN.md): drives the "IBM i:
 *  Connected/Not connected/Not installed" badge in both designer panels.
 *  Deliberately a thin sibling of getConnectedCodeForIBMi() above rather
 *  than a rename of it - that function's callers all want "give me a
 *  usable connection or undefined" and don't care WHY it's missing, while
 *  the badge specifically needs to distinguish "extension not installed"
 *  from "installed but not connected" (different, actionable states for
 *  the person reading the badge - one says "install Code for i", the
 *  other says "connect to a system"). Cheap to call often: no round trip
 *  to the IBM i itself, just an extension-registry lookup and (if already
 *  active) a plain in-memory connection-object check - the one exception
 *  is the same lazy-activation nudge getConnectedCodeForIBMi() already
 *  documents above, which only ever runs once per extension host session
 *  (ext.isActive stays true after the first successful activate()).
 */
async function getCodeForIStatus(): Promise<{ installed: boolean; connected: boolean }> {
  const ext = vscode.extensions.getExtension('halcyontechltd.code-for-ibmi');
  if (!ext) return { installed: false, connected: false };
  if (!ext.isActive) {
    try {
      await ext.activate();
    } catch {
      // fall through - same reasoning as getConnectedCodeForIBMi(): exports
      // may still be usable, or the checks below correctly report "not connected"
    }
  }
  if (!ext.exports) return { installed: true, connected: false };
  const instance = ext.exports.instance;
  const connection = instance && typeof instance.getConnection === 'function' ? instance.getConnection() : undefined;
  const connected = !!(connection && typeof connection.runCommand === 'function');
  return { installed: true, connected };
}

/** Task L38 (docs/sda-reference/LIMITATIONS-PLAN.md): reads the two global
 *  modification-tracking settings - these are only ever the STARTING values
 *  a designer session's own Properties-panel checkbox/tag box initialize
 *  from (see commitSourceChange's own use of DspfWriter.applyModificationTracking
 *  in buildWebviewTemplate.js); toggling them in the panel is session-only
 *  and never writes back here, the same relationship Task L11's ruler
 *  toggle already has with nothing in settings at all. */
function getModTrackingConfig(): { enabled: boolean; tag: string; position: 'end' | 'sequence'; keepRemoved: boolean } {
  const config = vscode.workspace.getConfiguration('isda');
  return {
    enabled: !!config.get<boolean>('trackSourceModifications', false),
    tag: (config.get<string>('modificationTag', '') || '').slice(0, 10),
    position: config.get<string>('modificationTagPosition', 'end') === 'sequence' ? 'sequence' : 'end',
    keepRemoved: config.get<boolean>('keepRemovedLines', true) !== false,
  };
}

/** Task L4 (docs/sda-reference/LIMITATIONS-PLAN.md): ADDPFM (used below to
 *  add the new member) requires the source physical file to already exist -
 *  it doesn't create one. This checks first (CHKOBJ) and, if the file
 *  doesn't appear to exist, offers to create it (CRTSRCPF) before the
 *  caller proceeds to ADDPFM, rather than letting ADDPFM fail with a raw
 *  CPF error the person then has to go create the file to fix manually.
 *  Returns true if the caller should proceed (the file already existed, or
 *  was just created); false if the caller should stop - either the person
 *  declined, or CRTSRCPF itself failed (that failure is already surfaced to
 *  the person here, same pattern as every other command failure in this
 *  file). A CHKOBJ failure (non-zero code, or a thrown error) is treated
 *  the same as "doesn't exist" - it also covers cases like insufficient
 *  authority to even check, where offering to create it (and letting
 *  CRTSRCPF's own error, if any, speak for itself) is more useful than
 *  silently proceeding straight to ADDPFM and letting THAT fail instead
 *  with a less specific error. RCDLEN is left off CRTSRCPF deliberately -
 *  its own default (*SRC, 112) is exactly the standard DDS source PF record
 *  length. */
async function ensureSourcePhysicalFileExists(
  connection: { runCommand: (info: { command: string; environment: string }) => Promise<{ code: number; stdout: string; stderr: string }> },
  qualifiedFile: string
): Promise<boolean> {
  let checkResult: { code: number; stdout: string; stderr: string };
  try {
    checkResult = await connection.runCommand({ command: `CHKOBJ OBJ(${qualifiedFile}) OBJTYPE(*FILE)`, environment: 'ile' });
  } catch {
    checkResult = { code: 1, stdout: '', stderr: '' };
  }
  if (checkResult.code === 0) return true; // already exists - nothing to do

  const create = await vscode.window.showWarningMessage(
    `Source physical file ${qualifiedFile} was not found. Create it now (CRTSRCPF)?`,
    { modal: true },
    'Create it'
  );
  if (create !== 'Create it') return false;

  let createResult: { code: number; stdout: string; stderr: string };
  try {
    createResult = await connection.runCommand({
      command: `CRTSRCPF FILE(${qualifiedFile}) TEXT('Created by iSDA - Interactive Screen Design Aid')`,
      environment: 'ile',
    });
  } catch (err) {
    vscode.window.showErrorMessage(`iSDA: failed to run CRTSRCPF: ${err}`);
    return false;
  }
  if (createResult.code !== 0) {
    vscode.window.showErrorMessage(`iSDA: CRTSRCPF failed - ${(createResult.stderr || createResult.stdout || 'unknown error').trim()}`);
    return false;
  }
  return true;
}

async function createRemoteMember(connection: { runCommand: (info: { command: string; environment: string }) => Promise<{ code: number; stdout: string; stderr: string }> }, memberName: string, source: string): Promise<void> {
  const library = (await vscode.window.showInputBox({
    prompt: 'Library (blank uses the library list, *LIBL)',
    placeHolder: '*LIBL',
  })) ?? '';

  const sourceFile = await vscode.window.showInputBox({
    prompt: 'Source physical file (created automatically with CRTSRCPF if it doesn\'t already exist)',
    placeHolder: 'QDDSSRC',
    validateInput: validateDdsName,
  });
  if (!sourceFile) return;

  const qualifiedFile = library.trim() ? `${library.trim().toUpperCase()}/${sourceFile.trim().toUpperCase()}` : sourceFile.trim().toUpperCase();

  if (!(await ensureSourcePhysicalFileExists(connection, qualifiedFile))) return;

  const command = `ADDPFM FILE(${qualifiedFile}) MBR(${memberName}) SRCTYPE(DSPF) TEXT('Generated by iSDA')`;

  let result: { code: number; stdout: string; stderr: string };
  try {
    result = await connection.runCommand({ command, environment: 'ile' });
  } catch (err) {
    vscode.window.showErrorMessage(`iSDA: failed to run ADDPFM: ${err}`);
    return;
  }
  if (result.code !== 0) {
    vscode.window.showErrorMessage(`iSDA: ADDPFM failed - ${(result.stderr || result.stdout || 'unknown error').trim()}`);
    return;
  }

  const memberPath = library.trim()
    ? `/${library.trim().toUpperCase()}/${sourceFile.trim().toUpperCase()}/${memberName}.dspf`
    : `/${sourceFile.trim().toUpperCase()}/${memberName}.dspf`;
  const memberUri = vscode.Uri.from({ scheme: 'member', path: memberPath });

  try {
    await vscode.workspace.fs.writeFile(memberUri, Buffer.from(source, 'utf8'));
    const doc = await vscode.workspace.openTextDocument(memberUri);
    await vscode.window.showTextDocument(doc);
    openDesigner(doc.uri);
  } catch (err) {
    vscode.window.showErrorMessage(`iSDA: member ${memberName} was created via ADDPFM but writing its content failed: ${err}`);
  }
}

/** Same ADDPFM approach as createRemoteMember() above, but issues it twice -
 *  once per member - into the SAME source file/library, matching the real
 *  SDA convention the README documents (MNUDDS + companion "<menu>QQ" MNUCMD
 *  member, side by side). If the companion ADDPFM fails after the menu member
 *  already succeeded, this doesn't roll the first one back (ADDPFM isn't
 *  transactional either, and the menu member is still perfectly valid on its
 *  own) - it just warns and skips writing companion content, leaving the menu
 *  designer to pick the companion up automatically once it's created some
 *  other way (getMenuCommandMemberUri() treats a missing companion as "no
 *  mappings yet", not an error).
 *
 *  Task M2: ports createRemoteMember()'s own CRTSRCPF fallback (Task L4) here
 *  too - same ensureSourcePhysicalFileExists() call, same "created
 *  automatically" prompt wording, run once before EITHER ADDPFM (the menu
 *  member and its companion commands member share the same qualifiedFile, so
 *  one CHKOBJ/CRTSRCPF pass covers both - no need to repeat it per member). */
async function createRemoteMenuMembers(
  connection: { runCommand: (info: { command: string; environment: string }) => Promise<{ code: number; stdout: string; stderr: string }> },
  baseName: string,
  source: string,
  commandSource: string
): Promise<void> {
  const library = (await vscode.window.showInputBox({
    prompt: 'Library (blank uses the library list, *LIBL)',
    placeHolder: '*LIBL',
  })) ?? '';

  const sourceFile = await vscode.window.showInputBox({
    prompt: 'Source physical file (created automatically with CRTSRCPF if it doesn\'t already exist). Both the menu and its commands member go in this same file.',
    placeHolder: 'QDDSSRC',
    validateInput: validateDdsName,
  });
  if (!sourceFile) return;

  const qualifiedFile = library.trim() ? `${library.trim().toUpperCase()}/${sourceFile.trim().toUpperCase()}` : sourceFile.trim().toUpperCase();
  const commandMemberName = baseName + 'QQ';

  if (!(await ensureSourcePhysicalFileExists(connection, qualifiedFile))) return;

  async function addMember(memberName: string, srcType: string, text: string): Promise<{ code: number; stdout: string; stderr: string } | null> {
    const command = `ADDPFM FILE(${qualifiedFile}) MBR(${memberName}) SRCTYPE(${srcType}) TEXT('${text}')`;
    try {
      return await connection.runCommand({ command, environment: 'ile' });
    } catch (err) {
      vscode.window.showErrorMessage(`iSDA: failed to run ADDPFM for ${memberName}: ${err}`);
      return null;
    }
  }

  const menuResult = await addMember(baseName, 'MNUDDS', 'Generated by iSDA');
  if (!menuResult) return;
  if (menuResult.code !== 0) {
    vscode.window.showErrorMessage(`iSDA: ADDPFM failed - ${(menuResult.stderr || menuResult.stdout || 'unknown error').trim()}`);
    return;
  }

  const commandResult = await addMember(commandMemberName, 'MNUCMD', 'Generated by iSDA - menu commands');
  const commandMemberCreated = !!commandResult && commandResult.code === 0;
  if (!commandMemberCreated) {
    const detail = commandResult ? (commandResult.stderr || commandResult.stdout || 'unknown error').trim() : 'ADDPFM did not run';
    vscode.window.showWarningMessage(
      `iSDA: menu member ${baseName} was created, but the companion commands member ${commandMemberName} failed - ${detail}. Create it separately (SRCTYPE(MNUCMD)) and iSDA will pick it up automatically.`
    );
  }

  const memberPath = (name: string) =>
    library.trim()
      ? `/${library.trim().toUpperCase()}/${sourceFile.trim().toUpperCase()}/${name}`
      : `/${sourceFile.trim().toUpperCase()}/${name}`;
  const memberUri = vscode.Uri.from({ scheme: 'member', path: memberPath(`${baseName}.MNUDDS`) });

  try {
    await vscode.workspace.fs.writeFile(memberUri, Buffer.from(source, 'utf8'));
    if (commandMemberCreated) {
      const commandMemberUri = vscode.Uri.from({ scheme: 'member', path: memberPath(`${commandMemberName}.MNUCMD`) });
      await vscode.workspace.fs.writeFile(commandMemberUri, Buffer.from(commandSource, 'utf8'));
    }
    const doc = await vscode.workspace.openTextDocument(memberUri);
    await vscode.window.showTextDocument(doc);
    openMenuDesigner(doc.uri);
  } catch (err) {
    vscode.window.showErrorMessage(`iSDA: member ${baseName} was created via ADDPFM but writing its content failed: ${err}`);
  }
}

export function deactivate(): void {}
