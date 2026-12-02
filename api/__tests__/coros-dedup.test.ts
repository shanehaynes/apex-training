import { describe, it, expect } from 'vitest';
import { classifyCoros } from '../_lib/providers/sync';
import type { ProviderActivity } from '../_lib/providers/coros/client';

// classifyCoros: a COROS recording of a workout the athlete also tracked in
// Apex is set aside, by Apple's tracker rule (apple-dedup.test.ts). Which
// sessions count (the tracker's, never an import's) is loadDedupContext's
// job and is proven against the local stack (integration/provider-sync).

const NOW = Date.parse('2026-11-30T18:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;

type Ctx = Parameters<typeof classifyCoros>[1];

function ctx(over: Partial<Ctx> = {}): Ctx {
  return {
    provider: 'coros', activities: [], occurrences: [], completedKeys: new Set(), ledgerActivityIds: new Set(),
    ledgerFilledKeys: new Set(), windowStartIso: '', sessions: [], otherProviderActivities: [], ...over,
  } as Ctx;
}

function activity(startMs: number, durationMin: number, over: Partial<ProviderActivity> = {}): ProviderActivity {
  return {
    provider: 'coros', activityId: 'c1', sport: 402, startUtc: new Date(startMs).toISOString(),
    durationSec: durationMin * 60, summaryExtras: {}, ...over,
  };
}

describe('classifyCoros', () => {
  it('imports an activity no tracker session accounts for', () => {
    const elsewhere = { start: NOW - 6 * HOUR, end: NOW - 5 * HOUR };
    expect(classifyCoros(activity(NOW - 2 * HOUR, 45), ctx({ sessions: [elsewhere] }), NOW)).toBeNull();
  });

  it('a ledgered activity is already imported', () => {
    expect(classifyCoros(activity(NOW - HOUR, 30), ctx({ ledgerActivityIds: new Set(['c1']) }), NOW)).toBe('already-imported');
  });

  it('a recording beside a finished tracker session is a duplicate', () => {
    const lift = { start: NOW - 3 * HOUR, end: NOW - 2 * HOUR };
    expect(classifyCoros(activity(NOW - 3 * HOUR + 2 * MIN, 55), ctx({ sessions: [lift] }), NOW)).toBe('duplicate');
  });

  it('a recording that merely touches a session, or a zero-length tap, is not', () => {
    const lift = { start: NOW - 3 * HOUR, end: NOW - 2 * HOUR };
    expect(classifyCoros(activity(NOW - 2 * HOUR - MIN, 30), ctx({ sessions: [lift] }), NOW)).toBeNull();
    const tap = { start: NOW - HOUR, end: NOW - HOUR };
    expect(classifyCoros(activity(NOW - 2 * HOUR, 120), ctx({ sessions: [tap] }), NOW)).toBeNull();
  });

  it('a recording beside an open session is in progress, until the session is abandoned', () => {
    const open = { start: NOW - 20 * MIN, end: null };
    expect(classifyCoros(activity(NOW - 15 * MIN, 10), ctx({ sessions: [open] }), NOW)).toBe('in-progress');
    const abandoned = { start: NOW - 30 * HOUR, end: null };
    expect(classifyCoros(activity(NOW - 28 * HOUR, 60), ctx({ sessions: [abandoned] }), NOW)).toBeNull();
  });

  it('the session an earlier, interrupted import of this activity wrote is not a duplicate of it', () => {
    // writeActivityRecords stamps the session with the activity's own start
    // and writes the ledger row last; a crash between leaves this.
    const own = { start: NOW - 3 * HOUR, end: NOW - 3 * HOUR + 45 * MIN };
    expect(classifyCoros(activity(NOW - 3 * HOUR, 45), ctx({ sessions: [own] }), NOW)).toBeNull();
  });

  it('a tracked session that only starts on the same second is still a duplicate', () => {
    // Session times edited to the watch's start (07:02:00), ended elsewhere.
    const edited = { start: NOW - 3 * HOUR, end: NOW - 3 * HOUR + 50 * MIN };
    expect(classifyCoros(activity(NOW - 3 * HOUR, 45), ctx({ sessions: [edited] }), NOW)).toBe('duplicate');
  });

  it("Apple's other rules stay Apple's: another provider's copy does not skip a COROS activity", () => {
    const appleCopy = [{ start: NOW - 3 * HOUR, durationSec: 45 * 60 }];
    expect(classifyCoros(activity(NOW - 3 * HOUR, 45), ctx({ otherProviderActivities: appleCopy }), NOW)).toBeNull();
  });
});
