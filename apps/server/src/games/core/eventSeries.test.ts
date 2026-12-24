import { describe, expect, it } from 'vitest';
import {
  applyEventSeriesCommand, createEventSeries, parseEventSeriesState, EventSeriesError,
  type EventSeriesOrderMode, type EventSeriesState,
} from './eventSeries.js';

const codeOf = (fn: () => unknown): string | undefined => {
  try { fn(); } catch (error) { return error instanceof EventSeriesError ? error.code : `OTHER:${String(error)}`; }
  return undefined;
};
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const add = (state: EventSeriesState, eventGameId: string, gameSlug: string): EventSeriesState =>
  applyEventSeriesCommand(state, { type: 'ADD_GAME', eventSeriesId: state.eventSeriesId, expectedVersion: state.eventStateVersion, eventGameId, gameSlug });

/** E0 from the design: ev-1, version 1, then g1/g2/g3 added → version 4. */
const e0 = (orderMode: EventSeriesOrderMode = 'FIXED_ORDER'): EventSeriesState => {
  let state = createEventSeries({ eventSeriesId: 'ev-1', orderMode });
  state = add(state, 'g1', 'wissensduell');
  state = add(state, 'g2', 'jeopardy');
  return add(state, 'g3', 'wer-ist-das');
};
const ids = (state: EventSeriesState) => state.games.map(game => game.eventGameId);
const reorder = (state: EventSeriesState, orderedGameIds: unknown, extra: Record<string, unknown> = {}) =>
  applyEventSeriesCommand(state, { type: 'REORDER_GAMES', eventSeriesId: state.eventSeriesId, expectedVersion: state.eventStateVersion, orderedGameIds, ...extra });

/** A refused call must leave the input state byte-identical. */
function expectRefused(state: unknown, command: unknown, code: string): void {
  const before = JSON.stringify(state);
  expect(codeOf(() => applyEventSeriesCommand(state, command))).toBe(code);
  expect(JSON.stringify(state)).toBe(before);
}

describe('createEventSeries', () => {
  it('creates SETUP at version 1 with an empty programme, for both order modes', () => {
    for (const orderMode of ['FIXED_ORDER', 'FLEXIBLE_ORDER'] as const) {
      expect(createEventSeries({ eventSeriesId: 'ev-1', orderMode })).toEqual({
        kind: 'EVENT_SERIES', schemaVersion: 1, eventSeriesId: 'ev-1', eventStateVersion: 1, phase: 'SETUP', orderMode, config: null, games: [],
      });
    }
  });
  it('has no default order mode and rejects wrong or extra fields', () => {
    for (const raw of [
      { eventSeriesId: 'ev-1' }, { eventSeriesId: 'ev-1', orderMode: null }, { eventSeriesId: 'ev-1', orderMode: 'RANDOM' },
      { eventSeriesId: '', orderMode: 'FIXED_ORDER' }, { eventSeriesId: 'a b', orderMode: 'FIXED_ORDER' }, { orderMode: 'FIXED_ORDER' },
      { eventSeriesId: 'ev-1', orderMode: 'FIXED_ORDER', games: [] }, null, 'x', [],
    ]) expect(codeOf(() => createEventSeries(raw))).toBe('EVENT_SERIES_COMMAND_INVALID');
  });
});

describe('ADD_GAME', () => {
  it('appends SCHEDULED entries with explicit null fields and raises the version exactly once each', () => {
    const state = e0();
    expect(state.eventStateVersion).toBe(4);
    expect(state.games).toEqual([
      { eventGameId: 'g1', gameSlug: 'wissensduell', state: 'SCHEDULED', playOrder: null, run: null, outcome: null, result: null },
      { eventGameId: 'g2', gameSlug: 'jeopardy', state: 'SCHEDULED', playOrder: null, run: null, outcome: null, result: null },
      { eventGameId: 'g3', gameSlug: 'wer-ist-das', state: 'SCHEDULED', playOrder: null, run: null, outcome: null, result: null },
    ]);
    expect(state.config).toBeNull();
    expect(state.phase).toBe('SETUP');
  });
  it('does not mutate the input state on success', () => {
    const input = e0();
    const before = JSON.stringify(input);
    const next = add(input, 'g4', 'jeopardy');
    expect(JSON.stringify(input)).toBe(before);
    expect(next).not.toBe(input);
    expect(next.games).not.toBe(input.games);
    expect(next.eventStateVersion).toBe(5);
  });
  it('allows the same slug several times under different ids', () => {
    expect(ids(add(add(e0(), 'x1', 'jeopardy'), 'x2', 'jeopardy'))).toEqual(['g1', 'g2', 'g3', 'x1', 'x2']);
  });
  it('rejects a duplicate id, unknown / legacy / empty slugs and wrong or extra fields without change', () => {
    const state = e0();
    const cmd = (extra: Record<string, unknown>) => ({ type: 'ADD_GAME', eventSeriesId: 'ev-1', expectedVersion: 4, eventGameId: 'g9', gameSlug: 'jeopardy', ...extra });
    expectRefused(state, cmd({ eventGameId: 'g2' }), 'EVENT_SERIES_GAME_DUPLICATE');
    for (const gameSlug of ['unbekannt', 'geo', 'weristdas', '', 'JEOPARDY', null, 5]) expectRefused(state, cmd({ gameSlug }), 'EVENT_SERIES_COMMAND_INVALID');
    expectRefused(state, cmd({ eventGameId: '' }), 'EVENT_SERIES_COMMAND_INVALID');
    expectRefused(state, cmd({ run: null }), 'EVENT_SERIES_COMMAND_INVALID');
    const missing = { type: 'ADD_GAME', eventSeriesId: 'ev-1', expectedVersion: 4, eventGameId: 'g9' };
    expectRefused(state, missing, 'EVENT_SERIES_COMMAND_INVALID');
  });
});

describe('REMOVE_GAME', () => {
  it('removes a SCHEDULED entry, keeps the others in order and raises the version once', () => {
    const state = e0();
    const next = applyEventSeriesCommand(state, { type: 'REMOVE_GAME', eventSeriesId: 'ev-1', expectedVersion: 4, eventGameId: 'g2' });
    expect(ids(next)).toEqual(['g1', 'g3']);
    expect(next.eventStateVersion).toBe(5);
    expect(ids(state)).toEqual(['g1', 'g2', 'g3']);
  });
  it('allows removing the last entry (empty programme is valid) and re-adding the same id afterwards', () => {
    let state = createEventSeries({ eventSeriesId: 'ev-1', orderMode: 'FLEXIBLE_ORDER' });
    state = add(state, 'g1', 'wissensduell');
    state = applyEventSeriesCommand(state, { type: 'REMOVE_GAME', eventSeriesId: 'ev-1', expectedVersion: 2, eventGameId: 'g1' });
    expect(state.games).toEqual([]);
    expect(ids(add(state, 'g1', 'jeopardy'))).toEqual(['g1']);
  });
  it('rejects an unknown id and wrong or extra fields without change', () => {
    const state = e0();
    const cmd = (extra: Record<string, unknown>) => ({ type: 'REMOVE_GAME', eventSeriesId: 'ev-1', expectedVersion: 4, eventGameId: 'g1', ...extra });
    expectRefused(state, cmd({ eventGameId: 'nope' }), 'EVENT_SERIES_GAME_UNKNOWN');
    expectRefused(state, cmd({ eventGameId: 7 }), 'EVENT_SERIES_COMMAND_INVALID');
    expectRefused(state, cmd({ gameSlug: 'jeopardy' }), 'EVENT_SERIES_COMMAND_INVALID');
  });
});

describe('REORDER_GAMES', () => {
  it('accepts exactly one permutation of the scheduled ids, in both order modes', () => {
    for (const mode of ['FIXED_ORDER', 'FLEXIBLE_ORDER'] as const) {
      const state = e0(mode);
      const next = reorder(state, ['g3', 'g1', 'g2']);
      expect(ids(next)).toEqual(['g3', 'g1', 'g2']);
      expect(next.eventStateVersion).toBe(5);
      expect(next.orderMode).toBe(mode);
      expect(next.games.find(game => game.eventGameId === 'g3')).toEqual(state.games[2]);
      expect(ids(state)).toEqual(['g1', 'g2', 'g3']);
    }
  });
  it('treats the identity permutation and the empty programme as valid (version still +1)', () => {
    expect(reorder(e0(), ['g1', 'g2', 'g3']).eventStateVersion).toBe(5);
    const empty = createEventSeries({ eventSeriesId: 'ev-1', orderMode: 'FIXED_ORDER' });
    expect(reorder(empty, []).eventStateVersion).toBe(2);
  });
  it('rejects incomplete, extra, duplicated and unknown ids without change', () => {
    const state = e0();
    for (const list of [['g1', 'g2'], ['g1', 'g2', 'g3', 'g4'], ['g1', 'g1', 'g2'], ['g1', 'g2', 'g2'], ['g1', 'g2', 'zz'], []]) {
      expectRefused(state, { type: 'REORDER_GAMES', eventSeriesId: 'ev-1', expectedVersion: 4, orderedGameIds: list }, 'EVENT_SERIES_ORDER_INVALID');
    }
  });
  it('rejects a malformed list or extra fields as an invalid command', () => {
    const state = e0();
    for (const list of ['g1', null, undefined, [1, 2, 3], [['g1'], 'g2', 'g3'], { length: 3 }]) {
      expectRefused(state, { type: 'REORDER_GAMES', eventSeriesId: 'ev-1', expectedVersion: 4, orderedGameIds: list }, 'EVENT_SERIES_COMMAND_INVALID');
    }
    expectRefused(state, { type: 'REORDER_GAMES', eventSeriesId: 'ev-1', expectedVersion: 4, orderedGameIds: ['g1', 'g2', 'g3'], extra: 1 }, 'EVENT_SERIES_COMMAND_INVALID');
  });
});

describe('scope, version and command form', () => {
  const valid = { type: 'ADD_GAME', eventSeriesId: 'ev-1', expectedVersion: 4, eventGameId: 'g9', gameSlug: 'jeopardy' };
  it('rejects a foreign event id even with a matching version', () => {
    expectRefused(e0(), { ...valid, eventSeriesId: 'ev-2' }, 'EVENT_SERIES_SCOPE_MISMATCH');
  });
  it('rejects a stale expectedVersion, higher or lower', () => {
    for (const expectedVersion of [3, 5, 1, 99]) expectRefused(e0(), { ...valid, expectedVersion }, 'EVENT_SERIES_VERSION_STALE');
  });
  it('rejects a command replayed after it was applied', () => {
    const state = e0();
    const next = applyEventSeriesCommand(state, valid);
    expectRefused(next, valid, 'EVENT_SERIES_VERSION_STALE');
  });
  it('rejects unknown command types and malformed commands', () => {
    const state = e0();
    for (const command of [
      { ...valid, type: 'START_EVENT' }, { ...valid, type: 'PREPARE_GAME' }, { ...valid, type: 'SKIP_GAME' }, { ...valid, type: undefined },
      { ...valid, expectedVersion: '4' }, { ...valid, expectedVersion: 0 }, { ...valid, expectedVersion: 4.5 }, { ...valid, expectedVersion: Number.NaN },
      { ...valid, expectedVersion: Number.MAX_SAFE_INTEGER + 1 }, { ...valid, eventSeriesId: undefined }, null, 'ADD_GAME', [], 42,
    ]) expectRefused(state, command, 'EVENT_SERIES_COMMAND_INVALID');
  });
  it('checks the stored state before the command', () => {
    const broken = { ...e0(), phase: 'ACTIVE' };
    expect(codeOf(() => applyEventSeriesCommand(broken, null))).toBe('EVENT_SERIES_STATE_INVALID');
  });
  it('reports a safe-integer overflow without change and still allows the last safe version to be loaded', () => {
    const top = { ...e0(), eventStateVersion: Number.MAX_SAFE_INTEGER };
    expect(parseEventSeriesState(top).eventStateVersion).toBe(Number.MAX_SAFE_INTEGER);
    expectRefused(top, { ...valid, expectedVersion: Number.MAX_SAFE_INTEGER }, 'EVENT_SERIES_VERSION_EXHAUSTED');
    expectRefused(top, { type: 'REMOVE_GAME', eventSeriesId: 'ev-1', expectedVersion: Number.MAX_SAFE_INTEGER, eventGameId: 'g1' }, 'EVENT_SERIES_VERSION_EXHAUSTED');
    expectRefused(top, { type: 'REORDER_GAMES', eventSeriesId: 'ev-1', expectedVersion: Number.MAX_SAFE_INTEGER, orderedGameIds: ['g1', 'g2', 'g3'] }, 'EVENT_SERIES_VERSION_EXHAUSTED');
    // an entry check still comes before the free version step
    expectRefused(top, { ...valid, expectedVersion: Number.MAX_SAFE_INTEGER, eventGameId: 'g1' }, 'EVENT_SERIES_GAME_DUPLICATE');
  });
  it('carries no input values in an error', () => {
    const error = (() => { try { applyEventSeriesCommand(e0(), { ...valid, eventSeriesId: 'geheim-ev' }); } catch (e) { return e as Error; } return null; })();
    expect(error?.message).toBe('EVENT_SERIES_SCOPE_MISMATCH');
    expect(JSON.stringify(error)).not.toContain('geheim');
  });
});

describe('strict loading (parseEventSeriesState)', () => {
  const good = () => clone(e0());
  it('accepts a valid state, an empty programme and returns an independent copy', () => {
    const raw = good();
    const parsed = parseEventSeriesState(raw);
    expect(parsed).toEqual(raw);
    expect(parsed).not.toBe(raw);
    expect(parsed.games[0]).not.toBe(raw.games[0]);
    expect(parseEventSeriesState({ ...good(), games: [] }).games).toEqual([]);
  });
  const mutate = (fn: (state: Record<string, any>) => void) => { const state = good() as Record<string, any>; fn(state); return state; };
  it('rejects damaged states as a whole with STATE_INVALID', () => {
    const damaged: Record<string, unknown> = {
      'config object': mutate(s => { s.config = { schemaVersion: 1, orderMode: 'FIXED_ORDER' }; }),
      'config missing': mutate(s => { delete s.config; }),
      'phase ACTIVE': mutate(s => { s.phase = 'ACTIVE'; }),
      'phase INTERMISSION': mutate(s => { s.phase = 'INTERMISSION'; }),
      'phase FINALIZED': mutate(s => { s.phase = 'FINALIZED'; }),
      'unknown schemaVersion': mutate(s => { s.schemaVersion = 2; }),
      'wrong kind': mutate(s => { s.kind = 'BOARD'; }),
      'extra field': mutate(s => { s.extra = 1; }),
      'missing orderMode': mutate(s => { delete s.orderMode; }),
      'null orderMode': mutate(s => { s.orderMode = null; }),
      'unknown orderMode': mutate(s => { s.orderMode = 'RANDOM'; }),
      'version 0': mutate(s => { s.eventStateVersion = 0; }),
      'version fraction': mutate(s => { s.eventStateVersion = 1.5; }),
      'version string': mutate(s => { s.eventStateVersion = '4'; }),
      'version unsafe': mutate(s => { s.eventStateVersion = Number.MAX_SAFE_INTEGER + 1; }),
      'bad event id': mutate(s => { s.eventSeriesId = ''; }),
      'games not array': mutate(s => { s.games = {}; }),
      'duplicate game id': mutate(s => { s.games[1].eventGameId = 'g1'; }),
      'game state ACTIVE': mutate(s => { s.games[0].state = 'ACTIVE'; }),
      'game state SETUP': mutate(s => { s.games[0].state = 'SETUP'; }),
      'game state CLOSED': mutate(s => { s.games[0].state = 'CLOSED'; }),
      'game run set': mutate(s => { s.games[0].run = { roomId: 'r', runIndex: 1, engineVersion: 1 }; }),
      'game playOrder set': mutate(s => { s.games[0].playOrder = 1; }),
      'game outcome set': mutate(s => { s.games[0].outcome = 'COMPLETED'; }),
      'game result set': mutate(s => { s.games[0].result = { resultId: 'r', resultRevision: 1 }; }),
      'game run missing': mutate(s => { delete s.games[0].run; }),
      'game result missing': mutate(s => { delete s.games[0].result; }),
      'game outcome undefined': mutate(s => { s.games[0].outcome = undefined; }),
      'game extra field': mutate(s => { s.games[0].extra = true; }),
      'game unknown slug': mutate(s => { s.games[0].gameSlug = 'unbekannt'; }),
      'game legacy slug': mutate(s => { s.games[0].gameSlug = 'weristdas'; }),
      'game bad id': mutate(s => { s.games[0].eventGameId = 'a b'; }),
      'game null': mutate(s => { s.games[0] = null; }),
    };
    for (const [name, raw] of Object.entries(damaged)) expect([name, codeOf(() => parseEventSeriesState(raw))]).toEqual([name, 'EVENT_SERIES_STATE_INVALID']);
    for (const raw of [null, undefined, 'x', 1, [], {}]) expect(codeOf(() => parseEventSeriesState(raw))).toBe('EVENT_SERIES_STATE_INVALID');
  });
  it('never repairs: a damaged state also blocks every command', () => {
    const state = mutate(s => { s.games[1].eventGameId = 'g1'; });
    expectRefused(state, { type: 'REMOVE_GAME', eventSeriesId: 'ev-1', expectedVersion: 4, eventGameId: 'g1' }, 'EVENT_SERIES_STATE_INVALID');
  });
});

describe('JSON roundtrip and independent events', () => {
  it('continues identically after serialising and loading the state between steps', () => {
    for (const mode of ['FIXED_ORDER', 'FLEXIBLE_ORDER'] as const) {
      const direct = reorder(add(e0(mode), 'g4', 'jeopardy'), ['g4', 'g3', 'g2', 'g1']);
      const stored = clone(add(clone(e0(mode)), 'g4', 'jeopardy'));
      const resumed = reorder(parseEventSeriesState(stored), ['g4', 'g3', 'g2', 'g1']);
      expect(resumed).toEqual(direct);
      expect(clone(resumed)).toEqual(resumed);
    }
  });
  it('keeps events independent: separate versions, ids and programmes, foreign commands refused', () => {
    const a = e0('FIXED_ORDER');
    const b = createEventSeries({ eventSeriesId: 'ev-2', orderMode: 'FLEXIBLE_ORDER' });
    const b2 = add(b, 'g1', 'jeopardy'); // same eventGameId in another event is fine
    const a2 = reorder(a, ['g2', 'g1', 'g3']);
    expect([a.eventStateVersion, b.eventStateVersion, b2.eventStateVersion, a2.eventStateVersion]).toEqual([4, 1, 2, 5]);
    expect(ids(a2)).toEqual(['g2', 'g1', 'g3']);
    expect(ids(b2)).toEqual(['g1']);
    expect(b2.orderMode).toBe('FLEXIBLE_ORDER');
    expectRefused(b2, { type: 'ADD_GAME', eventSeriesId: 'ev-1', expectedVersion: 2, eventGameId: 'g5', gameSlug: 'jeopardy' }, 'EVENT_SERIES_SCOPE_MISMATCH');
  });
  it('raises the version by exactly one over a mixed command sequence', () => {
    let state = createEventSeries({ eventSeriesId: 'ev-1', orderMode: 'FLEXIBLE_ORDER' });
    const steps: Array<(s: EventSeriesState) => EventSeriesState> = [
      s => add(s, 'a', 'wissensduell'), s => add(s, 'b', 'jeopardy'), s => reorder(s, ['b', 'a']),
      s => applyEventSeriesCommand(s, { type: 'REMOVE_GAME', eventSeriesId: 'ev-1', expectedVersion: s.eventStateVersion, eventGameId: 'b' }),
      s => add(s, 'c', 'wer-ist-das'),
    ];
    steps.forEach((step, index) => { state = step(state); expect(state.eventStateVersion).toBe(index + 2); expect(parseEventSeriesState(state)).toEqual(state); });
    expect(ids(state)).toEqual(['a', 'c']);
  });
});
