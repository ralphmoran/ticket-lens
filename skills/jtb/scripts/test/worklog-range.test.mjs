import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseRange, localDay, weekStartDay, todayDay, inclusiveDays, shiftDay } from '../lib/worklog-range.mjs';

describe('parseRange', () => {
  it('accepts no range at all', () => {
    assert.deepEqual(parseRange({}), { range: {} });
  });

  it('turns a from/to pair into local start-of-day and end-of-day epoch milliseconds', () => {
    const { range } = parseRange({ from: '2026-12-01', to: '2026-12-07' });
    assert.equal(range.fromDay, '2026-12-01');
    assert.equal(range.toDay, '2026-12-07');
    assert.equal(range.startedAfter, new Date(2026, 11, 1, 0, 0, 0, 0).getTime());
    assert.equal(range.startedBefore, new Date(2026, 11, 7, 23, 59, 59, 999).getTime());
  });

  it('lets from or to stand alone', () => {
    assert.equal(parseRange({ from: '2026-12-01' }).range.startedBefore, undefined);
    assert.equal(parseRange({ to: '2026-12-01' }).range.startedAfter, undefined);
  });

  it('accepts a single day (from equals to)', () => {
    assert.ok(parseRange({ from: '2026-12-01', to: '2026-12-01' }).range);
  });

  for (const bad of ['2026-13-01', '2026-02-30', '12/01/2026', '2026-1-1', 'yesterday', '', '2026-12-01T00:00', '٢٠٢٦-١٢-٠١']) {
    it(`refuses ${JSON.stringify(bad)} with a message naming the expected form`, () => {
      const { error } = parseRange({ from: bad });
      assert.match(error, /YYYY-MM-DD/);
    });
  }

  it('refuses a from after the to', () => {
    assert.match(parseRange({ from: '2026-12-08', to: '2026-12-01' }).error, /before|after|earlier/i);
  });

  it('puts hostile text in the error on one clean line', () => {
    const { error } = parseRange({ to: 'x\n## Forged\u001b[2J' });
    assert.ok(!/\n|\u001b/.test(error));
  });
});

describe('localDay', () => {
  it('is the machine-local calendar day of an instant', () => {
    const iso = '2026-12-07T12:00:00.000+0000';
    const d = new Date(iso);
    const expected = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    assert.equal(localDay(iso), expected);
  });

  it('reads Jira\'s +0000 offset form', () => {
    assert.notEqual(localDay('2026-12-07T12:00:00.000+0000'), 'unknown');
  });

  it('is "unknown" for null or garbage', () => {
    assert.equal(localDay(null), 'unknown');
    assert.equal(localDay('nope'), 'unknown');
  });
});

describe('weekStartDay / todayDay / shiftDay / inclusiveDays', () => {
  it('finds the Monday of the week containing a Wednesday', () => {
    assert.equal(weekStartDay(new Date(2026, 11, 9, 15, 0)), '2026-12-07');
  });

  it('a Sunday belongs to the week that started the Monday before', () => {
    assert.equal(weekStartDay(new Date(2026, 11, 13, 9, 0)), '2026-12-07');
  });

  it('a Monday is its own week start', () => {
    assert.equal(weekStartDay(new Date(2026, 11, 7, 0, 0)), '2026-12-07');
  });

  it('todayDay is the local date', () => {
    assert.equal(todayDay(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
  });

  it('shiftDay moves across a month and year edge', () => {
    assert.equal(shiftDay('2026-12-31', 1), '2027-01-01');
    assert.equal(shiftDay('2026-03-01', -1), '2026-02-28');
  });

  it('inclusiveDays counts both ends', () => {
    assert.equal(inclusiveDays('2026-12-01', '2026-12-01'), 1);
    assert.equal(inclusiveDays('2026-12-01', '2026-12-31'), 31);
  });
});
