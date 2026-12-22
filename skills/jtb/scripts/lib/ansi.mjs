const ESC = '\x1b[';
const codes = {
  bold: [1, 22], dim: [2, 22],
  blue: [34, 39], cyan: [36, 39],
  magenta: [35, 39], white: [37, 39],
  brightGreen: [92, 39], brightYellow: [93, 39], brightCyan: [96, 39],
};

// Brand design tokens mapped from landing page CSS variables
const TOKENS = {
  brand:  { rgb: [121, 192, 255], idx: 117 }, // #79c0ff — landing page .t-blue
  green:  { rgb: [63,  185, 80 ], idx: 71  }, // #3fb950
  yellow: { rgb: [227, 179, 65 ], idx: 178 }, // #e3b341
  red:    { rgb: [248, 81,  73 ], idx: 203 }, // #f85149
};

function detectStyled({ forceColor, noColor, term, isTTY } = {}) {
  if (forceColor) return true;
  if (noColor) return false;
  if (term === 'dumb') return false;
  return !!isTTY;
}

function detectTruecolor({ colorterm } = {}) {
  return colorterm === 'truecolor' || colorterm === '24bit';
}

export function createStyler(opts = {}) {
  const enabled = detectStyled(opts);
  const tc = enabled && detectTruecolor(opts);

  const wrap = (open, close) => (text) =>
    enabled ? `${ESC}${open}m${text}${ESC}${close}m` : String(text);

  const wrapToken = (token) => {
    const { rgb: [r, g, b], idx } = TOKENS[token];
    const open = tc ? `38;2;${r};${g};${b}` : `38;5;${idx}`;
    return (text) => enabled ? `${ESC}${open}m${text}${ESC}39m` : String(text);
  };

  const link = (url, text) =>
    enabled ? `\x1b]8;;${url}\x07${text}\x1b]8;;\x07` : String(text);

  return {
    bold:         wrap(codes.bold[0], codes.bold[1]),
    dim:          wrap(codes.dim[0], codes.dim[1]),
    red:          wrapToken('red'),
    green:        wrapToken('green'),
    yellow:       wrapToken('yellow'),
    blue:         wrap(codes.blue[0], codes.blue[1]),
    cyan:         wrap(codes.cyan[0], codes.cyan[1]),
    magenta:      wrap(codes.magenta[0], codes.magenta[1]),
    white:        wrap(codes.white[0], codes.white[1]),
    brightGreen:  wrap(codes.brightGreen[0], codes.brightGreen[1]),
    brightYellow: wrap(codes.brightYellow[0], codes.brightYellow[1]),
    brightCyan:   wrap(codes.brightCyan[0], codes.brightCyan[1]),
    brand:        wrapToken('brand'),
    link,
    enabled,
  };
}

function envStyler() {
  return createStyler({
    forceColor: !!process.env.FORCE_COLOR,
    noColor:    !!process.env.NO_COLOR,
    term:       process.env.TERM,
    colorterm:  process.env.COLORTERM,
    isTTY:      process.stdout.isTTY,
  });
}

const defaultStyler = envStyler();
export const bold         = defaultStyler.bold;
export const dim          = defaultStyler.dim;
export const red          = defaultStyler.red;
export const green        = defaultStyler.green;
export const yellow       = defaultStyler.yellow;
export const blue         = defaultStyler.blue;
export const cyan         = defaultStyler.cyan;
export const magenta      = defaultStyler.magenta;
export const white        = defaultStyler.white;
export const brightGreen  = defaultStyler.brightGreen;
export const brightYellow = defaultStyler.brightYellow;
export const brightCyan   = defaultStyler.brightCyan;
export const brand        = defaultStyler.brand;
export const isStyled     = () => defaultStyler.enabled;

export const ANSI_RE = /\x1b\[[0-9;]*m/g;
export function stripAnsi(s) { return s.replace(ANSI_RE, ''); }

// C0 and C1 controls and DEL, plus the line and paragraph separators.
const CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/g;

// C0 and C1 controls and DEL, except tab and newline: a body keeps its layout
// but can no longer carry terminal escape sequences (ESC, OSC, BEL) or a bare CR.
const BLOCK_CONTROL_CHARS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

// Characters that draw nothing: direction overrides and isolates, zero-width
// marks, the byte order mark, tag characters, fillers, variation selectors.
// One in front of a marker hides it from the line-start escapes (blockText) while
// a reader still sees the marker. Removed first, so every later rule sees the
// text as displayed. Exception: a joiner or non-joiner (U+200D, U+200C) between
// two letters or marks stays, since it shapes Persian and Indic words; it can
// never precede a marker at a line start. A neighbour that is itself removed
// (a variation selector is a mark) does not count, so cleaning twice equals
// cleaning once. Cost: joined emoji split (family, tag flags, VS16 heart).
const SHAPING_NEIGHBOUR = String.raw`[[\p{L}\p{M}]--\p{Default_Ignorable_Code_Point}]`;
const INVISIBLE_CHARS = new RegExp(
  String.raw`(?!(?<=${SHAPING_NEIGHBOUR})[\u200C\u200D]${SHAPING_NEIGHBOUR})\p{Default_Ignorable_Code_Point}`,
  'gv',
);

/** `text` without the characters that draw nothing; see INVISIBLE_CHARS. */
export const stripInvisible = (text) => text.replace(INVISIBLE_CHARS, '');

// Invisible characters go first: a joiner beside a control character is not shaping a word.
const clean = (s, controls) => (typeof s === 'string' ? stripInvisible(s).replace(controls, '') : '');

// Strips ALL control characters and invisible characters — not just this app's
// own SGR color codes (stripAnsi above only covers ESC [ ... m, not the broader
// escape grammar: OSC, cursor movement, etc.). Apply to any server-supplied
// string before it ever reaches a terminal write or an AI. Spacing is kept.
export function sanitizeUntrustedText(s) {
  return clean(s, CONTROL_CHARS);
}

/** The same for multi-line text: newlines, tabs and U+2028/2029 breaks stay. */
export function sanitizeUntrustedBlock(s) {
  return clean(s, BLOCK_CONTROL_CHARS);
}

/** A copy of a parsed server reply with `cleanText` applied to every string value. */
export function cleanStrings(value, cleanText) {
  if (typeof value === 'string') return cleanText(value);
  if (Array.isArray(value)) return value.map((item) => cleanStrings(item, cleanText));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cleanStrings(item, cleanText)]));
}
