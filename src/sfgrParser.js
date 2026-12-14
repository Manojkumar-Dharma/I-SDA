/**
 * sfgrParser.js (E11c)
 *
 * Reader for System/36 screen format generator ($SFGR) source: the text of a DSPF36 member or a .dspf36 file.
 * Pure module (no `vscode` import, no other module): source text in, formats out. The layout it follows is
 * docs/sda-reference/SFGR-SPEC.md (E11a); column numbers below are that file's, 1-based and inclusive.
 *
 *   parse(text) -> {
 *     bom, eol,           // a leading byte order mark; '\r\n' | '\n' | '\r' | 'mixed' | '' (no line end at all)
 *     lines,              // every physical line: { number (1-based), text (no line end), eol (as found) }
 *     entries,            // every line of the source exactly once, in order, grouped into entries (below)
 *     formats,            // the display formats, one per S specification
 *     problems            // what could not be read; the parser never throws
 *   }
 *
 * Entries. Every entry carries `kind`, `line` (first line number), `endLine`, `lines` (all its line numbers),
 * `raw` (the original text of each of those lines, so a writer can leave them alone), `specType` (column 6 as
 * found) and `format` (index into `formats`, -1 before the first S specification).
 *
 *   S          display control (the first entry of a format)      values, numbers, keyMask
 *   H          help area                                           values, upperLeft, lowerRight
 *   D          field or constant; `role` says which                values, numbers, constantText
 *   comment    '*' in column 7 of an S, H or D line                text (columns 8 - 80)
 *   dds        a run of *DDS lines (user DDS passed through)       ddsLines (as they appear in the generated DDS)
 *   blank      an empty line, or one holding only a sequence number
 *   unreadable a line that is none of the above                     (a problem says why)
 *
 * `values` holds the text of each named column range, trimmed; `numbers` the entries that are numbers (null when
 * blank or not readable). Nothing is range-checked here: a column value that is out of range is read as found and
 * left to the rule checks (E11j). Continuation: a D line with X in column 80 continues its constant on the next
 * line, a D line whose columns 7 - 79 are text; that line may carry X again. The joined lines are one D entry
 * (`lines` lists them all, `continuationLines` counts the extra ones) and `constantText` is the whole constant.
 *
 * Lines are read as they are: a short line (the sample is right-trimmed) has blank columns past its end, a
 * line longer than 80 characters keeps its tail in `raw` and is reported. Nothing is padded or rewritten, so
 * `toText(parse(text))` gives back the exact source, line ends included.
 *
 * Plain dependency-free JS (UMD), same style as sourceLineWidth.js.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SfgrParser = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var LINE_WIDTH = 80;
  var HAS_SURROGATE = /[\ud800-\udfff]/;

  // ---- column tables ------------------------------------------------------------------------------------------------
  // key, first and last column. `raw: true` keeps the text untrimmed (constant text: its blanks are data).

  function table(rows) {
    return Object.freeze(rows.map(function (r) {
      return Object.freeze({ key: r[0], from: r[1], to: r[2], raw: r[3] === true });
    }));
  }

  var S_COLUMNS = table([
    ['name', 7, 14], ['startLine', 17, 18], ['linesToClear', 19, 20], ['lowercase', 21, 21], ['returnInput', 22, 22],
    ['alarm', 25, 26], ['enableFunctionKeys', 27, 27], ['enableCommandKeys', 28, 28], ['blinkCursor', 29, 30],
    ['eraseInput', 31, 32], ['overrideFields', 33, 34], ['suppressInput', 35, 36], ['nullFill', 37, 38],
    ['columns132', 39, 39], ['rightToLeft', 40, 40], ['keyMask', 64, 79]
  ]);

  // E13c: the WSU S specification (SC21-7905-2 chapter 16). 31 - 36, 39 - 40, 45 and 60 - 63 are not used.
  var WSU_S_COLUMNS = table([
    ['name', 7, 14], ['formatId', 15, 16], ['startLine', 17, 18], ['linesToClear', 19, 20], ['lowercase', 21, 21],
    ['returnInput', 22, 22], ['resetKeyboard', 23, 24], ['alarm', 25, 26], ['enableFunctionKeys', 27, 27],
    ['enableCommandKeys', 28, 28], ['blinkCursor', 29, 30], ['nullFill', 37, 38], ['start', 41, 41], ['end', 42, 42],
    ['entryRequired', 43, 43], ['repeat', 44, 44], ['priority', 46, 46], ['preprocess', 47, 47],
    ['reviewIndicators', 48, 53], ['insertIndicators', 54, 59], ['keyMask', 64, 79]
  ]);

  var H_COLUMNS = table([
    ['name', 7, 14], ['helpFile', 16, 23], ['helpLibrary', 25, 32], ['upperLeft', 34, 37], ['lowerRight', 39, 42],
    ['suppressSelection', 44, 45], ['restoreFormat', 47, 48], ['boundary', 50, 51], ['onlineDocument', 53, 53]
  ]);

  var D_COLUMNS = table([
    ['name', 7, 14], ['length', 15, 18], ['line', 19, 20], ['column', 21, 22], ['output', 23, 24], ['editCode', 25, 25],
    ['inputAllowed', 26, 26], ['dataType', 27, 27], ['mandatoryFill', 28, 28], ['mandatoryEntry', 29, 29],
    ['selfCheck', 30, 30], ['adjustFill', 31, 31], ['positionCursor', 32, 33], ['dupKey', 34, 34],
    ['controlledExit', 35, 35], ['autoAdvance', 36, 36], ['protect', 37, 38], ['highIntensity', 39, 40],
    ['blink', 41, 42], ['nondisplay', 43, 44], ['reverseImage', 45, 46], ['underline', 47, 48],
    ['columnSeparators', 49, 49], ['lowercase', 51, 51], ['constantType', 56, 56], ['constantData', 57, 79, true],
    ['continuation', 80, 80]
  ]);

  // E13a: WSU (SC21-7905-2, chapters 14 and 16). The field name is columns 7 - 12; an array is described in columns
  // 13 - 18 of the D specification and has no length there, which comes from the E specification of the same name.
  var WSU_D_COLUMNS = D_COLUMNS.map(function (c) { return c.key === 'name' ? { key: 'name', from: 7, to: 12, raw: false } : c; });

  var WSU_ARRAY_D_COLUMNS = table([['name', 7, 12], ['elements', 13, 14], ['fill', 15, 15], ['skip', 16, 16], ['space', 17, 18]])
    .concat(D_COLUMNS.filter(function (c) { return c.key !== 'name' && c.key !== 'length'; }));

  var E_COLUMNS = table([['name', 27, 32], ['entries', 36, 39], ['length', 40, 42], ['decimals', 44, 44], ['sequence', 45, 45]]);

  // the WSU program specifications other than E, S, D: kept as found, not read (J, T, M, C)
  var WSU_PROGRAM_TYPES = { J: true, T: true, M: true, C: true };

  var SO = '\u000e';             // DBCS shift-out
  var SI = '\u000f';             // DBCS shift-in
  var CONSTANT_FIRST = 57;       // constant data on the line that starts the constant
  var CONSTANT_LAST = 79;
  var CONTINUATION_FIRST = 7;    // constant data on a continuation line
  var CONTINUATION_LAST = 79;
  var CONTINUATION_COLUMN = 80;

  // ---- small helpers ------------------------------------------------------------------------------------------------

  /** A reader for one line: `read(from, to)` is the text of columns from..to (1-based), padded with blanks to the
   *  full width; columns count characters, so a character outside the BMP is one column. */
  function readerOf(raw) {
    var chars = HAS_SURROGATE.test(raw) ? Array.from(raw) : null;
    return function (from, to) {
      var text = chars ? chars.slice(from - 1, to).join('') : raw.slice(from - 1, to);
      var width = to - from + 1;
      var have = chars ? Math.max(0, Math.min(chars.length, to) - (from - 1)) : text.length;
      return have >= width ? text : text + new Array(width - have + 1).join(' ');
    };
  }

  /** The text of columns from..to of `line`, padded with blanks (a short line has blank columns past its end). */
  function columnText(line, from, to) {
    return readerOf(String(line == null ? '' : line))(from, to);
  }

  function lengthOf(raw) {
    return HAS_SURROGATE.test(raw) ? Array.from(raw).length : raw.length;
  }

  /** A column entry of 1 - 132: a number up to 99, then A0 (100) .. D2 (132) as the forms write it. null when the
   *  text is not one. Range is not checked (D3 reads as 133). */
  function decodeColumn(text) {
    var t = String(text == null ? '' : text).trim();
    if (/^\d+$/.test(t)) return parseInt(t, 10);
    var m = /^([A-D])(\d)$/.exec(t);
    return m ? 100 + (m[1].charCodeAt(0) - 65) * 10 + parseInt(m[2], 10) : null;
  }

  function numberOf(text) {
    return /^\d+$/.test(text) ? parseInt(text, 10) : null;
  }

  var FUNCTION_KEYS = { '1': 'Print', '2': 'Page Down', '3': 'Page Up', '4': 'Clear', '5': 'Help', '6': 'Home' };
  var COMMAND_LETTERS = 'ABCDEFGHIJKLMNPQRSTUVWXY'; // A..L = 1..12, M, N = 13, 14, P..Y = 15..24; there is no O

  /** The key mask (S columns 64 - 79): the function key digits and command key letters in it, in the order written.
   *  The manual's key table is used (2 = Page Down, 3 = Page Up); see SFGR-SPEC.md section 2. Anything else,
   *  including a blank inside the mask, is in `invalid`. */
  function decodeKeyMask(text) {
    var t = String(text == null ? '' : text).trim();
    var out = { text: t, functionKeys: [], commandKeys: [], invalid: [] };
    Array.from(t).forEach(function (ch) {
      if (Object.prototype.hasOwnProperty.call(FUNCTION_KEYS, ch)) {
        out.functionKeys.push({ char: ch, name: FUNCTION_KEYS[ch] });
      } else if (COMMAND_LETTERS.indexOf(ch) >= 0 && ch.length === 1) {
        out.commandKeys.push({ char: ch, number: COMMAND_LETTERS.indexOf(ch) + 1 });
      } else {
        out.invalid.push(ch);
      }
    });
    return out;
  }

  // ---- splitting ----------------------------------------------------------------------------------------------------

  /** Physical lines as found: the text without its line end, and the line end ('\r\n', '\n', '\r' or '' for the
   *  last line of a source that does not end with one). A source that ends with a line end has no extra empty line. */
  function splitLines(text) {
    var lines = [];
    var re = /\r\n|\n|\r/g;
    var last = 0;
    var m;
    while ((m = re.exec(text)) !== null) {
      lines.push({ number: lines.length + 1, text: text.slice(last, m.index), eol: m[0] });
      last = m.index + m[0].length;
    }
    if (last < text.length) lines.push({ number: lines.length + 1, text: text.slice(last), eol: '' });
    return lines;
  }

  function dominantEol(lines) {
    var seen = {};
    var kinds = 0;
    lines.forEach(function (l) {
      if (l.eol && !seen[l.eol]) { seen[l.eol] = true; kinds++; }
    });
    if (kinds === 0) return '';
    if (kinds > 1) return 'mixed';
    return Object.keys(seen)[0];
  }

  // ---- reading one line ---------------------------------------------------------------------------------------------

  function valuesOf(read, columns) {
    var values = {};
    columns.forEach(function (c) {
      var text = read(c.from, c.to);
      values[c.key] = c.raw ? text : text.trim();
    });
    return values;
  }

  /** What a line is, judged by its own columns (continuation lines are decided by the caller before this):
   *  'blank' | 'dds' | 'comment' | 'S' | 'H' | 'D' | 'unknownType'. Columns 1 - 5 are the sequence number, so a
   *  line with nothing from column 6 on is blank whatever its length. */
  function classify(raw, read) {
    if (read(6, Math.max(LINE_WIDTH, lengthOf(raw))).trim() === '') return 'blank';
    if (read(1, 4) === '*DDS' && read(5, 5) === ' ' && read(7, 7) === '*') return 'dds';
    var type = read(6, 6);
    if (type === 'S' || type === 'H' || type === 'D') return read(7, 7) === '*' ? 'comment' : type;
    // E12e: a blank form type with an asterisk in column 7 is a comment the compiler passes over without a message
    // (the real DSPFALL printout; a blank form type with other text is SYX5086)
    if (type === ' ' && read(7, 7) === '*') return 'comment';
    return 'unknownType';
  }

  // SFGR: X in column 80. WSU (E13b): any character but a blank.
  function hasContinuation(read, wsu) {
    var c = read(CONTINUATION_COLUMN, CONTINUATION_COLUMN);
    return wsu ? c !== ' ' : c === 'X';
  }

  /** The text of a WSU prompt (constant type P): columns 57 on without the apostrophes, a doubled one as one. */
  function promptOf(constantText) {
    var t = String(constantText == null ? '' : constantText);
    if (t.length >= 2 && t.charAt(0) === "'" && t.charAt(t.length - 1) === "'") return t.slice(1, -1).replace(/''/g, "'");
    return t;
  }

  // E13b: a WSU constant type only WSU source has: a quoted prompt (P) or a field name as its own prompt (F)
  function isWsuConstantLine(read) {
    var type = read(56, 56);
    if (type === 'P') return read(57, 57) === "'";
    return type === 'F' && read(57, 80).trim() === '' && /^[A-Z&$#@]/.test(read(7, 12));
  }

  // ---- WSU ----------------------------------------------------------------------------------------------------------

  function isArrayLine(read) {
    return /^[A-Z&$#@]/.test(read(7, 12)) && /^\d\d[A-Z]\d\d\d$/.test(read(13, 18));
  }

  function isESpec(read) {
    return read(7, 26).trim() === '' && /^[A-Z$#@]/.test(read(27, 32)) && /^[ \d]{9}$/.test(read(36, 44).replace(/^(.{7}) /, '$10'));
  }

  // E13f: 'sfgr' or 'wsu' to read every DSPF36 source that way; anything else reads each by what it holds
  var forced = '';
  function setForcedDialect(value) { forced = value === 'sfgr' || value === 'wsu' ? value : ''; }

  /** 'wsu' when the source holds something only WSU source has: an array D specification, an E specification or a J
   *  specification, together with an S specification. Otherwise 'sfgr', which reads as it always has. */
  function detectDialect(lines) {
    if (forced) return forced; // E13f: the isda.sfgr.dialect setting
    var display = false;
    var wsu = false;
    var continued = false; // the line before is a D line whose constant runs on: this line is text, not columns
    for (var i = 0; i < lines.length; i++) {
      var read = readerOf(lines[i].text);
      var type = read(6, 6);
      var text = continued && type === 'D';
      continued = !text && type === 'D' && read(CONTINUATION_COLUMN, CONTINUATION_COLUMN) !== ' ';
      if (text || read(7, 7) === '*') continue;
      if (type === 'S') { display = true; if (isWsuSLine(read)) wsu = true; }
      else if (type === 'D' && (isArrayLine(read) || isWsuConstantLine(read))) wsu = true;
      else if (type === 'E' && isESpec(read)) wsu = true;
      else if (type === 'J' && /^[A-Z$#@]/.test(read(7, 14))) wsu = true;
    }
    return display && wsu ? 'wsu' : 'sfgr';
  }


  // E13c: entries only a WSU S specification has: reset keyboard (23 - 24) or the enter mode sequence (41 - 44)
  function isWsuSLine(read) {
    var sequence = read(41, 44);
    return /^[YN] $/.test(read(23, 24)) || (/^[YN ]{4}$/.test(sequence) && sequence.trim() !== '');
  }

  /** The columns of an S specification entry, by the dialect that read it. */
  function sColumnsOf(entry) {
    return entry && entry.dialect === 'wsu' ? WSU_S_COLUMNS : S_COLUMNS;
  }

  /** The columns of a D specification entry, by the dialect that read it. */
  function dColumnsOf(entry) {
    if (!entry || entry.dialect !== 'wsu') return D_COLUMNS;
    return entry.array ? WSU_ARRAY_D_COLUMNS : WSU_D_COLUMNS;
  }

  /** The columns an edit at column 25 gives a numeric WSU array element on the screen (J, Y, Z). */
  function editedWidth(length, decimals, code) {
    if (code === 'J') {
      var whole = length - decimals;
      return length + (decimals > 0 ? 1 : 0) + (whole > 3 ? Math.floor((whole - 1) / 3) : 0) + 1;
    }
    if (code === 'Y') return length + Math.floor((length - 1) / 2);
    return length;
  }

  /**
   * Where the elements of a WSU array D specification go. `format` is the parsed format the entry belongs to (may be
   * null). Lines are relative to the format's start line, as the D specification's own line is.
   * Returns { known, length, numeric, decimals, total, width, elements: [{ index, line, column }] }. `known` is false
   * when the size or the fill cannot be read; then `elements` holds only the starting position, length 1.
   */
  function arrayLayout(parsed, entry, format) {
    var a = entry.array;
    var n = entry.numbers;
    var spec = parsed.arrays[a.name] || null;
    var start = { index: 1, line: n.line, column: n.column };
    var unknown = { known: false, length: 1, numeric: false, decimals: 0, total: 1, width: 1, elements: [start] };
    if (!spec || !(a.perLine > 0) || (a.fill !== 'R' && a.fill !== 'C')) return unknown;
    var numeric = spec.decimals !== null;
    var length = spec.length || (numeric ? 15 : 5);
    var total = spec.entries || 5;
    var values = entry.values;
    var editOnly = numeric && values.inputAllowed !== 'Y';
    var width = editOnly ? editedWidth(length, spec.decimals, values.editCode) : length;
    // at least one position between elements, for the attribute byte
    var pitch = width + Math.max(a.space, 1);
    var s = format && format.s;
    var wide = !!(s && s.values.columns132 === 'Y');
    var maxColumn = wide ? 132 : 80;
    var maxLine = (wide ? 27 : 24) - ((s && s.numbers.startLine) || 1) + 1;
    var elements = [];
    for (var i = 0; i < total && n.line !== null && n.column !== null; i++) {
      var major = Math.floor(i / a.perLine);
      var minor = i % a.perLine;
      var row = a.fill === 'R' ? major : minor;
      var col = a.fill === 'R' ? minor : major;
      var line = n.line + row * (a.skip + 1);
      var column = n.column + col * pitch;
      if (line <= maxLine && column <= maxColumn) elements.push({ index: i + 1, line: line, column: column });
    }
    if (elements.length === 0) elements.push(start);
    return { known: true, length: length, numeric: numeric, decimals: numeric ? spec.decimals : 0, total: total, width: width, elements: elements };
  }

  // ---- the parse ----------------------------------------------------------------------------------------------------

  /**
   * Reads SFGR source. Never throws: text that is not a string reads as empty, and a line that cannot be read is
   * an 'unreadable' entry with a problem, not an error.
   */
  // E13e: the sizes of WSU fields that a D specification does not give. A result field of a C specification (name
  // 43 - 48, length 49 - 51, decimals 52) or a field of an I specification of the program's file definition (from
  // 44 - 47, to 48 - 51, decimals 52, name 53 - 58). `numeric` when the decimal positions are given.
  var RESERVED_SIZES = { UDATE: 6, UYEAR: 2, UDAY: 2, UMONTH: 2 };

  function fieldSizes(texts) {
    var calc = {};
    var input = {};
    var digits = /^ *\d+$/;
    texts.forEach(function (text) {
      splitLines(String(text == null ? '' : text)).forEach(function (line) {
        var read = readerOf(line.text);
        if (read(7, 7) === '*') return;
        var type = read(6, 6);
        var name, decimals;
        if (type === 'C') {
          name = read(43, 48).trim();
          decimals = read(52, 52).trim();
          if (name && !calc[name] && digits.test(read(49, 51)) && /^\d?$/.test(decimals)) {
            calc[name] = { length: Number(read(49, 51)), decimals: decimals === '' ? null : Number(decimals), from: 'C' };
          }
        } else if (type === 'I') {
          name = read(53, 58).trim();
          decimals = read(52, 52).trim();
          if (!name || input[name] || read(7, 42).trim() !== '' || !digits.test(read(44, 47)) || !digits.test(read(48, 51)) || !/^\d?$/.test(decimals)) return;
          var bytes = Number(read(48, 51)) - Number(read(44, 47)) + 1;
          var format = read(43, 43);
          if (bytes < 1) return;
          input[name] = { length: format === 'P' ? bytes * 2 - 1 : format === 'B' ? (bytes === 2 ? 4 : 9) : bytes,
            decimals: decimals === '' ? null : Number(decimals), from: 'I' };
        }
      });
    });
    var out = {};
    Object.keys(RESERVED_SIZES).forEach(function (k) { out[k] = { length: RESERVED_SIZES[k], decimals: 0, from: 'reserved' }; });
    Object.keys(input).forEach(function (k) { out[k] = input[k]; });
    Object.keys(calc).forEach(function (k) { out[k] = calc[k]; }); // a C specification may redefine a packed field's length
    return out;
  }

  /** The source members the T and M specifications name for the file definitions (columns 23 - 30), as written. */
  function definitionMembers(lines) {
    var out = [];
    lines.forEach(function (line) {
      var read = readerOf(line.text);
      if ((read(6, 6) !== 'T' && read(6, 6) !== 'M') || read(7, 7) === '*') return;
      var member = read(23, 30).trim();
      if (/^[A-Z$#@][A-Z0-9$#@_]*$/.test(member) && out.indexOf(member) < 0) out.push(member);
    });
    return out;
  }

  function parse(text, options) {
    var source = typeof text === 'string' ? text : (text == null ? '' : String(text));
    var bom = source.charCodeAt(0) === 0xFEFF;
    if (bom) source = source.slice(1);

    var lines = splitLines(source);
    var entries = [];
    var formats = [];
    var problems = [];
    var current = -1;
    var dialect = detectDialect(lines);
    var wsu = dialect === 'wsu';
    var arrays = {};
    var firstDisplayLine = 0;

    function problem(line, column, code, severity, message) {
      problems.push({ line: line, column: column, code: code, severity: severity, message: message });
    }

    function newEntry(kind, first, last, extra) {
      var numbers = [];
      var raw = [];
      for (var n = first; n <= last; n++) { numbers.push(n); raw.push(lines[n - 1].text); }
      var entry = { kind: kind, line: first, endLine: last, lines: numbers, raw: raw,
        specType: columnText(lines[first - 1].text, 6, 6), format: current };
      Object.keys(extra || {}).forEach(function (k) { entry[k] = extra[k]; });
      entries.push(entry);
      return entry;
    }

    function checkLine(number, raw) {
      var size = lengthOf(raw);
      if (size > LINE_WIDTH && readerOf(raw)(LINE_WIDTH + 1, size).trim() !== '') {
        problem(number, LINE_WIDTH + 1, 'lineTooLong', 'warning',
          'Only the first 80 characters of a line are used; the text after column 80 is kept as found.');
      }
      if (raw.indexOf('\t') >= 0) {
        problem(number, raw.indexOf('\t') + 1, 'tab', 'warning',
          'A tab character: columns are counted in characters, so the entries after it are not where they look.');
      }
    }

    function numberProblem(number, label, from, text) {
      problem(number, from, 'notNumeric', 'warning', label + ' (columns ' + from + ' and on) is "' + text + '", not a number.');
    }

    // numbers of an S specification
    function readS(number, read, values) {
      var numbers = { startLine: null, linesToClear: null };
      var variable = values.startLine === 'V';
      if (values.startLine !== '' && !variable) {
        numbers.startLine = numberOf(values.startLine);
        if (numbers.startLine === null) numberProblem(number, 'The start line', 17, values.startLine);
      }
      if (values.linesToClear !== '') {
        numbers.linesToClear = numberOf(values.linesToClear);
        if (numbers.linesToClear === null) numberProblem(number, 'The lines to clear', 19, values.linesToClear);
      }
      return { values: values, numbers: numbers, startLineVariable: variable, keyMask: decodeKeyMask(values.keyMask) };
    }

    // a corner of an H specification: rrcc, row in two columns, column in two (A0 - D2 above 99)
    function corner(number, label, from, text) {
      if (text.trim() === '') return null;
      var row = numberOf(text.slice(0, 2).trim());
      var column = decodeColumn(text.slice(2));
      if (row === null || column === null) {
        numberProblem(number, 'The ' + label + ' corner', from, text.trim());
        return { row: row, column: column };
      }
      return { row: row, column: column };
    }

    function readH(number, read, values) {
      return {
        values: values,
        upperLeft: corner(number, 'upper left', 34, read(34, 37)),
        lowerRight: corner(number, 'lower right', 39, read(39, 42))
      };
    }

    // Constant pieces joined by the DBCS rule (manual sc414730, p. B-26): shift-in (SI) in column 78 or 79 followed by
    // shift-out (SO) in column 7 of the next D line are deleted as a pair (with SI in 78, whatever is in 79 goes too);
    // SO in 78 with SI in 79 are deleted as a pair whatever column 7 holds. Other shift characters stay as data.
    // `joins` counts the pairs deleted. Each piece but the last is full width (the reader pads).
    function joinConstant(pieces) {
      var out = pieces[0];
      var joins = 0;
      for (var k = 1; k < pieces.length; k++) {
        var prev = pieces[k - 1];
        var next = pieces[k];
        var c78 = prev.charAt(prev.length - 2);
        var c79 = prev.charAt(prev.length - 1);
        if (c78 === SO && c79 === SI) {
          out = out.slice(0, -2);
          joins++;
        } else if (next.charAt(0) === SO && c78 === SI) {
          out = out.slice(0, -2);
          next = next.slice(1);
          joins++;
        } else if (next.charAt(0) === SO && c79 === SI) {
          out = out.slice(0, -1);
          next = next.slice(1);
          joins++;
        }
        out += next;
      }
      return { text: out, joins: joins };
    }

    // a D specification and the lines that continue its constant
    function readD(first, read, values) {
      var last = first;
      var pieces = [read(CONSTANT_FIRST, CONSTANT_LAST)];
      var more = hasContinuation(read, wsu);
      var widths = [CONSTANT_LAST - CONSTANT_FIRST + 1];
      while (more) {
        var next = lines[last]; // the line after `last` (lines are 0-based)
        if (!next || columnText(next.text, 6, 6) !== 'D' || (wsu && columnText(next.text, 7, 7) === '*')) {
          problem(last, CONTINUATION_COLUMN, 'unmatchedContinuation', 'error',
            (wsu ? 'The character' : 'X') + ' in column 80 says the constant continues on the next line, but ' +
            (next ? 'that line is not a D line.' : 'the source ends here.'));
          break;
        }
        last++;
        checkLine(last, next.text);
        var nextRead = readerOf(next.text);
        pieces.push(nextRead(CONTINUATION_FIRST, CONTINUATION_LAST));
        widths.push(CONTINUATION_LAST - CONTINUATION_FIRST + 1);
        more = hasContinuation(nextRead, wsu);
        if (more && wsu) {
          problem(last, CONTINUATION_COLUMN, 'wsuContinuation', 'error', 'WSU allows one continuation line for a constant; column 80 of the continuation line is blank.');
          more = false;
        }
      }
      // a piece that is followed by another keeps its full width (the file trims trailing blanks, the constant
      // does not); the end of the constant is trimmed
      var joined = joinConstant(pieces);
      var constantText = joined.text.replace(/\s+$/, '');

      var numbers = { length: null, line: null, column: null };
      if (values.length !== '') {
        numbers.length = numberOf(values.length);
        if (numbers.length === null) numberProblem(first, 'The field length', 15, values.length);
      }
      if (values.line !== '') {
        numbers.line = numberOf(values.line);
        if (numbers.line === null) numberProblem(first, 'The line', 19, values.line);
      }
      if (values.column !== '') {
        numbers.column = decodeColumn(values.column);
        if (numbers.column === null) numberProblem(first, 'The column', 21, values.column);
      }
      var type = values.constantType;
      var detail = {
        role: type === 'C' || type === 'M' ? 'constant' : 'field',
        values: values,
        numbers: numbers,
        constantText: constantText,
        continuationLines: last - first,
        shiftJoins: joined.joins
      };
      if (wsu) {
        // E13b: C is the field's initial value; P, F and D put a prompt in front of the field (P alone is a constant)
        var named = values.name !== '';
        if (type === 'F' || type === 'D' || (type === 'P' && named)) detail.role = 'field';
        else if (type === 'P') detail.role = 'constant';
        checkWsuConstant(first, values, constantText);
      }
      if (type === 'M') {
        detail.message = { id: read(57, 60).trim(), member: read(61, 62).trim() };
      }
      return { last: last, detail: detail };
    }

    // E13b: what each WSU constant type needs (SC21-7905-2 chapter 16)
    function checkWsuConstant(number, values, constantText) {
      var type = values.constantType;
      var input = values.inputAllowed === 'Y';
      function say(column, message, severity) { problem(number, column, 'wsuConstant', severity || 'error', message); }
      if ((type === '' || type === 'F') && constantText !== '') say(57, 'With constant type ' + (type || 'blank') + ', columns 57 - 79 are blank.');
      if ((type === 'C' || type === 'D' || type === 'F') && values.name === '') say(7, 'Constant type ' + type + ' needs a field name in columns 7 - 12.');
      else if ((type === 'C' || type === 'D') && !input) say(26, 'Constant type ' + type + ' is the initial value of an input field: Input Allowed (column 26) is Y.');
      if (type === 'P' && !/^'.*'$/.test(constantText)) say(57, 'A WSU prompt (constant type P) is enclosed in apostrophes.', 'warning');
    }

    // a WSU program specification ends the run of comment and blank lines that travel with the format above it
    function closeFormat(number) {
      if (current >= 0 && !formats[current].closedAt) formats[current].closedAt = number;
    }

    function readE(number, read) {
      var values = valuesOf(read, E_COLUMNS);
      closeFormat(number);
      newEntry('E', number, number, { values: values, format: -1 });
      [[7, 26], [33, 35], [43, 43]].forEach(function (range) {
        if (read(range[0], range[1]).trim() !== '') {
          problem(number, range[0], 'wsuArrayColumns', 'error', 'WSU does not use columns 7 - 26, 33 - 35 or 43 of an E specification.');
        }
      });
      if (firstDisplayLine) {
        problem(number, 6, 'wsuOrder', 'warning', 'E specifications come before the S and D specifications in WSU source.');
      }
      function count(key, from, label) {
        if (values[key] === '') return null;
        var v = numberOf(values[key]);
        if (v === null) numberProblem(number, label, from, values[key]);
        return v;
      }
      if (values.name === '') return;
      arrays[values.name] = { line: number, entries: count('entries', 36, 'The number of entries'),
        length: count('length', 40, 'The length of an entry'), decimals: count('decimals', 44, 'The decimal positions') };
    }

    var i = 1;
    while (i <= lines.length) {
      var number = i;
      var raw = lines[i - 1].text;
      try {
        checkLine(number, raw);
        var read = readerOf(raw);
        var kind = classify(raw, read);
        if (wsu && kind === 'unknownType') {
          var type6 = read(6, 6);
          if (type6 === 'E' || WSU_PROGRAM_TYPES[type6]) kind = read(7, 7) === '*' ? 'comment' : type6 === 'E' ? 'E' : 'wsu';
        }

        if (kind === 'blank') {
          newEntry('blank', number, number, {});
          i++;
        } else if (kind === 'dds') {
          var end = number;
          while (end < lines.length) {
            var nr = readerOf(lines[end].text);
            if (classify(lines[end].text, nr) !== 'dds') break;
            end++;
            checkLine(end, lines[end - 1].text);
          }
          var ddsLines = [];
          for (var d = number; d <= end; d++) {
            var r = readerOf(lines[d - 1].text);
            // the line as the generator writes it: column 6 becomes A, the asterisk in column 7 a blank
            ddsLines.push(r(1, 5) + 'A' + ' ' + r(8, LINE_WIDTH).replace(/\s+$/, ''));
          }
          newEntry('dds', number, end, { ddsLines: ddsLines });
          i = end + 1;
        } else if (kind === 'comment') {
          newEntry('comment', number, number, { text: read(8, LINE_WIDTH).replace(/\s+$/, '') });
          i++;
        } else if (kind === 'E') {
          readE(number, read);
          i++;
        } else if (kind === 'wsu') {
          closeFormat(number);
          newEntry('wsu', number, number, { format: -1 });
          i++;
        } else if (kind === 'S') {
          if (!firstDisplayLine) firstDisplayLine = number;
          var sValues = valuesOf(read, wsu ? WSU_S_COLUMNS : S_COLUMNS);
          current = formats.length;
          var sEntry = newEntry('S', number, number, readS(number, read, sValues));
          if (wsu) {
            sEntry.dialect = 'wsu';
            if (read(31, 36).trim() !== '') problem(number, 31, 'wsuSpec', 'warning', 'WSU does not use columns 31 - 36 and reads them as blank.');
          }
          formats.push({ index: current, name: sValues.name, startLine: number, endLine: number,
            s: sEntry, help: [], fields: [], entries: [] });
          i++;
        } else if (kind === 'H') {
          var hEntry = newEntry('H', number, number, readH(number, read, valuesOf(read, H_COLUMNS)));
          if (current < 0) problem(number, 6, 'orphanSpec', 'error', 'An H specification before the first S specification.');
          else formats[current].help.push(hEntry);
          i++;
        } else if (kind === 'D') {
          var columns = !wsu ? D_COLUMNS : isArrayLine(read) ? WSU_ARRAY_D_COLUMNS : WSU_D_COLUMNS;
          var dValues = valuesOf(read, columns);
          if (columns === WSU_ARRAY_D_COLUMNS) dValues.length = '';
          var done = readD(number, read, dValues);
          if (wsu) done.detail.dialect = 'wsu';
          if (columns === WSU_ARRAY_D_COLUMNS) {
            done.detail.array = { name: dValues.name, perLine: parseInt(dValues.elements, 10), fill: dValues.fill,
              skip: parseInt(dValues.skip, 10), space: parseInt(dValues.space, 10) };
          }
          var dEntry = newEntry('D', number, done.last, done.detail);
          if (current < 0) problem(number, 6, 'orphanSpec', 'error', 'A D specification before the first S specification.');
          else formats[current].fields.push(dEntry);
          i = done.last + 1;
        } else {
          newEntry('unreadable', number, number, {});
          problem(number, 6, 'unknownType', 'error',
            'Column 6 is "' + read(6, 6) + '", not S, H or D (is this DDS source?).');
          i++;
        }
      } catch (e) {
        // a line that defeats the reader is reported and left alone
        if (!entries.length || entries[entries.length - 1].endLine < number) newEntry('unreadable', number, number, {});
        problem(number, 1, 'unreadable', 'error', 'The line could not be read: ' + (e && e.message ? e.message : e));
        i = Math.max(i, entries[entries.length - 1].endLine) + 1;
      }
    }

    // the entries after an S specification belong to its format, up to the next S specification
    entries.forEach(function (entry) {
      var closedAt = entry.format >= 0 ? formats[entry.format].closedAt : 0;
      if (closedAt && entry.line > closedAt && entry.kind !== 'D' && entry.kind !== 'H') entry.format = -1;
      if (entry.format >= 0) {
        var f = formats[entry.format];
        if (entry.kind !== 'S') f.entries.push(entry);
        f.endLine = entry.endLine;
      }
    });

    var result = { bom: bom, eol: dominantEol(lines), lines: lines, entries: entries, formats: formats, problems: problems,
      dialect: dialect, arrays: arrays };
    if (wsu) {
      checkArrays(result); checkDisplays(result); checkFields(result);
      result.definitionMembers = definitionMembers(lines);
      var sizes = fieldSizes([text].concat((options && options.definitions) || []));
      formats.forEach(function (format) {
        format.fields.forEach(function (entry) {
          var name = entry.values.name;
          if (!entry.array && name && entry.values.length === '' && Object.prototype.hasOwnProperty.call(sizes, name)) entry.size = sizes[name];
        });
      });
    }
    return result;
  }

  // E13c: the rules of the WSU S specification (SC21-7905-2 chapter 16)
  function checkDisplays(parsed) {
    var ids = {};
    var levels = {};
    var indicators = /^(\d\d| {2}){3}$/;
    parsed.formats.forEach(function (format) {
      var s = format.s;
      var v = s.values;
      function columnsOf(key) { return WSU_S_COLUMNS.filter(function (x) { return x.key === key; })[0]; }
      function say(key, severity, message) {
        parsed.problems.push({ line: s.line, column: columnsOf(key).from, code: 'wsuSpec', severity: severity, message: message });
      }
      // WSU reads an entry it does not know as blank or N, with no terminal error: a warning
      function only(key, label, pattern, use) {
        if (v[key] !== '' && !pattern.test(v[key])) say(key, 'warning', label + ' is "' + v[key] + '"; use ' + use + '.');
      }
      only('lowercase', 'Lowercase (column 21)', /^[YN]$/, 'Y or N');
      only('returnInput', 'Return input (column 22)', /^[YN]$/, 'Y or N');
      only('resetKeyboard', 'Reset keyboard (columns 23 - 24)', /^[YN]$/, 'Y or N');
      only('alarm', 'Sound alarm (columns 25 - 26)', /^(Y|N|0[1-9]|[1-8]\d)$/, 'Y, N or an indicator 01 - 89');
      only('enableFunctionKeys', 'Enable function keys (column 27)', /^[YNR]$/, 'Y, N, R or blank');
      only('enableCommandKeys', 'Enable command keys (column 28)', /^[YNR]$/, 'Y, N, R or blank');
      only('blinkCursor', 'Blink cursor (columns 29 - 30)', /^(Y|N|0[1-9]|[1-8]\d)$/, 'Y, N or an indicator 01 - 89');
      only('nullFill', 'Null fill (columns 37 - 38)', /^(Y|N|0[1-9]|[1-8]\d)$/, 'Y, N or an indicator 01 - 89');
      only('start', 'Start (column 41)', /^[YN]$/, 'Y or N');
      only('end', 'End (column 42)', /^[YN]$/, 'Y or N');
      only('entryRequired', 'Entry required (column 43)', /^[YN]$/, 'Y or N');
      only('repeat', 'Repeat (column 44)', /^[YN]$/, 'Y or N');
      only('priority', 'Priority (column 46)', /^[0-3]$/, '0 - 3');
      only('preprocess', 'Preprocess (column 47)', /^[YN]$/, 'Y or N');

      var id = v.formatId;
      var level = /^(IJ|IW|EW|EJ)$/.test(id);
      if (id !== '') {
        if (id === 'ES') say('formatId', 'error', 'ES cannot be a format ID (columns 15 - 16).');
        else if (!/^[A-Z0-9$#@]{2}$/.test(id)) say('formatId', 'error', 'A format ID (columns 15 - 16) is two letters or digits.');
        else if (level) {
          if (levels[id]) say('formatId', 'error', 'Only one display of a program can have the format ID ' + id + '.');
          levels[id] = true;
        } else {
          if (ids[id]) say('formatId', 'error', 'Two displays have the format ID ' + id + '.');
          ids[id] = true;
        }
      }
      var filled = function (keys) { return keys.filter(function (k) { return v[k] !== ''; }); };
      if (level) {
        filled(['start', 'end', 'repeat', 'priority', 'reviewIndicators', 'insertIndicators']).forEach(function (k) {
          say(k, 'error', 'With format ID ' + id + ', start, end, repeat, priority and the review and insert indicators (columns 41 - 59) are blank.');
        });
      }
      if (v.resetKeyboard === 'N') {
        filled(['formatId', 'lowercase', 'returnInput', 'start', 'end', 'entryRequired', 'repeat', 'priority', 'preprocess', 'reviewIndicators', 'insertIndicators']).forEach(function (k) {
          say(k, 'error', 'With reset keyboard N (columns 23 - 24), columns 15 - 16, 21 - 22 and 41 - 59 are blank.');
        });
      }
      var review = {};
      ['reviewIndicators', 'insertIndicators'].forEach(function (key) {
        if (v[key] === '') return;
        var c = columnsOf(key);
        var text = columnText(parsed.lines[s.line - 1].text, c.from, c.to);
        if (!indicators.test(text) || /00|9\d/.test(text.replace(/(..)/g, '$1 '))) {
          say(key, 'error', 'Record identifying indicators (columns ' + c.from + ' - ' + c.to + ') are up to three indicators 01 - 89, two columns each.');
          return;
        }
        text.match(/../g).forEach(function (n) {
          if (n === '  ') return;
          if (key === 'reviewIndicators') review[n] = true;
          else if (!review[n]) say(key, 'error', 'Insert mode indicator ' + n + ' must also be a review mode indicator (columns 48 - 53) of this display.');
        });
      });
      var odd = (s.keyMask ? s.keyMask.functionKeys : []).filter(function (k) { return k.char !== '2' && k.char !== '3'; });
      if (odd.length) say('keyMask', 'warning', 'The only function keys of a WSU key mask are 2 (Roll Up) and 3 (Roll Down), not ' + odd.map(function (k) { return k.char; }).join(', ') + '.');
    });
  }

  // E13d: the rules of the WSU D specification (SC21-7905-2 chapter 16)
  var WSU_D_RULES = (function () {
    var yn = { pattern: /^[YN]$/, use: 'Y or N' };
    var ynInd = { pattern: /^(Y|N|0[1-9]|[1-8]\d)$/, use: 'Y, N or an indicator 01 - 89' };
    return [
      ['output', 'Output data', ynInd], ['editCode', 'Edit code', { pattern: /^[JYZ]$/, use: 'J, Y, Z or blank' }],
      ['inputAllowed', 'Input allowed', yn], ['dataType', 'Data type', { pattern: /^[ABDEFKNOSX]$/, use: 'A, B, D, E, F, K, N, O, S, X or blank' }],
      ['mandatoryFill', 'Mandatory fill', yn], ['mandatoryEntry', 'Mandatory entry', yn],
      ['selfCheck', 'Self-check', { pattern: /^[TE]$/, use: 'T, E or blank' }], ['adjustFill', 'Adjust / fill', { pattern: /^[ZB]$/, use: 'Z, B or blank' }],
      ['positionCursor', 'Position cursor', ynInd], ['controlledExit', 'Controlled field exit', yn], ['autoAdvance', 'Automatic record advance', yn],
      ['protect', 'Protect', ynInd], ['highIntensity', 'High intensity', ynInd], ['blink', 'Blink', ynInd], ['nondisplay', 'Nondisplay', ynInd],
      ['reverseImage', 'Reverse image', ynInd], ['underline', 'Underline', ynInd], ['columnSeparators', 'Column separators', yn],
      ['lowercase', 'Lowercase', yn], ['constantType', 'Constant type', { pattern: /^[CDPFM]$/, use: 'C, D, P, F, M or blank' }]
    ];
  })();
  // columns 27 - 38: entries that only an input field has
  var WSU_INPUT_ONLY = ['dataType', 'mandatoryFill', 'mandatoryEntry', 'selfCheck', 'adjustFill', 'positionCursor', 'controlledExit', 'autoAdvance'];

  function checkFields(parsed) {
    parsed.formats.forEach(function (format) {
      format.fields.forEach(function (entry) {
        var v = entry.values;
        function say(key, severity, message) {
          var column = D_COLUMNS.filter(function (c) { return c.key === key; })[0].from;
          parsed.problems.push({ line: entry.line, column: column, code: 'wsuField', severity: severity, message: message });
        }
        WSU_D_RULES.forEach(function (rule) {
          var value = v[rule[0]];
          if (value !== '' && value !== undefined && !rule[2].pattern.test(value)) say(rule[0], 'warning', rule[1] + ' is "' + value + '"; use ' + rule[2].use + '.');
        });
        if (v.dupKey !== '') say('dupKey', 'warning', 'Column 34 is not used by WSU and is read as blank.');
        if (v.editCode !== '') {
          if (v.name === '') say('editCode', 'error', 'An edit code (column 25) needs a field name in columns 7 - 12.');
          else if (v.inputAllowed === 'Y') say('editCode', 'error', 'An edited field cannot be an input field: edit codes (column 25) are for numeric output fields.');
        }
        if (v.inputAllowed !== 'Y') {
          var set = WSU_INPUT_ONLY.filter(function (k) { return v[k] !== '' && v[k] !== 'N'; });
          if (set.length) say(set[0], 'warning', 'Columns 27 - 38 are for input fields: blank them, or set Input Allowed (column 26) to Y.');
        }
        var on = function (k) { return v[k] !== '' && v[k] !== 'N'; };
        if (v.mandatoryFill === 'Y' && on('adjustFill')) say('adjustFill', 'warning', 'Mandatory fill and adjust/fill: only mandatory fill is used.');
        if (v.mandatoryEntry === 'Y' && v.protect === 'Y') say('protect', 'warning', 'Mandatory entry and protect: the field is only protected.');
        if (v.nondisplay === 'Y' && ['highIntensity', 'blink', 'reverseImage', 'underline'].some(on)) {
          say('nondisplay', 'warning', 'Nondisplay with high intensity, blink, reverse image or underline: the field is only not displayed.');
        } else if (v.reverseImage === 'Y' && v.underline === 'Y' && v.highIntensity === 'Y') {
          say('reverseImage', 'error', 'Reverse image, underline and high intensity together are a terminal error.');
        }
        if (entry.numbers.line === 1 && entry.numbers.column === 1) say('column', 'error', 'Position 1 of line 1 cannot be used.');
      });
    });
  }

  // one message per array D specification that cannot be drawn in full
  function checkArrays(parsed) {
    parsed.entries.forEach(function (entry) {
      if (entry.kind !== 'D' || !entry.array) return;
      var a = entry.array;
      function say(column, code, severity, message) {
        parsed.problems.push({ line: entry.line, column: column, code: code, severity: severity, message: message });
      }
      if (a.fill !== 'R' && a.fill !== 'C') say(15, 'wsuFill', 'error', 'The fill direction of an array (column 15) is R or C.');
      if (!(a.perLine > 0)) say(13, 'wsuElements', 'error', 'The elements per line or column of an array (columns 13 - 14) is 01 - 99.');
      if (!parsed.arrays[a.name]) {
        say(7, 'wsuNoArray', 'warning', 'Array ' + a.name + ' has no E specification in this source, so its length is not known; it is drawn as one position.');
        return;
      }
      var layout = arrayLayout(parsed, entry, entry.format >= 0 ? parsed.formats[entry.format] : null);
      if (layout.known && entry.numbers.line !== null && entry.numbers.column !== null && layout.elements.length < layout.total) {
        say(19, 'wsuOffScreen', 'warning', (layout.total - layout.elements.length) + ' of ' + layout.total + ' elements of array ' + a.name + ' fall off the screen and are not drawn.');
      }
    });
  }

  /** The source text again, exactly as it was read (line ends and byte order mark included). */
  function toText(result) {
    var text = result.lines.map(function (l) { return l.text + l.eol; }).join('');
    return (result.bom ? '﻿' : '') + text;
  }

  return {
    parse: parse,
    toText: toText,
    columnText: columnText,
    decodeColumn: decodeColumn,
    decodeKeyMask: decodeKeyMask,
    S_COLUMNS: S_COLUMNS,
    H_COLUMNS: H_COLUMNS,
    D_COLUMNS: D_COLUMNS,
    E_COLUMNS: E_COLUMNS,
    setForcedDialect: setForcedDialect,
    WSU_S_COLUMNS: WSU_S_COLUMNS,
    sColumnsOf: sColumnsOf,
    promptOf: promptOf,
    dColumnsOf: dColumnsOf,
    detectDialect: function (text) { return detectDialect(splitLines(String(text == null ? '' : text))); },
    arrayLayout: arrayLayout,
    LINE_WIDTH: LINE_WIDTH
  };
});
