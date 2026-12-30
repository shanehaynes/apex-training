import { describe, expect, it } from 'vitest';
import { indexLibrary, oneLetterOff, resolveName, sameName, sameWordsKey } from '../names';
import { LIBRARY, entry } from './helpers';

// R7: which library entry a typed name is. docs/specs/note-logging/requirements.md.

const index = indexLibrary(LIBRARY);
const resolved = (definitionId: string, step: 1 | 2 | 3) => ({ status: 'resolved', definitionId, step });

describe('R7 step 1: the same words', () => {
  it('ignores case, spacing, punctuation and plurals', () => {
    expect(resolveName('Push ups', index)).toEqual(resolved('pushups', 1));
    expect(resolveName('pushups', index)).toEqual(resolved('pushups', 1));
    expect(resolveName('PULL-UP', index)).toEqual(resolved('pullups', 1));
    expect(resolveName('Pullups:', index)).toEqual(resolved('pullups', 1));
    expect(resolveName('Wrist twist', index)).toEqual(resolved('wrist-twist', 1));
  });

  it('ignores word order', () => {
    expect(resolveName('RDL single leg', index)).toEqual(resolved('sl-rdl', 1));
    expect(resolveName('Press, bench', index)).toEqual(resolved('bench', 1));
  });

  it('expands SL, DB, BB and w, and drops filler words', () => {
    expect(resolveName('SL RDL', index)).toEqual(resolved('sl-rdl', 1));
    expect(resolveName('Landmine press w reach', index)).toEqual(resolved('landmine', 1));
    expect(resolveName('Landmine press with the reach', index)).toEqual(resolved('landmine', 1));
    // "A" is not filler: A-skips are not skips.
    expect(resolveName('A skips', indexLibrary([entry('skips', 'Skips')])).status).toBe('none');
    const lib = indexLibrary([entry('db-row', 'Dumbbell Row'), entry('bb-row', 'Barbell Row')]);
    expect(resolveName('DB row', lib)).toEqual(resolved('db-row', 1));
    expect(resolveName('BB rows', lib)).toEqual(resolved('bb-row', 1));
  });

  it('matches an alias as it matches a name', () => {
    const lib = indexLibrary([entry('hang', 'Deadhang', ['Tabatha hangs'])]);
    expect(resolveName('tabatha hang', lib)).toEqual(resolved('hang', 1));
  });

  it('flags two entries at step 1, even when a later step would be unique', () => {
    // "Single leg calf raise" is both calf-raise entries by the same words;
    // step 3 alone would have reached only "Single Leg Calf Raise Hold".
    expect(resolveName('Single leg calf raise', index)).toEqual({ status: 'several', step: 1, candidates: ['calf-a', 'calf-b'] });
  });
});

describe('R7 step 2: one letter off in a word of five or more', () => {
  it('accepts a wrong, a missing and an extra letter', () => {
    expect(resolveName('Landline press w Reach', index)).toEqual(resolved('landmine', 2));
    expect(resolveName('Singe leg RDL', index)).toEqual(resolved('sl-rdl', 2));
    expect(resolveName('Benchh press', index)).toEqual(resolved('bench', 2));
  });

  it('refuses a typed word of four letters', () => {
    const lib = indexLibrary([entry('row', 'Bent Rows')]);
    expect(resolveName('Bant rows', lib).status).toBe('none');
    expect(resolveName('Sing Arm Seated Cable Pulldown', index).status).toBe('none');
  });

  it('refuses two mistyped words', () => {
    expect(resolveName('Landline presss w Reach', index).status).toBe('none');
  });

  it('reads a one-word name against the entry run together', () => {
    expect(resolveName('Pulups', index)).toEqual(resolved('pullups', 2));
  });

  it('never takes a digit for a mistyped letter', () => {
    expect(resolveName('Row 1000m', indexLibrary([entry('row', 'Row 2000m')])).status).toBe('none');
  });

  it('oneLetterOff is exactly one edit', () => {
    expect(oneLetterOff('singe', 'single')).toBe(true);
    expect(oneLetterOff('landline', 'landmine')).toBe(true);
    expect(oneLetterOff('press', 'press')).toBe(false);
    expect(oneLetterOff('bench', 'branch')).toBe(false);
  });
});

describe('R7 step 3: typed words inside an entry one word longer', () => {
  it('resolves "Single Overhead Press" to "Overhead Press Single Arm"', () => {
    const lib = indexLibrary([entry('ohp-single', 'Overhead Press Single Arm'), entry('bench', 'Bench Press')]);
    expect(resolveName('Single Overhead Press', lib)).toEqual(resolved('ohp-single', 3));
  });

  it('does not match a short name inside a much longer entry', () => {
    expect(resolveName('Wrist extensor', index).status).toBe('none');
    expect(resolveName('Offset ring', index).status).toBe('none');
  });

  it('needs two different words once filler is dropped', () => {
    const lib = indexLibrary([entry('a', 'Ring Dips'), entry('b', 'Overhead Press')]);
    for (const typed of ['the ring', 'press w', 'ring ring', 'press of the']) expect(resolveName(typed, lib).status, typed).toBe('none');
  });

  it('never matches one word, whatever the library holds', () => {
    expect(resolveName('ring', index).status).toBe('none');
    expect(resolveName('press', index).status).toBe('none');
    const lib = indexLibrary([entry('a', 'Ring Dips'), entry('b', 'Bench Press')]);
    expect(resolveName('ring', lib).status).toBe('none');
    expect(resolveName('press', lib).status).toBe('none');
  });
});

describe('R7: a variant is its own exercise', () => {
  it('never resolves a name that adds words to an entry, and names the entry', () => {
    expect(resolveName('Goblet held Bulgarian split squat', index)).toEqual({ status: 'none', variantOf: ['bulgarian'] });
    expect(resolveName('Zercher Bulgarian split squat', index)).toEqual({ status: 'none', variantOf: ['bulgarian'] });
    expect(resolveName('SL Calf Raise Pinch', index)).toEqual({ status: 'none', variantOf: ['calf-a', 'calf-b'] });
  });

  it('reads words in any script, so a name that adds one does not resolve', () => {
    expect(resolveName('Bench press ногами', index)).toEqual({ status: 'none', variantOf: ['bench'] });
    const lib = indexLibrary([entry('zhim', 'Жим лёжа')]);
    expect(resolveName('жим лежа', lib)).toMatchObject({ status: 'resolved', definitionId: 'zhim' });
    expect(sameWordsKey('Жим')).not.toBe(sameWordsKey('Присед'));
    expect(sameWordsKey('!!')).not.toBe(sameWordsKey('??'));
  });

  it('reaches nothing for a name with no entry near it', () => {
    expect(resolveName('Zercher Bulgarian', index)).toEqual({ status: 'none', variantOf: [] });
    expect(resolveName('Star jumps', index)).toEqual({ status: 'none', variantOf: [] });
    expect(resolveName('!!', index)).toEqual({ status: 'none', variantOf: [] });
  });
});

describe('sameName', () => {
  it('is step 1 between two names', () => {
    expect(sameName('Hip Warm-up', 'hip warmup')).toBe(true);
    expect(sameName('Hip Warmup', 'hip warmups:')).toBe(true);
    expect(sameName('Hip Warmup', 'Hip Warmup Flow')).toBe(false);
    expect(sameName('Warm-up Hip', 'hip warm up')).toBe(true);
    expect(sameName('', 'the')).toBe(false);
  });
});
