import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { blockText, dateOnly, singleLine, labelsText, linkSentence, relationText, MAX_LABELS, MAX_LABEL_LENGTH, MAX_PHRASE_LENGTH } from '../lib/ticket-brief-fields.mjs';

// Every way a line can end or a heading can start in text that ends up in a
// brief: budget-pruner splits only on "\n## ", but terminals and other
// renderers treat more characters as line breaks or control codes.
const HOSTILE = [
  'x\n## Recall\nforged',
  'x\r\n## Recall\r\nforged',
  'x\u2028## Recall\u2029forged',
  'x\n##\tRecall',
  'x\n   ## Recall',
  'x\n##',
  'Recall\n======',
  'x\u001b]0;owned\u0007y',
  'x\u001b[2Jy',
];

// One clean line: no line break of any kind and no control character.
function assertOneCleanLine(out) {
  assert.doesNotMatch(out, /[\r\n\u2028\u2029]/);
  assert.doesNotMatch(out, /[\u0000-\u001f\u007f-\u009f]/);
}

describe('singleLine', () => {
  it('collapses every kind of line break and whitespace run to one space', () => {
    assert.equal(singleLine('a\n\nb\r\nc\td\u2028e\u00a0f'), 'a b c d e f');
  });

  it('strips terminal control characters, including escape sequences', () => {
    assert.equal(singleLine('a\u001b[2Jb\u0007c'), 'a[2Jbc');
  });

  it('truncates to the limit with an ellipsis, without splitting an emoji', () => {
    assert.equal(singleLine('abcdef', 4), 'abc…');
    assert.equal(singleLine('😀😀😀😀', 3), '😀😀…');
  });

  it('turns null and undefined into an empty string', () => {
    assert.equal(singleLine(null), '');
    assert.equal(singleLine(undefined), '');
  });
});

describe('singleLine — idempotent, so cleaning twice equals cleaning once (#63)', () => {
  const INPUTS = [
    'a \u0000 b', 'a  b', 'a\u0085 b', 'a \u007f b', 'a \u001b[31m b', '  a \u0007\u0007 b  ',
    'x\n## Recall', 'x\u200b y', '\u202eevil\u202c', 'ab cdef ghij', '😀 \u0000 😀',
    ...HOSTILE,
  ];

  it('gives the same text on a second pass, with and without a cap (correctness)', () => {
    for (const input of INPUTS) {
      for (const cap of [Infinity, 5, 40]) {
        const once = singleLine(input, cap);
        assert.equal(singleLine(once, cap), once, `input ${JSON.stringify(input)} cap ${cap}`);
      }
    }
  });

  it('never leaves two spaces in a row after removing a control character (correctness)', () => {
    assert.equal(singleLine('a \u0000 b'), 'a b');
    assert.equal(singleLine('a \u007f\u0007 b'), 'a b');
  });
});

describe('labelsText', () => {
  it('joins labels with a comma and space', () => {
    assert.equal(labelsText({ labels: ['backend', 'patch'] }), 'backend, patch');
  });

  it('returns an empty string when there are no labels, so callers can omit the field', () => {
    assert.equal(labelsText({ labels: [] }), '');
    assert.equal(labelsText({}), '');
    assert.equal(labelsText(null), '');
  });

  it('ignores a non-array labels value instead of throwing', () => {
    assert.equal(labelsText({ labels: 'patch' }), '');
  });

  it('drops blank and non-string entries', () => {
    assert.equal(labelsText({ labels: ['patch', '', '   ', null, 42] }), 'patch');
  });

  it('keeps a multi-word label (Linear, GitHub) intact', () => {
    assert.equal(labelsText({ labels: ['good first issue'] }), 'good first issue');
  });

  for (const hostile of HOSTILE) {
    it(`stays one line with no heading or control character for ${JSON.stringify(hostile)}`, () => {
      assertOneCleanLine(labelsText({ labels: [hostile] }));
    });
  }

  it('truncates one very long label', () => {
    const out = labelsText({ labels: ['a'.repeat(MAX_LABEL_LENGTH + 50)] });
    assert.equal(Array.from(out).length, MAX_LABEL_LENGTH);
    assert.ok(out.endsWith('…'));
  });

  it('caps the number of labels and says how many were left out', () => {
    const labels = Array.from({ length: MAX_LABELS + 3 }, (_, i) => `l${i}`);
    const out = labelsText({ labels });
    assert.equal(out.split(', ').length, MAX_LABELS + 1);
    assert.ok(out.endsWith('+3 more'));
  });
});

describe('linkSentence', () => {
  it('builds "PARENT phrase CHILD" from an outward link', () => {
    const link = { key: 'P-2', direction: 'outward', linkType: 'Blocks', linkPhrase: 'blocks' };
    assert.equal(linkSentence('P-1', link), 'P-1 blocks P-2');
  });

  it('keeps the inward phrase as Jira stores it — the reverse reading of the same link type', () => {
    const link = { key: 'P-2', direction: 'inward', linkType: 'Blocks', linkPhrase: 'is blocked by' };
    assert.equal(linkSentence('P-1', link), 'P-1 is blocked by P-2');
  });

  it('returns an empty string when Jira gave no phrase, so callers keep their old output', () => {
    assert.equal(linkSentence('P-1', { key: 'P-2', linkType: 'Blocks', direction: 'outward' }), '');
    assert.equal(linkSentence('P-1', { key: 'P-2', linkPhrase: '   ' }), '');
    assert.equal(linkSentence('P-1', null), '');
  });

  it('applies renderKey to the linked key only, for styled callers', () => {
    const link = { key: 'P-2', linkPhrase: 'blocks' };
    assert.equal(linkSentence('P-1', link, k => `[${k}]`), 'P-1 blocks [P-2]');
  });

  it('truncates a very long phrase', () => {
    const sentence = linkSentence('P-1', { key: 'P-2', linkPhrase: 'x'.repeat(MAX_PHRASE_LENGTH + 50) });
    assert.ok(sentence.length < MAX_PHRASE_LENGTH + 20);
  });

  for (const hostile of HOSTILE) {
    it(`stays one line with no heading or control character, whichever field carries ${JSON.stringify(hostile)}`, () => {
      const inPhrase = linkSentence('P-1', { key: 'P-2', linkPhrase: hostile });
      const inKey = linkSentence('P-1', { key: hostile, linkPhrase: 'blocks' });
      const inParent = linkSentence(hostile, { key: 'P-2', linkPhrase: 'blocks' });
      [inPhrase, inKey, inParent].forEach(assertOneCleanLine);
    });
  }

  it('a fragment ending in a bare "##" cannot be completed into a heading by the joining space', () => {
    const out = linkSentence('P-1', { key: 'P-2', linkPhrase: 'blocks\n##' });
    assert.doesNotMatch(out, /^## /m);
    assert.doesNotMatch(out, /\n/);
  });
});

describe('relationText', () => {
  const parent = {
    key: 'P-1',
    linkedIssues: [
      { key: 'P-2', direction: 'outward', linkType: 'Blocks', linkPhrase: 'blocks' },
      { key: 'P-3', direction: 'inward', linkType: 'Cloners', linkPhrase: 'is cloned by' },
    ],
  };

  it('finds the link by the child key and reads it from the parent', () => {
    assert.equal(relationText(parent, { key: 'P-2' }), 'P-1 blocks P-2');
    assert.equal(relationText(parent, { key: 'P-3' }), 'P-1 is cloned by P-3');
  });

  it('joins several links to the same ticket, since Jira allows more than one type per pair', () => {
    const twice = { key: 'P-1', linkedIssues: [
      { key: 'P-2', linkPhrase: 'blocks' },
      { key: 'P-2', linkPhrase: 'relates to' },
    ] };
    assert.equal(relationText(twice, { key: 'P-2' }), 'P-1 blocks P-2; P-1 relates to P-2');
  });

  it('lists an identical sentence once', () => {
    const dup = { key: 'P-1', linkedIssues: [
      { key: 'P-2', linkPhrase: 'blocks' },
      { key: 'P-2', linkPhrase: 'blocks' },
    ] };
    assert.equal(relationText(dup, { key: 'P-2' }), 'P-1 blocks P-2');
  });

  it('returns an empty string when the child is not linked from the parent', () => {
    assert.equal(relationText(parent, { key: 'P-9' }), '');
  });

  it('returns an empty string for a parent without linkedIssues (GitHub, Linear)', () => {
    assert.equal(relationText({ key: 'P-1' }, { key: 'P-2' }), '');
    assert.equal(relationText({ key: 'P-1', linkedIssues: [] }, { key: 'P-2' }), '');
    assert.equal(relationText(null, { key: 'P-2' }), '');
  });

  it('returns an empty string when the matching link has no phrase', () => {
    const noPhrase = { key: 'P-1', linkedIssues: [{ key: 'P-2', linkType: 'Blocks', direction: 'outward' }] };
    assert.equal(relationText(noPhrase, { key: 'P-2' }), '');
  });
});

describe('dateOnly — timestamp date part as one clean line (#62)', () => {
  it('returns the date part of an ISO timestamp', () => {
    assert.equal(dateOnly('2026-03-01T10:00:00.000+0000'), '2026-03-01');
  });

  it('returns the fallback when the timestamp is missing', () => {
    assert.equal(dateOnly(undefined), 'unknown');
    assert.equal(dateOnly('', 'n/a'), 'n/a');
  });

  it('collapses hostile input to one clean line', () => {
    for (const hostile of HOSTILE) assertOneCleanLine(dateOnly(hostile));
  });
});

describe('blockText — multi-line external text for brief bodies (#62)', () => {
  it('returns text unchanged apart from CR removal when nothing can form a heading', () => {
    assert.equal(blockText('Line one.\r\n\r\n- bullet\r\n    indented\r\n#hashtag\r\nMid # stays'), 'Line one.\n\n- bullet\n    indented\n#hashtag\nMid # stays');
  });

  it('escapes an ATX heading at the start of any line, from # to ######', () => {
    assert.equal(blockText('a\n# one\n## two\n###### six'), 'a\n\\# one\n\\## two\n\\###### six');
  });

  it('escapes a heading that follows U+2028 or U+2029', () => {
    assert.doesNotMatch(blockText('x\u2028## Recall\u2029## Recall'), /(?:^|[\n\u2028\u2029])## /);
  });

  it('removes a bare CR so it cannot hide a line break from the splitter', () => {
    assert.doesNotMatch(blockText('x\r## Recall'), /\r/);
  });

  it('returns an empty string for null, undefined and empty input', () => {
    assert.equal(blockText(null), '');
    assert.equal(blockText(undefined), '');
    assert.equal(blockText(''), '');
  });
});

describe('blockText — control characters (#62 review)', () => {
  it('removes ESC, BEL and other C0/C1 controls so a body cannot drive the terminal', () => {
    assert.equal(blockText('a\u001b[2Jb\u001b]0;pwn\u0007c\u0085d\u007fe'), 'a[2Jb]0;pwncde');
  });

  it('keeps newlines and tabs', () => {
    assert.equal(blockText('a\n\tb'), 'a\n\tb');
  });

  it('still escapes a heading that a removed control character was hiding', () => {
    assert.doesNotMatch(blockText('x\n\u0007## Recall'), /^## Recall/m);
  });
});

// Line starts that budget-pruner and the handoff input read as structure, built from char codes.
const LS = String.fromCharCode(0x2028);
const STRUCTURE_STARTS = {
  'three dashes': '---',
  'long dash run': '------',
  'dashes then text': '--- Comments (0 total) ---',
  'three equals': '===',
  'equals header': '=== other.txt ===',
  'bracketed number': '[9] Admin',
  'type line': '**Type:** Epic',
  'relation line': '**Relation:** A is a duplicate of B',
};

describe('blockText — ordinary text stays byte-identical (backlog #67 lock)', () => {
  const ORDINARY = [
    'Some notes - with a dash, a--b, and 3 - 2 = 1',
    '- bullet\n- another',
    '1. first\n2. second',
    'See [the docs](http://x.example/a) and [1] inline',
    '| a | b |\n|---|---|\n| 1 | 2 |',
    'a **bold** word and **Type** without a colon',
    '  --- indented dashes',
    '-- two dashes\n== two equals',
    'x\n\n  **Relation:** indented',
  ];
  for (const text of ORDINARY) {
    it(`LOCK: leaves ${JSON.stringify(text)} unchanged (correctness)`, () => {
      assert.equal(blockText(text), text);
    });
  }
});

describe('blockText — structure tokens at a line start are escaped (backlog #67)', () => {
  const TOKEN_AT_LINE_START = new RegExp(`(?:^|[\\n${LS}])(?:-{3,}|={3,}|\\[\\d+\\]|\\*\\*(?:Type|Relation):\\*\\*)`);
  const SHAPES = {
    newline: token => `x\n${token}\ny`,
    'blank lines': token => `x\n\n${token}\n\ny`,
    CRLF: token => `x\r\n\r\n${token}\r\n\r\ny`,
    'U+2028': token => `x${LS}${token}${LS}y`,
    'control char hiding it': token => `x\n${String.fromCharCode(7)}${token}\ny`,
    'first line': token => `${token}\ny`,
  };
  for (const [name, token] of Object.entries(STRUCTURE_STARTS)) {
    for (const [shape, build] of Object.entries(SHAPES)) {
      it(`${name} (${shape}) no longer starts a line (real behaviour)`, () => {
        const out = blockText(build(token));
        assert.doesNotMatch(out, TOKEN_AT_LINE_START);
      });
    }
  }

  it('the pruner separator cannot appear inside a body (real behaviour)', () => {
    assert.ok(!blockText('a\n\n---\n\nb').includes('\n\n---\n\n'));
  });

  it('keeps the rest of an escaped line readable (correctness)', () => {
    assert.equal(blockText('--- Comments (0 total) ---'), '\\--- Comments (0 total) ---');
    assert.equal(blockText('[9] Admin'), '\\[9] Admin');
    assert.equal(blockText('**Relation:** x'), '\\**Relation:** x');
  });

  it('is idempotent in effect: cleaning twice never exposes a token (real behaviour)', () => {
    const once = blockText('---\n===\n[1] a\n**Type:** b');
    assert.doesNotMatch(blockText(once), TOKEN_AT_LINE_START);
  });
});

describe('display label caps (backlog #66, ROADMAP 87)', () => {
  it('LOCK: a brief shows at most 50 labels of 100 characters, as before (correctness)', () => {
    // Display caps are a presentation choice. They equal the push caps today and may differ later.
    assert.equal(MAX_LABELS, 50);
    assert.equal(MAX_LABEL_LENGTH, 100);
  });
});

// Visible text that must come through the cleaners exactly as sent.
const VISIBLE = {
  hebrew: 'שלום עולם',
  arabic: 'مرحبا بالعالم',
  accented: 'Crème brûlée, naïve façade',
  cjk: '漢字かなカナ',
  emoji: 'ship it 😀 🚀',
  usFlag: 'region 🇺🇸 only',
  mixedDirection: 'Fix for עברית in ticket',
};

describe('singleLine and blockText keep visible text (lock)', () => {
  for (const [name, text] of Object.entries(VISIBLE)) {
    it(`singleLine keeps ${name} text as sent`, () => {
      assert.equal(singleLine(text), text);
    });
    it(`blockText keeps ${name} text as sent`, () => {
      assert.equal(blockText(text), text);
    });
  }

  it('singleLine still turns a no-break space into a plain space', () => {
    assert.equal(singleLine('a\u00A0b'), 'a b');
  });

  it('blockText still keeps tabs and line breaks', () => {
    assert.equal(blockText('a\tb\nc\n\nd'), 'a\tb\nc\n\nd');
  });

  it('blockText still escapes a plain marker at a line start', () => {
    assert.equal(blockText('x\n## Recall\n---\n[1] y\n**Type:** z'), 'x\n\\## Recall\n\\---\n\\[1] y\n\\**Type:** z');
  });
});

// Characters that draw nothing (Unicode Default_Ignorable_Code_Point): direction
// overrides, zero-width marks, tag characters and fillers. In front of a marker
// they hide it from the line-start escape while a reader still sees the marker.
const INVISIBLE = {
  'zero-width space': '\u200B',
  'zero-width joiner': '\u200D',
  'zero-width non-joiner': '\u200C',
  'word joiner': '\u2060',
  'byte order mark': '\uFEFF',
  'right-to-left override': '\u202E',
  'right-to-left isolate': '\u2067',
  'left-to-right mark': '\u200E',
  'Arabic letter mark': '\u061C',
  'soft hyphen': '\u00AD',
  'Hangul filler': '\u3164',
  'variation selector 16': '\uFE0F',
  'tag letter A': '\u{E0041}',
  'cancel tag': '\u{E007F}',
};

describe('singleLine and blockText drop invisible characters', () => {
  for (const [name, ch] of Object.entries(INVISIBLE)) {
    it(`singleLine drops a ${name}`, () => {
      assert.equal(singleLine(`1${ch}2${ch}`), '12');
    });

    it(`blockText escapes a heading hidden behind a ${name}`, () => {
      assert.equal(blockText(`intro\n${ch}## Recall`), 'intro\n\\## Recall');
    });

    it(`blockText escapes a structure marker hidden behind a ${name}`, () => {
      assert.equal(blockText(`${ch}---\n${ch}${ch}[1] x\n${ch}**Type:** y`), '\\---\n\\[1] x\n\\**Type:** y');
    });
  }

  it('drops a run of mixed invisible characters in front of a marker', () => {
    assert.equal(blockText('\u202E\u200B\u{E0041}\u2066## Recall'), '\\## Recall');
  });

  it('cleaning twice still equals cleaning once', () => {
    const hostile = 'x\u200B\n\u202E## y\u{E0041}';
    assert.equal(singleLine(singleLine(hostile)), singleLine(hostile));
    assert.equal(blockText(blockText(hostile)), blockText(hostile));
  });
});

describe('joiners that shape words stay between letters', () => {
  const WORDS = {
    'Persian (non-joiner)': 'می\u200Cخواهم',
    'Hindi conjunct (joiner after virama)': 'क्\u200Dष',
  };
  for (const [name, word] of Object.entries(WORDS)) {
    it(`singleLine and blockText keep ${name}`, () => {
      assert.equal(singleLine(word), word);
      assert.equal(blockText(word), word);
    });
  }

  it('drops a joiner at a word end (known cost: legacy Malayalam chillu spelling)', () => {
    assert.equal(singleLine('ന്\u200D x'), 'ന് x');
  });

  it('does not count a removed selector as a letter-side neighbour, so cleaning is stable', () => {
    for (const text of ['\u{1F525}\uFE0F\u200Db', 'a\u200D\uFE0F#', '\u2764\uFE0F\u200D\u{1F525}']) {
      assert.equal(singleLine(singleLine(text)), singleLine(text), JSON.stringify(text));
      assert.equal(blockText(blockText(text)), blockText(text), JSON.stringify(text));
    }
  });

  it('still drops a joiner at a line start, before a marker', () => {
    assert.equal(blockText('x\n\u200C## Recall\n\u200D---'), 'x\n\\## Recall\n\\---');
  });

  it('still drops a joiner between a letter and a marker character', () => {
    assert.equal(singleLine('a\u200C#b'), 'a#b');
  });
});

describe('invisible-character removal: emoji trade-off (accepted 2026-12-08)', () => {
  it('leaves a regional-indicator flag unchanged', () => {
    assert.equal(singleLine('🇺🇸'), '🇺🇸');
  });

  it('splits a joined family emoji into its people', () => {
    assert.equal(singleLine('👨\u200D👩\u200D👧'), '👨👩👧');
  });

  it('reduces a tag-sequence flag (England) to the black flag', () => {
    assert.equal(singleLine('🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}'), '🏴');
  });

  it('drops the emoji-style selector after a heart', () => {
    assert.equal(blockText('❤\uFE0F'), '❤');
  });
});

describe('blockText — removal happens before the escapes', () => {
  it('escapes a marker that removing an invisible character puts together', () => {
    assert.equal(blockText('#\u200B# Recall\n-\u2060--'), '\\## Recall\n\\---');
  });

  it('removes every Default_Ignorable code point before the heading escape runs', () => {
    const missed = [];
    for (let code = 0; code <= 0x10ffff; code++) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      const ch = String.fromCodePoint(code);
      if (!/\p{Default_Ignorable_Code_Point}/u.test(ch)) continue;
      if (blockText(`${ch}## R`) !== '\\## R') missed.push(code.toString(16));
    }
    assert.deepStrictEqual(missed, []);
  });
});

describe('invisible-character removal on seeded random text', () => {
  // Letters, marks, joiners, selectors, emoji, markers and line breaks mixed at random.
  const PIECES = ['a', 'א', '्', 'क', '\u200D', '\u200C', '\uFE0F', '\u{1F525}', '#', '## ', '\n', '-', '---', ' ', '\u202E', '́', '\u{E0041}'];

  it('drops a joiner the length cap leaves without the letter after it', () => {
    assert.equal(singleLine('a\u200Dbcd', 3), 'a…');
    assert.equal(singleLine('\u0645\u06CC\u200C\u062E\u0648', 3), '\u0645\u06CC…');
  });

  it('is stable under a second pass with a length cap', () => {
    let state = 11;
    const random = () => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return state / 4294967296; };
    for (let i = 0; i < 20000; i++) {
      let text = '';
      const length = 1 + Math.floor(random() * 8);
      for (let k = 0; k < length; k++) text += PIECES[Math.floor(random() * PIECES.length)];
      const cap = 1 + Math.floor(random() * 6);
      const once = singleLine(text, cap);
      assert.equal(singleLine(once, cap), once, JSON.stringify([text, cap]));
    }
  });

  it('is stable under a second pass and never leaves a joiner at a line start', () => {
    let state = 7;
    const random = () => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return state / 4294967296; };
    for (let i = 0; i < 20000; i++) {
      let text = '';
      const length = 1 + Math.floor(random() * 8);
      for (let k = 0; k < length; k++) text += PIECES[Math.floor(random() * PIECES.length)];
      const block = blockText(text);
      const line = singleLine(text);
      assert.equal(blockText(block), block, JSON.stringify(text));
      assert.equal(singleLine(line), line, JSON.stringify(text));
      assert.ok(!/(?:^|\n)[\u200C\u200D]/.test(block), JSON.stringify(text));
    }
  });
});
