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
      { ...valid, type: 'BIND_RUN' }, { ...valid, type: 'CLOSE_GAME' },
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

// ── N12B2 ────────────────────────────────────────────────────

type Cmd = Record<string, unknown>;
const cmd = (state: EventSeriesState, type: string, extra: Cmd = {}): Cmd => ({ type, eventSeriesId: state.eventSeriesId, expectedVersion: state.eventStateVersion, ...extra });
const run = (state: EventSeriesState, type: string, extra: Cmd = {}): EventSeriesState => applyEventSeriesCommand(state, cmd(state, type, extra));
const start = (state: EventSeriesState) => run(state, 'START_EVENT');
const prepare = (state: EventSeriesState, eventGameId: string) => run(state, 'PREPARE_GAME', { eventGameId });
const cancel = (state: EventSeriesState, eventGameId: string) => run(state, 'CANCEL_PREPARATION', { eventGameId });
const skip = (state: EventSeriesState, eventGameId: string) => run(state, 'SKIP_GAME', { eventGameId });
const states = (state: EventSeriesState) => state.games.map(game => `${game.eventGameId}:${game.state}`);

describe('START_EVENT', () => {
  it('freezes the config, moves to ACTIVE and raises the version once (both modes)', () => {
    for (const mode of ['FIXED_ORDER', 'FLEXIBLE_ORDER'] as const) {
      const state = e0(mode);
      const started = start(state);
      expect(started.phase).toBe('ACTIVE');
      expect(started.config).toEqual({ schemaVersion: 1, orderMode: mode });
      expect(started.eventStateVersion).toBe(5);
      expect(started.games).toEqual(state.games);
      expect(state.phase).toBe('SETUP');
      expect(state.config).toBeNull();
    }
  });
  it('is possible with an empty programme and allows ADD_GAME afterwards', () => {
    const started = start(createEventSeries({ eventSeriesId: 'ev-1', orderMode: 'FLEXIBLE_ORDER' }));
    expect(started.eventStateVersion).toBe(2);
    const added = add(started, 'g1', 'jeopardy');
    expect(states(added)).toEqual(['g1:SCHEDULED']);
    expect(states(prepare(added, 'g1'))).toEqual(['g1:SETUP']);
  });
  it('refuses a second start and extra fields without change', () => {
    const started = start(e0());
    expectRefused(started, cmd(started, 'START_EVENT'), 'EVENT_SERIES_PHASE_INVALID');
    const state = e0();
    expectRefused(state, cmd(state, 'START_EVENT', { eventGameId: 'g1' }), 'EVENT_SERIES_COMMAND_INVALID');
    expectRefused(state, { ...cmd(state, 'START_EVENT'), expectedVersion: 3 }, 'EVENT_SERIES_VERSION_STALE');
    expectRefused(state, { ...cmd(state, 'START_EVENT'), eventSeriesId: 'ev-2' }, 'EVENT_SERIES_SCOPE_MISMATCH');
  });
});

describe('PREPARE_GAME and CANCEL_PREPARATION', () => {
  it('FIXED_ORDER only prepares the next SCHEDULED entry', () => {
    const started = start(e0('FIXED_ORDER'));
    expectRefused(started, cmd(started, 'PREPARE_GAME', { eventGameId: 'g2' }), 'EVENT_SERIES_ORDER_INVALID');
    expectRefused(started, cmd(started, 'PREPARE_GAME', { eventGameId: 'g3' }), 'EVENT_SERIES_ORDER_INVALID');
    const prepared = prepare(started, 'g1');
    expect(states(prepared)).toEqual(['g1:SETUP', 'g2:SCHEDULED', 'g3:SCHEDULED']);
    expect(prepared.phase).toBe('ACTIVE');
    expect(prepared.eventStateVersion).toBe(6);
  });
  it('FIXED_ORDER next entry skips closed entries', () => {
    const skipped = skip(start(e0('FIXED_ORDER')), 'g1');
    expectRefused(skipped, cmd(skipped, 'PREPARE_GAME', { eventGameId: 'g3' }), 'EVENT_SERIES_ORDER_INVALID');
    expect(states(prepare(skipped, 'g2'))).toEqual(['g1:CLOSED', 'g2:SETUP', 'g3:SCHEDULED']);
  });
  it('FLEXIBLE_ORDER allows any planned entry and keeps the list order', () => {
    const prepared = prepare(start(e0('FLEXIBLE_ORDER')), 'g3');
    expect(states(prepared)).toEqual(['g1:SCHEDULED', 'g2:SCHEDULED', 'g3:SETUP']);
  });
  it('allows at most one current entry', () => {
    for (const mode of ['FIXED_ORDER', 'FLEXIBLE_ORDER'] as const) {
      const prepared = prepare(start(e0(mode)), 'g1');
      expectRefused(prepared, cmd(prepared, 'PREPARE_GAME', { eventGameId: 'g1' }), 'EVENT_SERIES_GAME_LOCKED');
      expectRefused(prepared, cmd(prepared, 'PREPARE_GAME', { eventGameId: 'g2' }), 'EVENT_SERIES_PHASE_INVALID');
    }
  });
  it('refuses wrong phase, unknown id and wrong shape', () => {
    const state = e0('FLEXIBLE_ORDER');
    expectRefused(state, cmd(state, 'PREPARE_GAME', { eventGameId: 'g1' }), 'EVENT_SERIES_PHASE_INVALID');
    const started = start(state);
    expectRefused(started, cmd(started, 'PREPARE_GAME', { eventGameId: 'zz' }), 'EVENT_SERIES_GAME_UNKNOWN');
    expectRefused(started, cmd(started, 'PREPARE_GAME'), 'EVENT_SERIES_COMMAND_INVALID');
    expectRefused(started, cmd(started, 'PREPARE_GAME', { eventGameId: 'g1', gameSlug: 'jeopardy' }), 'EVENT_SERIES_COMMAND_INVALID');
    expectRefused(started, { ...cmd(started, 'PREPARE_GAME', { eventGameId: 'g1' }), expectedVersion: 4 }, 'EVENT_SERIES_VERSION_STALE');
    expectRefused(started, { ...cmd(started, 'PREPARE_GAME', { eventGameId: 'g1' }), eventSeriesId: 'ev-2' }, 'EVENT_SERIES_SCOPE_MISMATCH');
  });
  it('refuses to prepare a skipped entry', () => {
    const skipped = skip(start(e0('FLEXIBLE_ORDER')), 'g1');
    expectRefused(skipped, cmd(skipped, 'PREPARE_GAME', { eventGameId: 'g1' }), 'EVENT_SERIES_GAME_LOCKED');
  });
  it('CANCEL_PREPARATION resets the entry and stays in ACTIVE (INTERMISSION not reachable)', () => {
    const prepared = prepare(start(e0('FIXED_ORDER')), 'g1');
    const cancelled = cancel(prepared, 'g1');
    expect(states(cancelled)).toEqual(['g1:SCHEDULED', 'g2:SCHEDULED', 'g3:SCHEDULED']);
    expect(cancelled.phase).toBe('ACTIVE');
    expect(cancelled.eventStateVersion).toBe(7);
    expect(states(prepare(cancelled, 'g1'))[0]).toBe('g1:SETUP');
    expect(cancelled.games).toEqual(e0('FIXED_ORDER').games);
  });
  it('CANCEL_PREPARATION refuses entries that are not prepared, unknown ids and a double cancel', () => {
    const started = start(e0('FLEXIBLE_ORDER'));
    expectRefused(started, cmd(started, 'CANCEL_PREPARATION', { eventGameId: 'g1' }), 'EVENT_SERIES_GAME_LOCKED');
    expectRefused(started, cmd(started, 'CANCEL_PREPARATION', { eventGameId: 'zz' }), 'EVENT_SERIES_GAME_UNKNOWN');
    const cancelled = cancel(prepare(started, 'g2'), 'g2');
    expectRefused(cancelled, cmd(cancelled, 'CANCEL_PREPARATION', { eventGameId: 'g2' }), 'EVENT_SERIES_GAME_LOCKED');
    const skipped = skip(started, 'g1');
    expectRefused(skipped, cmd(skipped, 'CANCEL_PREPARATION', { eventGameId: 'g1' }), 'EVENT_SERIES_GAME_LOCKED');
  });
});

describe('SKIP_GAME', () => {
  it('closes a SCHEDULED entry without run, playOrder and result; phase unchanged', () => {
    const started = start(e0('FIXED_ORDER'));
    const skipped = skip(started, 'g1');
    expect(skipped.games[0]).toEqual({
      eventGameId: 'g1', gameSlug: 'wissensduell', state: 'CLOSED', playOrder: null, run: null, outcome: 'SKIPPED_BEFORE_START', result: null,
    });
    expect(skipped.phase).toBe('ACTIVE');
    expect(skipped.eventStateVersion).toBe(6);
    expect(states(prepare(skipped, 'g2'))).toEqual(['g1:CLOSED', 'g2:SETUP', 'g3:SCHEDULED']);
  });
  it('is possible while another entry is prepared', () => {
    const prepared = prepare(start(e0('FLEXIBLE_ORDER')), 'g2');
    expect(states(skip(prepared, 'g1'))).toEqual(['g1:CLOSED', 'g2:SETUP', 'g3:SCHEDULED']);
    const fixed = prepare(start(e0('FIXED_ORDER')), 'g1');
    expect(states(skip(fixed, 'g3'))).toEqual(['g1:SETUP', 'g2:SCHEDULED', 'g3:CLOSED']);
  });
  it('refuses before the start, for prepared and for already skipped entries, and unknown ids', () => {
    const state = e0();
    expectRefused(state, cmd(state, 'SKIP_GAME', { eventGameId: 'g1' }), 'EVENT_SERIES_PHASE_INVALID');
    const started = start(state);
    expectRefused(started, cmd(started, 'SKIP_GAME', { eventGameId: 'zz' }), 'EVENT_SERIES_GAME_UNKNOWN');
    const prepared = prepare(started, 'g1');
    expectRefused(prepared, cmd(prepared, 'SKIP_GAME', { eventGameId: 'g1' }), 'EVENT_SERIES_GAME_LOCKED');
    const skipped = skip(started, 'g1');
    expectRefused(skipped, cmd(skipped, 'SKIP_GAME', { eventGameId: 'g1' }), 'EVENT_SERIES_GAME_LOCKED');
    expectRefused(started, cmd(started, 'SKIP_GAME'), 'EVENT_SERIES_COMMAND_INVALID');
    expectRefused(started, { ...cmd(started, 'SKIP_GAME', { eventGameId: 'g1' }), expectedVersion: 1 }, 'EVENT_SERIES_VERSION_STALE');
  });
  it('keeps a skipped entry permanent: no remove, no reorder', () => {
    const skipped = skip(start(e0('FLEXIBLE_ORDER')), 'g2');
    expectRefused(skipped, cmd(skipped, 'REMOVE_GAME', { eventGameId: 'g2' }), 'EVENT_SERIES_GAME_LOCKED');
    expectRefused(skipped, cmd(skipped, 'REORDER_GAMES', { orderedGameIds: ['g1', 'g2', 'g3'] }), 'EVENT_SERIES_ORDER_INVALID');
    const reordered = reorder(skipped, ['g3', 'g1']);
    expect(states(reordered)).toEqual(['g3:SCHEDULED', 'g2:CLOSED', 'g1:SCHEDULED']);
    expect(reordered.games[1]).toEqual(skipped.games[1]);
  });
});

describe('programme management in ACTIVE', () => {
  it('ADD_GAME appends, REMOVE_GAME removes only planned entries', () => {
    const prepared = prepare(start(e0('FIXED_ORDER')), 'g1');
    const added = add(prepared, 'g4', 'jeopardy');
    expect(states(added)).toEqual(['g1:SETUP', 'g2:SCHEDULED', 'g3:SCHEDULED', 'g4:SCHEDULED']);
    expectRefused(added, cmd(added, 'REMOVE_GAME', { eventGameId: 'g1' }), 'EVENT_SERIES_GAME_LOCKED');
    const removed = run(added, 'REMOVE_GAME', { eventGameId: 'g3' });
    expect(states(removed)).toEqual(['g1:SETUP', 'g2:SCHEDULED', 'g4:SCHEDULED']);
  });
  it('REORDER_GAMES permutes only SCHEDULED slots; prepared and closed entries keep their position', () => {
    const base = add(e0('FLEXIBLE_ORDER'), 'g4', 'jeopardy');
    let state = skip(start(base), 'g1');
    state = prepare(state, 'g3');
    // slots: g1 closed, g2 planned, g3 prepared, g4 planned
    const next = reorder(state, ['g4', 'g2']);
    expect(states(next)).toEqual(['g1:CLOSED', 'g4:SCHEDULED', 'g3:SETUP', 'g2:SCHEDULED']);
    expect(next.games[0]).toEqual(state.games[0]);
    expect(next.games[2]).toEqual(state.games[2]);
    expect(next.eventStateVersion).toBe(state.eventStateVersion + 1);
    for (const list of [['g2', 'g3', 'g4'], ['g1', 'g2', 'g4'], ['g2'], ['g2', 'g2'], ['g2', 'g4', 'g4']]) {
      expectRefused(state, cmd(state, 'REORDER_GAMES', { orderedGameIds: list }), 'EVENT_SERIES_ORDER_INVALID');
    }
  });
  it('REORDER_GAMES in FIXED_ORDER with a prepared entry keeps the invariants', () => {
    const state = prepare(start(e0('FIXED_ORDER')), 'g1');
    const next = reorder(state, ['g3', 'g2']);
    expect(states(next)).toEqual(['g1:SETUP', 'g3:SCHEDULED', 'g2:SCHEDULED']);
    expect(parseEventSeriesState(next)).toEqual(next);
    const cancelled = cancel(next, 'g1');
    expectRefused(cancelled, cmd(cancelled, 'PREPARE_GAME', { eventGameId: 'g3' }), 'EVENT_SERIES_ORDER_INVALID');
    expect(states(prepare(cancelled, 'g1'))).toEqual(['g1:SETUP', 'g3:SCHEDULED', 'g2:SCHEDULED']);
  });
  it('reorder after cancel in FIXED_ORDER lets the new first entry be prepared', () => {
    const cancelled = cancel(prepare(start(e0('FIXED_ORDER')), 'g1'), 'g1');
    const next = reorder(cancelled, ['g2', 'g3', 'g1']);
    expect(states(prepare(next, 'g2'))[0]).toBe('g2:SETUP');
    expectRefused(next, cmd(next, 'PREPARE_GAME', { eventGameId: 'g1' }), 'EVENT_SERIES_ORDER_INVALID');
  });
  it('raises the version by one over a long sequence and survives a JSON roundtrip at every step', () => {
    let state = createEventSeries({ eventSeriesId: 'ev-1', orderMode: 'FIXED_ORDER' });
    const steps: Array<(s: EventSeriesState) => EventSeriesState> = [
      start, s => add(s, 'a', 'wissensduell'), s => add(s, 'b', 'jeopardy'), s => prepare(s, 'a'), s => cancel(s, 'a'),
      s => skip(s, 'a'), s => prepare(s, 'b'), s => cancel(s, 'b'),
    ];
    steps.forEach((step, index) => {
      state = parseEventSeriesState(clone(step(state)));
      expect(state.eventStateVersion).toBe(index + 2);
    });
    expect(states(state)).toEqual(['a:CLOSED', 'b:SCHEDULED']);
  });
  it('reports version exhaustion for the new commands without change', () => {
    const top = { ...start(e0('FLEXIBLE_ORDER')), eventStateVersion: Number.MAX_SAFE_INTEGER };
    const at = (type: string, extra: Cmd = {}) => ({ type, eventSeriesId: 'ev-1', expectedVersion: Number.MAX_SAFE_INTEGER, ...extra });
    expectRefused(top, at('PREPARE_GAME', { eventGameId: 'g1' }), 'EVENT_SERIES_VERSION_EXHAUSTED');
    expectRefused(top, at('SKIP_GAME', { eventGameId: 'g1' }), 'EVENT_SERIES_VERSION_EXHAUSTED');
    expectRefused({ ...e0(), eventStateVersion: Number.MAX_SAFE_INTEGER }, at('START_EVENT'), 'EVENT_SERIES_VERSION_EXHAUSTED');
    const prepared = { ...prepare(start(e0('FLEXIBLE_ORDER')), 'g1'), eventStateVersion: Number.MAX_SAFE_INTEGER };
    expectRefused(prepared, at('CANCEL_PREPARATION', { eventGameId: 'g1' }), 'EVENT_SERIES_VERSION_EXHAUSTED');
  });
});

describe('strict loading of ACTIVE states', () => {
  const mutate = (build: () => EventSeriesState, fn: (state: Record<string, any>) => void) => { const state = clone(build()) as Record<string, any>; fn(state); return state; };
  const started = (mode: EventSeriesOrderMode = 'FIXED_ORDER') => start(e0(mode));
  const prepared = (mode: EventSeriesOrderMode = 'FIXED_ORDER') => prepare(started(mode), 'g1');
  const skippedState = () => skip(started(), 'g1');

  it('accepts every reachable combination and old N12B1 SETUP states', () => {
    for (const mode of ['FIXED_ORDER', 'FLEXIBLE_ORDER'] as const) {
      for (const state of [started(mode), prepared(mode), cancel(prepared(mode), 'g1'), skip(started(mode), 'g1'), skip(prepared(mode), 'g2')]) {
        expect(parseEventSeriesState(clone(state))).toEqual(state);
      }
      expect(parseEventSeriesState(start(createEventSeries({ eventSeriesId: 'ev-1', orderMode: mode })))).toBeTruthy();
    }
    const legacy = { kind: 'EVENT_SERIES', schemaVersion: 1, eventSeriesId: 'ev-1', eventStateVersion: 1, phase: 'SETUP', orderMode: 'FIXED_ORDER', config: null, games: [] };
    expect(parseEventSeriesState(legacy).phase).toBe('SETUP');
  });
  it('rejects damaged or unreachable states with STATE_INVALID', () => {
    const damaged: Record<string, unknown> = {
      'ACTIVE without config': mutate(started, s => { s.config = null; }),
      'config other mode': mutate(started, s => { s.config.orderMode = 'FLEXIBLE_ORDER'; }),
      'config unknown schemaVersion': mutate(started, s => { s.config.schemaVersion = 2; }),
      'config extra field': mutate(started, s => { s.config.extra = 1; }),
      'config invalid mode': mutate(started, s => { s.config.orderMode = 'RANDOM'; }),
      'SETUP with config': mutate(() => e0(), s => { s.config = { schemaVersion: 1, orderMode: 'FIXED_ORDER' }; }),
      'SETUP with prepared entry': mutate(() => e0(), s => { s.games[0].state = 'SETUP'; }),
      'SETUP with skipped entry': mutate(() => e0(), s => { s.games[0].state = 'CLOSED'; s.games[0].outcome = 'SKIPPED_BEFORE_START'; }),
      'phase INTERMISSION': mutate(started, s => { s.phase = 'INTERMISSION'; }),
      'two prepared entries': mutate(() => started('FLEXIBLE_ORDER'), s => { s.games[0].state = 'SETUP'; s.games[1].state = 'SETUP'; }),
      'FIXED planned before prepared': mutate(started, s => { s.games[1].state = 'SETUP'; }),
      'game ACTIVE': mutate(prepared, s => { s.games[0].state = 'ACTIVE'; }),
      'prepared with run': mutate(prepared, s => { s.games[0].run = { roomId: 'r', runIndex: 1, engineVersion: 1 }; }),
      'prepared with playOrder': mutate(prepared, s => { s.games[0].playOrder = 1; }),
      'prepared with outcome': mutate(prepared, s => { s.games[0].outcome = 'COMPLETED'; }),
      'scheduled with outcome': mutate(started, s => { s.games[0].outcome = 'SKIPPED_BEFORE_START'; }),
      'closed without outcome': mutate(skippedState, s => { s.games[0].outcome = null; }),
      'closed outcome COMPLETED': mutate(skippedState, s => { s.games[0].outcome = 'COMPLETED'; }),
      'closed outcome ABORTED_NO_RESULT': mutate(skippedState, s => { s.games[0].outcome = 'ABORTED_NO_RESULT'; }),
      'skipped with run': mutate(skippedState, s => { s.games[0].run = { roomId: 'r', runIndex: 1, engineVersion: 1 }; }),
      'skipped with playOrder': mutate(skippedState, s => { s.games[0].playOrder = 1; }),
      'skipped with result': mutate(skippedState, s => { s.games[0].result = { resultId: 'r', resultRevision: 1 }; }),
      'skipped outcome missing': mutate(skippedState, s => { delete s.games[0].outcome; }),
      'duplicate id in ACTIVE': mutate(started, s => { s.games[1].eventGameId = 'g1'; }),
    };
    for (const [name, raw] of Object.entries(damaged)) expect([name, codeOf(() => parseEventSeriesState(raw))]).toEqual([name, 'EVENT_SERIES_STATE_INVALID']);
  });
  it('a damaged ACTIVE state blocks every command', () => {
    const raw = mutate(started, s => { s.config = null; });
    expectRefused(raw, { type: 'SKIP_GAME', eventSeriesId: 'ev-1', expectedVersion: 5, eventGameId: 'g1' }, 'EVENT_SERIES_STATE_INVALID');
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
