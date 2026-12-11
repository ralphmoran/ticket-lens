import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractRequirements } from '../lib/requirement-extractor.mjs';
import { singleLine } from '../lib/ticket-brief-fields.mjs';

describe('extractRequirements', () => {
  it('returns empty array for empty text', () => {
    assert.deepStrictEqual(extractRequirements(''), []);
    assert.deepStrictEqual(extractRequirements(null), []);
  });

  it('extracts Given/When/Then lines', () => {
    const text = `
      Given a logged-in user
      When they submit the form
      Then the record is saved
    `;
    const result = extractRequirements(text);
    assert.ok(result.some(r => r.includes('Given a logged-in user')));
    assert.ok(result.some(r => r.includes('When they submit the form')));
    assert.ok(result.some(r => r.includes('Then the record is saved')));
  });

  it('extracts bullet items with must/should/shall', () => {
    const text = `
      - The system must validate the email format
      - Users should receive a confirmation email
      - The API shall return 422 on invalid input
    `;
    const result = extractRequirements(text);
    assert.equal(result.length, 3);
    assert.ok(result.some(r => r.includes('validate the email')));
  });

  it('extracts numbered list items with must/should', () => {
    const text = `
      1. The form must not submit with empty fields
      2. Error messages should appear inline
    `;
    const result = extractRequirements(text);
    assert.equal(result.length, 2);
  });

  it('extracts items under Acceptance Criteria header', () => {
    const text = `
      ## Acceptance Criteria

      - User can log in with email+password
      - Incorrect password shows error
      - Session persists on page refresh
    `;
    const result = extractRequirements(text);
    assert.ok(result.length >= 3);
  });

  it('deduplicates identical requirements', () => {
    const text = `
      - Must validate email
      - Must validate email
    `;
    const result = extractRequirements(text);
    assert.equal(result.length, 1);
  });

  it('trims whitespace from extracted requirements', () => {
    const text = `  - The system must validate input  `;
    const result = extractRequirements(text);
    assert.equal(result[0], result[0].trim());
  });

  it('handles text with no recognizable requirements', () => {
    const text = 'This is a general ticket description with no requirements.';
    const result = extractRequirements(text);
    assert.ok(Array.isArray(result));
  });

  it('extracts Ensure/Verify imperative verbs in bullet items', () => {
    const text = `
      - Ensure the export file is UTF-8 encoded
      - Verify that duplicate keys are rejected
    `;
    const result = extractRequirements(text);
    assert.equal(result.length, 2);
  });

  it('recognises plain-text AC header (from Jira Cloud ADF conversion)', () => {
    // adf-converter strips markdown # prefix — heading lands as plain text
    const text = `
      Acceptance Criteria

      - User can log in
      - Invalid token shows 401
    `;
    const result = extractRequirements(text);
    assert.ok(result.length >= 2, `expected ≥2 items, got ${result.length}`);
  });

  it('recognises Jira Server wiki-markup AC header (h1.–h6.)', () => {
    const text = `
      h2. Acceptance Criteria

      - File must be UTF-8 encoded
      - Duplicate keys must be rejected
    `;
    const result = extractRequirements(text);
    assert.ok(result.length >= 2, `expected ≥2 items, got ${result.length}`);
  });

  it('recognises AC header with trailing colon', () => {
    const text = `
      ## Acceptance Criteria:

      - Must return 200 on success
    `;
    const result = extractRequirements(text);
    assert.ok(result.length >= 1);
  });

  it('extracts requirements from mixed content', () => {
    const text = `
      Background context here.

      ## Acceptance Criteria
      - Must do X
      - Should do Y

      Given the user is authenticated
      When they click submit
      Then the form is saved
    `;
    const result = extractRequirements(text);
    assert.ok(result.length >= 4);
  });

  it('extracts plain sentences under AC header (Jira Cloud ADF output — no list markers)', () => {
    // ADF converter strips heading markers; items are written as prose, not bullets.
    // This is the real-world format from CNV1-2.
    const text = `
Acceptance criteria

The dashboard should display all social media accounts
The form must allow picking an account and configuring credentials
    `;
    const result = extractRequirements(text);
    assert.ok(result.length >= 2, `expected ≥2 items, got ${result.length}`);
    assert.ok(result.some(r => r.includes('dashboard should display')));
    assert.ok(result.some(r => r.includes('form must allow')));
  });

  it('handles mixed bullets and plain sentences inside AC section', () => {
    const text = `
## Acceptance Criteria

- Must return 200 on success
Plain prose requirement without bullet
1. Numbered item as well
    `;
    const result = extractRequirements(text);
    assert.ok(result.length >= 3, `expected ≥3 items, got ${result.length}`);
    assert.ok(result.some(r => r.includes('Plain prose requirement')));
  });

  it('exits AC section on wiki-markup heading (h2. Next Section)', () => {
    const text = `
h2. Acceptance Criteria

- Must do X

h2. Notes

Implementation detail that is not a requirement
    `;
    const result = extractRequirements(text);
    assert.ok(result.some(r => r.includes('Must do X')));
    assert.ok(result.every(r => !r.includes('not a requirement')));
  });

  it('recognises h2./h3. "Requirements" header, not just literal "Acceptance Criteria" (backlog #43)', () => {
    // Plain sentence + non-modal bullet — neither matches GWT/must-should-shall
    // unconditionally, so this only extracts once "Requirements" opens the AC section.
    const text = `
h2. Requirements

Relay Reserve Profit from the gateway API through to the dealer server.

* {{src/app/Http/Requests/Sale/CreateRequest.php}}, the validation rule.

h2. Background

Not a requirement, just context.
    `;
    const result = extractRequirements(text);
    assert.ok(result.some(r => r.includes('Relay Reserve Profit')), `got: ${JSON.stringify(result)}`);
    assert.ok(result.some(r => r.includes('the validation rule')), `got: ${JSON.stringify(result)}`);
    assert.ok(result.every(r => !r.includes('Not a requirement')));
  });

  it('recognises h2./h3. "How to test" header, captures Jira "#" numbered items as plain sentences (backlog #43)', () => {
    const text = `
h2. How to test

# Run the feature test suite with the new field present.
# Post an out of range value and confirm a 422.
    `;
    const result = extractRequirements(text);
    assert.ok(result.some(r => r.includes('Run the feature test suite')), `got: ${JSON.stringify(result)}`);
    assert.ok(result.some(r => r.includes('Post an out of range value')));
  });

  it('real PROJ-2898 shape: "h2. Requirements" + "h2. How to test", no literal AC header — must not report zero requirements (backlog #43)', () => {
    const text = `
h2. Requirements

Relay Reserve Profit from the gateway API through to the dealer server.

* {{src/app/Http/Requests/Sale/CreateRequest.php}}, the validation rule.
* {{src/app/Http/Requests/Sale/UpdateRequest.php}}, the same rule on the update path.

h2. How to test

# {{php artisan test}} for the Sale API feature suites.
# Post an out of range value and confirm a 422 with a useful message.

h2. Background

Reserve Profit is the dealer reserve profit on a deal.
    `;
    const result = extractRequirements(text);
    assert.ok(result.length > 0, 'must not report zero requirements on a real h2.-only ticket');
    assert.ok(result.every(r => !r.includes('dealer reserve profit on a deal')), 'Background must stay excluded');
  });

  it('known limitation: a subheading (h3.) inside a Requirements section still exits it — nested content under it is not captured (backlog #43 follow-up)', () => {
    const text = `
h2. Requirements

Relay Reserve Profit from the gateway API through to the dealer server.

h3. Validation range

The lower bound should not be zero here.
    `;
    const result = extractRequirements(text);
    assert.ok(result.some(r => r.includes('Relay Reserve Profit')));
    assert.ok(result.every(r => !r.includes('lower bound')),
      'documents current scope: nested h3. content under Requirements is a known gap, filed as follow-up');
  });

  it('extracts inline numbered enumeration flattened into one ADF paragraph (H-2)', () => {
    // Real-world shape from CNV1-25: Jira ADF flattens a numbered list into one
    // paragraph with inline "1) ... 2) ... 3) ..." markers, no newlines between items.
    const text = 'Requirements for compliance-check testing: 1) Add a --dry-run flag to the sync command. 2) Log a warning when the dry-run flag is used without a valid profile. 3) Update the README with a dry-run usage example.';
    const result = extractRequirements(text);
    assert.equal(result.length, 3, `expected 3 items, got ${result.length}: ${JSON.stringify(result)}`);
    assert.ok(result.some(r => r.includes('Add a --dry-run flag')));
    assert.ok(result.some(r => r.includes('Log a warning')));
    assert.ok(result.some(r => r.includes('Update the README')));
  });

  it('extracts a plain newline-separated numbered list with no modal verb and no AC header (H-2)', () => {
    const text = `
1. Add a --dry-run flag to the sync command.
2. Log a warning when the dry-run flag is used without a valid profile.
3. Update the README with a dry-run usage example.
    `;
    const result = extractRequirements(text);
    assert.equal(result.length, 3, `expected 3 items, got ${result.length}: ${JSON.stringify(result)}`);
  });

  it('extracts a plain numbered list using ")" markers outside an AC header (H-2)', () => {
    const text = `
1) Add a --dry-run flag to the sync command.
2) Log a warning when the dry-run flag is used without a valid profile.
    `;
    const result = extractRequirements(text);
    assert.equal(result.length, 2, `expected 2 items, got ${result.length}: ${JSON.stringify(result)}`);
  });

  it('does not treat stray version-like numbers as an inline enumeration (H-2 false-positive guard)', () => {
    const text = 'We shipped v1. Then we shipped v2. Nothing here is a requirement list.';
    const result = extractRequirements(text);
    assert.deepStrictEqual(result, []);
  });

  it('does not treat a "Steps to Reproduce" numbered list as requirements (H-2 false-positive guard)', () => {
    const text = `
Steps to Reproduce:
1. Log in as an admin user
2. Navigate to the billing page
3. Click export
4. Observe the crash

Expected: no crash
Actual: 500 error
    `;
    const result = extractRequirements(text);
    assert.deepStrictEqual(result, []);
  });

  it('does not treat a single isolated numbered line outside an AC section as a requirement (H-2 false-positive guard)', () => {
    const text = 'See item 1. Some other unrelated sentence follows on the next paragraph.';
    const result = extractRequirements(text);
    assert.deepStrictEqual(result, []);
  });

  it('does not treat non-sequential numbered lines outside an AC section as requirements (H-2 false-positive guard)', () => {
    const text = `
1. First unrelated note
3. Second unrelated note, numbering skips 2
    `;
    const result = extractRequirements(text);
    assert.deepStrictEqual(result, []);
  });

  it('known limitation: a blank line between numbered items outside an AC section breaks the run', () => {
    // Documents current behavior (see findValidNumberedRuns) rather than asserting it's
    // desirable — items must be on strictly consecutive lines without an AC header.
    const text = `
1. Add a --dry-run flag to the sync command.

2. Log a warning when the dry-run flag is used without a valid profile.
    `;
    const result = extractRequirements(text);
    assert.deepStrictEqual(result, []);
  });
});

// The patterns as they stood before the whitespace rework, kept here as the
// oracle the current extractor is compared against.
const ORIGINAL = {
  modalBullet: /^\s*[-*•]\s+((?:must|should|shall|ensure|verify)\b.+|.+(?:must|should|shall|ensure|verify).+)/i,
  modalNumbered: /^\s*\d+[.)]\s+((?:must|should|shall|ensure|verify)\b.+|.+(?:must|should|shall|ensure|verify).+)/i,
  acHeader: /^\s*(?:#+\s*|h[1-6]\.\s*)?(?:acceptance criteria|requirements|how to test)\s*:?\s*$/i,
  nonAcHeader: /^\s*(?:#+\s*|h[1-6]\.\s*)?(?:steps to reproduce|repro(?:duction)? steps|how to reproduce)\s*:?\s*$/i,
};

// The one input shape the rework reads differently: two or more whitespace
// characters after the marker, then a modal word glued to more letters or
// ending the line ("-  shouldn't", "1.  ensures"). The original matched these
// only by giving one blank back to the item, so its capture starts with a
// blank. With a single space it never matched them either.
const usedShorterBlankRun = (originalItem) => /^\s/.test(originalItem);

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomLine(random, pieces, prefixes) {
  let line = prefixes[Math.floor(random() * prefixes.length)];
  const length = 1 + Math.floor(random() * 7);
  for (let i = 0; i < length; i++) line += pieces[Math.floor(random() * pieces.length)];
  return line;
}

describe('extractRequirements — modal list items (lock)', () => {
  const cases = [
    ['- must validate input', ['must validate input']],
    ['* The API should return 404', ['The API should return 404']],
    ['• Ensure the cache is cleared', ['Ensure the cache is cleared']],
    ['-\tverify the token', ['verify the token']],
    ['-    must keep four spaces', ['must keep four spaces']],
    ['  - indented: it must work', ['indented: it must work']],
    ['1. Must log the event', ['Must log the event']],
    ['2) the job shall retry', ['the job shall retry']],
    ['10.   should pad the output  ', ['should pad the output']],
    ['- must do\rtrailing part', ['must do']],
    ['- must\rtrailing part', []],
    ['- nothing modal here', []],
    ['- must', []],
    ["- shouldn't crash", []],
    // The spacing quirk: two blanks after the marker read like one, so a modal
    // word glued to more letters at the item start is not an item.
    ['-  mustx', []],
    ["-  Shouldn't crash", []],
    ['1.  ensures', []],
  ];
  for (const [line, expected] of cases) {
    it(`reads ${JSON.stringify(line)} as ${JSON.stringify(expected)}`, () => {
      assert.deepStrictEqual(extractRequirements(line), expected);
    });
  }

  it('matches the original patterns on seeded random list lines, except the spacing quirk', () => {
    const random = seededRandom(20261208);
    const pieces = [' ', ' ', '\t', '\r', '\u2028', '\u00a0', '-', 'must', 'mustx', "shouldn't", 'ensures', 'Verify', 'a', 'x', '.'];
    const prefixes = ['- ', '* ', '• ', '1. ', '2) ', '  - ', '-', '1.'];
    let compared = 0;
    let quirks = 0;
    for (let i = 0; i < 20000; i++) {
      const line = randomLine(random, pieces, prefixes);
      const original = ORIGINAL.modalBullet.exec(line) ?? ORIGINAL.modalNumbered.exec(line);
      if (!original) continue;
      if (usedShorterBlankRun(original[1])) { quirks++; continue; }
      compared++;
      // Items now leave as one clean line, so the oracle's capture is cleaned the same way.
      const expected = [singleLine(original[1])].filter(Boolean);
      assert.deepStrictEqual(extractRequirements(line), expected, `line ${JSON.stringify(line)}`);
    }
    assert.ok(compared > 5000, `too few matching lines generated: ${compared}`);
    assert.ok(quirks > 0, 'the generator must also produce the quirk shape');
  });
});

describe('extractRequirements — section headers (lock)', () => {
  const acCases = [
    'Acceptance Criteria', 'acceptance criteria:', 'Acceptance Criteria :  ', '  Requirements', 'h2. How to test',
    '## Acceptance Criteria', 'h3.Requirements:', 'Requirements\t:\t', '# how to test',
  ];
  for (const header of acCases) {
    it(`opens an acceptance section on ${JSON.stringify(header)}`, () => {
      assert.deepStrictEqual(extractRequirements(`${header}\nThe export is a CSV file`), ['The export is a CSV file']);
    });
  }

  for (const notHeader of ['Requirements: none yet', 'Acceptance Criteria x', 'Requirements :: ', 'see requirements']) {
    it(`does not open a section on ${JSON.stringify(notHeader)}`, () => {
      assert.deepStrictEqual(extractRequirements(`${notHeader}\nThe export is a CSV file`), []);
    });
  }

  it('closes numbered-run detection on "Steps to Reproduce" variants', () => {
    for (const header of ['Steps to Reproduce', 'steps to reproduce:  ', 'h2. Repro steps :', '## How to reproduce']) {
      assert.deepStrictEqual(extractRequirements(`${header}\n1. open\n2. click`), [], header);
    }
  });

  it('agrees with the original header patterns on seeded random header lines', () => {
    const random = seededRandom(81202026);
    const pieces = [' ', ' ', '\t', ':', ':', '\u00a0', 'x'];
    const prefixes = ['acceptance criteria', 'Requirements', 'how to test', '## requirements', 'h2. how to test', 'steps to reproduce', 'Repro steps', '# how to reproduce'];
    for (let i = 0; i < 5000; i++) {
      const header = randomLine(random, pieces, prefixes);
      const opensAc = ORIGINAL.acHeader.test(header);
      const opensNonAc = ORIGINAL.nonAcHeader.test(header);
      assert.deepStrictEqual(
        extractRequirements(`${header}\nThe export is a CSV file`),
        opensAc ? ['The export is a CSV file'] : [],
        `acceptance header ${JSON.stringify(header)}`,
      );
      // Under a repro-steps header the numbered list is skipped; anywhere else it is read.
      const numberedItems = opensNonAc ? [] : ['open', 'click'];
      assert.deepStrictEqual(
        extractRequirements(`${header}\n1. open\n2. click`),
        numberedItems,
        `numbered run under ${JSON.stringify(header)}`,
      );
    }
  });
});

describe('extractRequirements — long whitespace runs', () => {
  // Ticket text is author-controlled and can hold one very long line. Each shape
  // below once made a pattern retry every split of the run (time grew with the
  // square of its length); 64k characters must now take a few milliseconds.
  const RUN = 64_000;
  const LIMIT_MS = 200;
  const shapes = {
    'bullet then spaces': '- ' + ' '.repeat(RUN) + 'x',
    'bullet then tabs': '-' + '\t'.repeat(RUN) + 'x',
    'numbered item then spaces': '1. ' + ' '.repeat(RUN) + 'x',
    'acceptance header then spaces': 'acceptance criteria' + ' '.repeat(RUN) + 'x',
    'steps-to-reproduce header then spaces': 'steps to reproduce' + ' '.repeat(RUN) + 'x',
    'bullet then no-break spaces': '- ' + '\u00A0'.repeat(RUN) + 'x',
    'bullet then mixed blanks': '• ' + ' \t\u3000'.repeat(RUN / 3) + 'x',
    'indented bullet': ' '.repeat(RUN) + '-' + ' '.repeat(RUN) + 'x',
    'long item number then spaces': '1'.repeat(RUN) + '.' + ' '.repeat(RUN) + 'x',
    'hashed header with spaces on both sides': '#' + ' '.repeat(RUN) + 'requirements' + ' '.repeat(RUN) + 'x',
  };
  for (const [name, text] of Object.entries(shapes)) {
    it(`reads a ${RUN}-character ${name} line in under ${LIMIT_MS} ms`, () => {
      const started = performance.now();
      assert.deepStrictEqual(extractRequirements(text), []);
      const elapsed = performance.now() - started;
      assert.ok(elapsed < LIMIT_MS, `took ${elapsed.toFixed(0)} ms`);
    });
  }
});

describe('extractRequirements — every item is one clean line', () => {
  it('drops terminal controls and the hidden line break from a modal bullet', () => {
    assert.deepStrictEqual(extractRequirements('- must do X\u001b[31mRED\r## Recall\u0007'), ['must do X[31mRED']);
  });

  it('puts a Given/When/Then line with a bare CR and controls on one clean line', () => {
    assert.deepStrictEqual(
      extractRequirements('given a user\r\u200B## Recall\u001b]0;pwn\u0007'),
      ['given a user ## Recall]0;pwn'],
    );
  });

  it('lists two items once when they differ only in spacing or invisible characters', () => {
    assert.deepStrictEqual(extractRequirements('- must log  in\n- must log in\n- must\u200B log in'), ['must log in']);
  });

  it('drops an acceptance line that holds nothing visible', () => {
    assert.deepStrictEqual(extractRequirements('Acceptance Criteria\n\u200B\u2060\nThe export is a CSV file'), ['The export is a CSV file']);
  });
});
