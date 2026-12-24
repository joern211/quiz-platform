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
  it('CANCEL_PREPARATION resets the entry and stays in ACTIVE while no game has been played', () => {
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

// ── N12B3 ────────────────────────────────────────────────────

const runFact = (roomId: string, runIndex: number, gameSlug: string, extra: Cmd = {}): Cmd => ({ roomId, runIndex, gameSlug, engineVersion: 1, ...extra });
const resultFact = (roomId: string, runIndex: number, gameSlug: string, extra: Cmd = {}): Cmd => ({
  ...runFact(roomId, runIndex, gameSlug), resultId: `r-${roomId}-${runIndex}`, resultRevision: 3, status: 'FINALIZED', aborted: false, integrity: 'VERIFIED', ...extra,
});
const bindRun = (state: EventSeriesState, eventGameId: string, roomId: string, runIndex: number, slug: string): EventSeriesState =>
  applyEventSeriesCommand(state, cmd(state, 'BIND_RUN', { eventGameId, roomId, runIndex }), runFact(roomId, runIndex, slug));
const closeGame = (state: EventSeriesState, eventGameId: string, outcome: unknown, fact: unknown): EventSeriesState =>
  applyEventSeriesCommand(state, cmd(state, 'CLOSE_GAME', { eventGameId, outcome }), fact);
/** prepare, bind and close one game as COMPLETED */
const play = (state: EventSeriesState, eventGameId: string, roomId: string, runIndex: number, slug: string): EventSeriesState =>
  closeGame(bindRun(prepare(state, eventGameId), eventGameId, roomId, runIndex, slug), eventGameId, 'COMPLETED', resultFact(roomId, runIndex, slug));
/** a command refused together with its trusted fact: code is exact and the state is untouched */
function expectRefusedWith(state: unknown, command: unknown, facts: unknown, code: string): void {
  const before = JSON.stringify(state);
  const factsBefore = JSON.stringify(facts);
  expect(codeOf(() => applyEventSeriesCommand(state, command, facts))).toBe(code);
  expect(JSON.stringify(state)).toBe(before);
  expect(JSON.stringify(facts)).toBe(factsBefore);
}
const p1 = () => start(e0('FIXED_ORDER'));
const p2 = () => play(p1(), 'g1', 'room-a', 1, 'wissensduell');
const p3 = () => play(p2(), 'g2', 'room-a', 2, 'jeopardy');
const gameOf = (state: EventSeriesState, id: string) => state.games.find(game => game.eventGameId === id);

describe('BIND_RUN', () => {
  it('binds a prepared entry, sets run and playOrder 1, keeps the phase ACTIVE and raises the version once', () => {
    const prepared = prepare(p1(), 'g1');
    const before = JSON.stringify(prepared);
    const bound = bindRun(prepared, 'g1', 'room-a', 1, 'wissensduell');
    expect(JSON.stringify(prepared)).toBe(before);
    expect(gameOf(bound, 'g1')).toEqual({
      eventGameId: 'g1', gameSlug: 'wissensduell', state: 'ACTIVE', playOrder: 1, run: { roomId: 'room-a', runIndex: 1, engineVersion: 1 }, outcome: null, result: null,
    });
    expect(bound.phase).toBe('ACTIVE');
    expect(bound.eventStateVersion).toBe(7);
    expect(bound.games.slice(1)).toEqual(prepared.games.slice(1));
  });
  it('takes the engine version from the trusted fact, not from the command', () => {
    const prepared = prepare(p1(), 'g1');
    const bound = applyEventSeriesCommand(prepared, cmd(prepared, 'BIND_RUN', { eventGameId: 'g1', roomId: 'room-a', runIndex: 1 }), runFact('room-a', 1, 'wissensduell', { engineVersion: 7 }));
    expect(gameOf(bound, 'g1')?.run?.engineVersion).toBe(7);
  });
  it('allows the same room again with a new run index and gives playOrder gaplessly', () => {
    const state = p3();
    expect(gameOf(state, 'g2')?.playOrder).toBe(2);
    expect(gameOf(state, 'g2')?.run).toEqual({ roomId: 'room-a', runIndex: 2, engineVersion: 1 });
  });
  it('refuses entries that are not prepared (planned, running, closed, skipped) and unknown ids', () => {
    const started = p1();
    expectRefusedWith(started, cmd(started, 'BIND_RUN', { eventGameId: 'g1', roomId: 'room-a', runIndex: 1 }), runFact('room-a', 1, 'wissensduell'), 'EVENT_SERIES_GAME_LOCKED');
    const bound = bindRun(prepare(started, 'g1'), 'g1', 'room-a', 1, 'wissensduell');
    expectRefusedWith(bound, cmd(bound, 'BIND_RUN', { eventGameId: 'g1', roomId: 'room-b', runIndex: 1 }), runFact('room-b', 1, 'wissensduell'), 'EVENT_SERIES_GAME_LOCKED');
    const closed = p2();
    expectRefusedWith(closed, cmd(closed, 'BIND_RUN', { eventGameId: 'g1', roomId: 'room-b', runIndex: 1 }), runFact('room-b', 1, 'wissensduell'), 'EVENT_SERIES_GAME_LOCKED');
    const skipped = skip(started, 'g1');
    expectRefusedWith(skipped, cmd(skipped, 'BIND_RUN', { eventGameId: 'g1', roomId: 'room-b', runIndex: 1 }), runFact('room-b', 1, 'wissensduell'), 'EVENT_SERIES_GAME_LOCKED');
    expectRefusedWith(started, cmd(started, 'BIND_RUN', { eventGameId: 'zz', roomId: 'room-a', runIndex: 1 }), runFact('room-a', 1, 'wissensduell'), 'EVENT_SERIES_GAME_UNKNOWN');
  });
  it('refuses a fact for another room, run or slug (also a legacy or other canonical slug) as RUN_MISMATCH', () => {
    const prepared = prepare(p1(), 'g1');
    const command = cmd(prepared, 'BIND_RUN', { eventGameId: 'g1', roomId: 'room-a', runIndex: 1 });
    for (const fact of [
      runFact('room-b', 1, 'wissensduell'), runFact('room-a', 2, 'wissensduell'), runFact('room-a', 1, 'jeopardy'), runFact('room-a', 1, 'Wissensduell'),
      runFact('room-a', 1, 'wissensduell ', {}), runFact('room-a', 1, ''),
    ]) expectRefusedWith(prepared, command, fact, 'EVENT_SERIES_RUN_MISMATCH');
    const wer = prepare(skip(p1(), 'g1'), 'g2');
    expectRefusedWith(wer, cmd(wer, 'BIND_RUN', { eventGameId: 'g2', roomId: 'room-a', runIndex: 1 }), runFact('room-a', 1, 'weristdas'), 'EVENT_SERIES_RUN_MISMATCH');
  });
  it('refuses a run pair that is already bound, also after the other entry was closed without a result', () => {
    const afterFirst = p2();
    const second = prepare(afterFirst, 'g2');
    expectRefusedWith(second, cmd(second, 'BIND_RUN', { eventGameId: 'g2', roomId: 'room-a', runIndex: 1 }), runFact('room-a', 1, 'jeopardy'), 'EVENT_SERIES_RUN_ALREADY_BOUND');
    // Reusing the actual immutable fact must report the existing binding even for another slug.
    expectRefusedWith(second, cmd(second, 'BIND_RUN', { eventGameId: 'g2', roomId: 'room-a', runIndex: 1 }), runFact('room-a', 1, 'wissensduell'), 'EVENT_SERIES_RUN_ALREADY_BOUND');
    const noResult = closeGame(bindRun(prepare(p1(), 'g1'), 'g1', 'room-a', 1, 'wissensduell'), 'g1', 'ABORTED_NO_RESULT', resultFact('room-a', 1, 'wissensduell', { aborted: true }));
    const next = prepare(noResult, 'g2');
    expectRefusedWith(next, cmd(next, 'BIND_RUN', { eventGameId: 'g2', roomId: 'room-a', runIndex: 1 }), runFact('room-a', 1, 'jeopardy'), 'EVENT_SERIES_RUN_ALREADY_BOUND');
  });
  it('refuses a missing, malformed or surplus fact and client-side flags as COMMAND_INVALID', () => {
    const prepared = prepare(p1(), 'g1');
    const command = cmd(prepared, 'BIND_RUN', { eventGameId: 'g1', roomId: 'room-a', runIndex: 1 });
    for (const fact of [
      undefined, null, 'x', [], {}, runFact('room-a', 1, 'wissensduell', { extra: 1 }), runFact('room-a', 1, 'wissensduell', { engineVersion: 0 }),
      runFact('room-a', 1, 'wissensduell', { engineVersion: '1' }), runFact('room-a', 0, 'wissensduell'), runFact('room-a', 1.5, 'wissensduell'),
      runFact('a b', 1, 'wissensduell'), resultFact('room-a', 1, 'wissensduell'),
    ]) expectRefusedWith(prepared, command, fact, 'EVENT_SERIES_COMMAND_INVALID');
    for (const extra of [{ gameSlug: 'wissensduell' }, { status: 'FINALIZED' }, { aborted: false }, { engineVersion: 1 }, { run: { roomId: 'room-a', runIndex: 1 } }]) {
      expectRefusedWith(prepared, { ...command, ...extra }, runFact('room-a', 1, 'wissensduell'), 'EVENT_SERIES_COMMAND_INVALID');
    }
    for (const patch of [{ roomId: undefined }, { runIndex: undefined }, { runIndex: 0 }, { runIndex: '1' }, { roomId: '' }]) {
      expectRefusedWith(prepared, { ...command, ...patch }, runFact('room-a', 1, 'wissensduell'), 'EVENT_SERIES_COMMAND_INVALID');
    }
  });
  it('checks scope and version before the fact', () => {
    const prepared = prepare(p1(), 'g1');
    const command = cmd(prepared, 'BIND_RUN', { eventGameId: 'g1', roomId: 'room-a', runIndex: 1 });
    expectRefusedWith(prepared, { ...command, eventSeriesId: 'ev-2' }, null, 'EVENT_SERIES_SCOPE_MISMATCH');
    expectRefusedWith(prepared, { ...command, expectedVersion: 5 }, null, 'EVENT_SERIES_VERSION_STALE');
  });
  it('refuses a command replayed after it was applied', () => {
    const prepared = prepare(p1(), 'g1');
    const command = cmd(prepared, 'BIND_RUN', { eventGameId: 'g1', roomId: 'room-a', runIndex: 1 });
    const bound = applyEventSeriesCommand(prepared, command, runFact('room-a', 1, 'wissensduell'));
    expectRefusedWith(bound, command, runFact('room-a', 1, 'wissensduell'), 'EVENT_SERIES_VERSION_STALE');
  });
  it('refuses a fact for commands that take none', () => {
    const state = p1();
    expectRefusedWith(state, cmd(state, 'PREPARE_GAME', { eventGameId: 'g1' }), runFact('room-a', 1, 'wissensduell'), 'EVENT_SERIES_COMMAND_INVALID');
    expectRefusedWith(state, cmd(state, 'SKIP_GAME', { eventGameId: 'g1' }), null, 'EVENT_SERIES_COMMAND_INVALID');
  });
});

describe('CLOSE_GAME', () => {
  it('P2: COMPLETED pins the result, closes the entry, moves to INTERMISSION and raises the version to 8', () => {
    const state = p2();
    expect(state.eventStateVersion).toBe(8);
    expect(state.phase).toBe('INTERMISSION');
    expect(gameOf(state, 'g1')).toEqual({
      eventGameId: 'g1', gameSlug: 'wissensduell', state: 'CLOSED', playOrder: 1, run: { roomId: 'room-a', runIndex: 1, engineVersion: 1 },
      outcome: 'COMPLETED', result: { resultId: 'r-room-a-1', resultRevision: 3 },
    });
    expect(state.config).toEqual({ schemaVersion: 1, orderMode: 'FIXED_ORDER' });
    expect(states(state)).toEqual(['g1:CLOSED', 'g2:SCHEDULED', 'g3:SCHEDULED']);
  });
  it('does not mutate the input state or the fact', () => {
    const bound = bindRun(prepare(p1(), 'g1'), 'g1', 'room-a', 1, 'wissensduell');
    const before = JSON.stringify(bound);
    const fact = resultFact('room-a', 1, 'wissensduell');
    const factBefore = JSON.stringify(fact);
    const closed = closeGame(bound, 'g1', 'COMPLETED', fact);
    expect(JSON.stringify(bound)).toBe(before);
    expect(JSON.stringify(fact)).toBe(factBefore);
    expect(closed.games).not.toBe(bound.games);
  });
  it('P3: a second game in the same room with a new run is closed with playOrder 2 and leaves g1 untouched', () => {
    const afterFirst = p2();
    const state = p3();
    expect(state.eventStateVersion).toBe(11);
    expect(state.phase).toBe('INTERMISSION');
    expect(gameOf(state, 'g2')).toEqual({
      eventGameId: 'g2', gameSlug: 'jeopardy', state: 'CLOSED', playOrder: 2, run: { roomId: 'room-a', runIndex: 2, engineVersion: 1 },
      outcome: 'COMPLETED', result: { resultId: 'r-room-a-2', resultRevision: 3 },
    });
    expect(gameOf(state, 'g1')).toEqual(gameOf(afterFirst, 'g1'));
  });
  it('P9: an aborted run with a valid result is pinned under an explicit host outcome', () => {
    const bound = bindRun(prepare(p1(), 'g1'), 'g1', 'room-a', 1, 'wissensduell');
    const closed = closeGame(bound, 'g1', 'ABORTED_WITH_VALID_RESULT', resultFact('room-a', 1, 'wissensduell', { aborted: true, resultRevision: 5 }));
    expect(gameOf(closed, 'g1')).toMatchObject({ state: 'CLOSED', outcome: 'ABORTED_WITH_VALID_RESULT', result: { resultId: 'r-room-a-1', resultRevision: 5 }, playOrder: 1 });
    expect(closed.phase).toBe('INTERMISSION');
  });
  it('P10: an aborted run without a result keeps its run and has no result reference', () => {
    const bound = bindRun(prepare(p1(), 'g1'), 'g1', 'room-a', 1, 'wissensduell');
    const closed = closeGame(bound, 'g1', 'ABORTED_NO_RESULT', resultFact('room-a', 1, 'wissensduell', { aborted: true }));
    expect(gameOf(closed, 'g1')).toEqual({
      eventGameId: 'g1', gameSlug: 'wissensduell', state: 'CLOSED', playOrder: 1, run: { roomId: 'room-a', runIndex: 1, engineVersion: 1 },
      outcome: 'ABORTED_NO_RESULT', result: null,
    });
    expect(closed.phase).toBe('INTERMISSION');
    expect(parseEventSeriesState(clone(closed))).toEqual(closed);
  });
  it('refuses entries that are not running (closed again, prepared, planned) and unknown ids; a closed entry is not changed', () => {
    const closed = p2();
    expectRefusedWith(closed, cmd(closed, 'CLOSE_GAME', { eventGameId: 'g1', outcome: 'COMPLETED' }), resultFact('room-a', 1, 'wissensduell'), 'EVENT_SERIES_GAME_LOCKED');
    const prepared = prepare(closed, 'g2');
    expectRefusedWith(prepared, cmd(prepared, 'CLOSE_GAME', { eventGameId: 'g2', outcome: 'COMPLETED' }), resultFact('room-a', 2, 'jeopardy'), 'EVENT_SERIES_GAME_LOCKED');
    expectRefusedWith(prepared, cmd(prepared, 'CLOSE_GAME', { eventGameId: 'g3', outcome: 'COMPLETED' }), resultFact('room-a', 3, 'wer-ist-das'), 'EVENT_SERIES_GAME_LOCKED');
    expectRefusedWith(prepared, cmd(prepared, 'CLOSE_GAME', { eventGameId: 'zz', outcome: 'COMPLETED' }), resultFact('room-a', 3, 'wer-ist-das'), 'EVENT_SERIES_GAME_UNKNOWN');
  });
  it('N3: refuses the same command with a stale version', () => {
    const bound = bindRun(prepare(p1(), 'g1'), 'g1', 'room-a', 1, 'wissensduell');
    const command = cmd(bound, 'CLOSE_GAME', { eventGameId: 'g1', outcome: 'COMPLETED' });
    const fact = resultFact('room-a', 1, 'wissensduell');
    const closed = applyEventSeriesCommand(bound, command, fact);
    expectRefusedWith(closed, command, fact, 'EVENT_SERIES_VERSION_STALE');
    expectRefusedWith(bound, { ...command, expectedVersion: 6 }, fact, 'EVENT_SERIES_VERSION_STALE');
    expectRefusedWith(bound, { ...command, eventSeriesId: 'ev-2' }, fact, 'EVENT_SERIES_SCOPE_MISMATCH');
  });
  it('refuses a result fact of another room, run, slug or engine version as RUN_MISMATCH', () => {
    const bound = bindRun(prepare(p1(), 'g1'), 'g1', 'room-a', 1, 'wissensduell');
    const command = cmd(bound, 'CLOSE_GAME', { eventGameId: 'g1', outcome: 'COMPLETED' });
    for (const fact of [
      resultFact('room-b', 1, 'wissensduell'), resultFact('room-a', 2, 'wissensduell'), resultFact('room-a', 1, 'jeopardy'), resultFact('room-a', 1, 'weristdas'),
      resultFact('room-a', 1, 'wissensduell', { engineVersion: 2 }),
    ]) expectRefusedWith(bound, command, fact, 'EVENT_SERIES_RUN_MISMATCH');
  });
  it('refuses a result that is not final or not verified, before the outcome is looked at', () => {
    const bound = bindRun(prepare(p1(), 'g1'), 'g1', 'room-a', 1, 'wissensduell');
    const command = cmd(bound, 'CLOSE_GAME', { eventGameId: 'g1', outcome: 'COMPLETED' });
    for (const status of ['GAME_END', 'RESULT_REVIEW']) expectRefusedWith(bound, command, resultFact('room-a', 1, 'wissensduell', { status }), 'EVENT_SERIES_RESULT_NOT_FINAL');
    expectRefusedWith(bound, command, resultFact('room-a', 1, 'wissensduell', { integrity: 'REVIEW_REQUIRED' }), 'EVENT_SERIES_RESULT_UNVERIFIED');
    expectRefusedWith(bound, { ...command, outcome: 'ABORTED_NO_RESULT' }, resultFact('room-a', 1, 'wissensduell', { status: 'RESULT_REVIEW' }), 'EVENT_SERIES_RESULT_NOT_FINAL');
    // an aborted run that is not final stays running: no way out is invented
    expectRefusedWith(bound, { ...command, outcome: 'ABORTED_NO_RESULT' }, resultFact('room-a', 1, 'wissensduell', { aborted: true, status: 'GAME_END' }), 'EVENT_SERIES_RESULT_NOT_FINAL');
  });
  it('refuses a missing outcome or one that contradicts `aborted`, and never guesses the outcome', () => {
    const bound = bindRun(prepare(p1(), 'g1'), 'g1', 'room-a', 1, 'wissensduell');
    const done = resultFact('room-a', 1, 'wissensduell');
    const aborted = resultFact('room-a', 1, 'wissensduell', { aborted: true });
    const withOutcome = (outcome: unknown) => cmd(bound, 'CLOSE_GAME', { eventGameId: 'g1', outcome });
    for (const outcome of ['ABORTED_WITH_VALID_RESULT', 'ABORTED_NO_RESULT']) expectRefusedWith(bound, withOutcome(outcome), done, 'EVENT_SERIES_OUTCOME_MISMATCH');
    expectRefusedWith(bound, withOutcome('COMPLETED'), aborted, 'EVENT_SERIES_OUTCOME_MISMATCH');
    expectRefusedWith(bound, cmd(bound, 'CLOSE_GAME', { eventGameId: 'g1' }), done, 'EVENT_SERIES_OUTCOME_MISMATCH');
    expectRefusedWith(bound, cmd(bound, 'CLOSE_GAME', { eventGameId: 'g1' }), aborted, 'EVENT_SERIES_OUTCOME_MISMATCH');
    for (const outcome of ['SKIPPED_BEFORE_START', 'completed', '', null, 5]) expectRefusedWith(bound, withOutcome(outcome), done, 'EVENT_SERIES_COMMAND_INVALID');
  });
  it('refuses a missing, malformed or surplus result fact as COMMAND_INVALID', () => {
    const bound = bindRun(prepare(p1(), 'g1'), 'g1', 'room-a', 1, 'wissensduell');
    const command = cmd(bound, 'CLOSE_GAME', { eventGameId: 'g1', outcome: 'COMPLETED' });
    for (const fact of [
      undefined, null, {}, runFact('room-a', 1, 'wissensduell'), resultFact('room-a', 1, 'wissensduell', { extra: 1 }),
      resultFact('room-a', 1, 'wissensduell', { resultRevision: 0 }), resultFact('room-a', 1, 'wissensduell', { resultRevision: 1.5 }),
      resultFact('room-a', 1, 'wissensduell', { resultId: '' }), resultFact('room-a', 1, 'wissensduell', { status: 'DONE' }),
      resultFact('room-a', 1, 'wissensduell', { integrity: 'OK' }), resultFact('room-a', 1, 'wissensduell', { aborted: 'false' }),
      resultFact('room-a', 1, 'wissensduell', { aborted: undefined }),
    ]) expectRefusedWith(bound, command, fact, 'EVENT_SERIES_COMMAND_INVALID');
    expectRefusedWith(bound, { ...command, status: 'FINALIZED' }, resultFact('room-a', 1, 'wissensduell'), 'EVENT_SERIES_COMMAND_INVALID');
    expectRefusedWith(bound, { ...command, aborted: false }, resultFact('room-a', 1, 'wissensduell'), 'EVENT_SERIES_COMMAND_INVALID');
    expectRefusedWith(bound, { ...command, result: { resultId: 'x', resultRevision: 1 } }, resultFact('room-a', 1, 'wissensduell'), 'EVENT_SERIES_COMMAND_INVALID');
  });
  it('refuses a result id that is already pinned for another entry and counts no result twice', () => {
    const afterFirst = p2();
    const bound = bindRun(prepare(afterFirst, 'g2'), 'g2', 'room-a', 2, 'jeopardy');
    const command = cmd(bound, 'CLOSE_GAME', { eventGameId: 'g2', outcome: 'COMPLETED' });
    expectRefusedWith(bound, command, resultFact('room-a', 2, 'jeopardy', { resultId: 'r-room-a-1' }), 'EVENT_SERIES_RESULT_ALREADY_PINNED');
    expectRefusedWith(bound, { ...command, outcome: 'ABORTED_WITH_VALID_RESULT' }, resultFact('room-a', 2, 'jeopardy', { aborted: true, resultId: 'r-room-a-1' }), 'EVENT_SERIES_RESULT_ALREADY_PINNED');
    const closed = closeGame(bound, 'g2', 'COMPLETED', resultFact('room-a', 2, 'jeopardy'));
    const pinned = closed.games.flatMap(game => (game.result ? [game.result.resultId] : []));
    expect(pinned).toEqual(['r-room-a-1', 'r-room-a-2']);
  });
  it('pins the revision of the fact exactly', () => {
    const bound = bindRun(prepare(p1(), 'g1'), 'g1', 'room-a', 1, 'wissensduell');
    const closed = closeGame(bound, 'g1', 'COMPLETED', resultFact('room-a', 1, 'wissensduell', { resultRevision: 9 }));
    expect(gameOf(closed, 'g1')?.result).toEqual({ resultId: 'r-room-a-1', resultRevision: 9 });
  });
});

describe('INTERMISSION and preparation after a played game', () => {
  it('P7: cancelling the next preparation returns to INTERMISSION; before any played game it stays ACTIVE', () => {
    const intermission = p2();
    const prepared = prepare(intermission, 'g2');
    expect(prepared.phase).toBe('ACTIVE');
    const cancelled = cancel(prepared, 'g2');
    expect(cancelled.phase).toBe('INTERMISSION');
    expect(cancelled.eventStateVersion).toBe(intermission.eventStateVersion + 2);
    expect(cancelled.games).toEqual(intermission.games);
    expect(states(prepare(cancelled, 'g2'))[1]).toBe('g2:SETUP');
    // only skipped entries before: no game was played, so ACTIVE
    const skipped = skip(p1(), 'g1');
    expect(cancel(prepare(skipped, 'g2'), 'g2').phase).toBe('ACTIVE');
  });
  it('a bound (running) entry cannot be cancelled and blocks any preparation', () => {
    const bound = bindRun(prepare(p1(), 'g1'), 'g1', 'room-a', 1, 'wissensduell');
    expectRefused(bound, cmd(bound, 'CANCEL_PREPARATION', { eventGameId: 'g1' }), 'EVENT_SERIES_GAME_LOCKED');
    expectRefused(bound, cmd(bound, 'PREPARE_GAME', { eventGameId: 'g2' }), 'EVENT_SERIES_PHASE_INVALID');
    expectRefused(bound, cmd(bound, 'SKIP_GAME', { eventGameId: 'g1' }), 'EVENT_SERIES_GAME_LOCKED');
    expectRefused(bound, cmd(bound, 'REMOVE_GAME', { eventGameId: 'g1' }), 'EVENT_SERIES_GAME_LOCKED');
    expectRefused(bound, cmd(bound, 'REORDER_GAMES', { orderedGameIds: ['g1', 'g2', 'g3'] }), 'EVENT_SERIES_ORDER_INVALID');
  });
  it('FIXED_ORDER only prepares the next planned entry in INTERMISSION, FLEXIBLE_ORDER any (P5 with reorder)', () => {
    const fixed = p2();
    expectRefused(fixed, cmd(fixed, 'PREPARE_GAME', { eventGameId: 'g3' }), 'EVENT_SERIES_ORDER_INVALID');
    const reordered = reorder(fixed, ['g3', 'g2']);
    expect(states(reordered)).toEqual(['g1:CLOSED', 'g3:SCHEDULED', 'g2:SCHEDULED']);
    expect(states(prepare(reordered, 'g3'))[1]).toBe('g3:SETUP');
    const flexible = play(start(e0('FLEXIBLE_ORDER')), 'g2', 'room-a', 1, 'jeopardy');
    expect(states(prepare(flexible, 'g3'))).toEqual(['g1:SCHEDULED', 'g2:CLOSED', 'g3:SETUP']);
  });
  it('allows ADD_GAME, REMOVE_GAME and SKIP_GAME in INTERMISSION without leaving it; START_EVENT is refused', () => {
    const intermission = p2();
    expect(add(intermission, 'g4', 'jeopardy').phase).toBe('INTERMISSION');
    expect(run(intermission, 'REMOVE_GAME', { eventGameId: 'g3' }).phase).toBe('INTERMISSION');
    const skipped = skip(intermission, 'g2');
    expect(skipped.phase).toBe('INTERMISSION');
    expect(states(prepare(skipped, 'g3'))).toEqual(['g1:CLOSED', 'g2:CLOSED', 'g3:SETUP']);
    expectRefused(intermission, cmd(intermission, 'START_EVENT'), 'EVENT_SERIES_PHASE_INVALID');
  });
  it('keeps closed entries and the config protected (N4): no remove, reorder, skip, prepare, cancel or bind', () => {
    const state = p3();
    const closedBefore = JSON.stringify([gameOf(state, 'g1'), gameOf(state, 'g2')]);
    expectRefused(state, cmd(state, 'REMOVE_GAME', { eventGameId: 'g1' }), 'EVENT_SERIES_GAME_LOCKED');
    expectRefused(state, cmd(state, 'SKIP_GAME', { eventGameId: 'g1' }), 'EVENT_SERIES_GAME_LOCKED');
    expectRefused(state, cmd(state, 'PREPARE_GAME', { eventGameId: 'g2' }), 'EVENT_SERIES_GAME_LOCKED');
    expectRefused(state, cmd(state, 'CANCEL_PREPARATION', { eventGameId: 'g1' }), 'EVENT_SERIES_GAME_LOCKED');
    expectRefused(state, cmd(state, 'REORDER_GAMES', { orderedGameIds: ['g1', 'g3'] }), 'EVENT_SERIES_ORDER_INVALID');
    const next = add(reorder(add(state, 'g4', 'jeopardy'), ['g4', 'g3']), 'g5', 'jeopardy');
    expect(JSON.stringify([gameOf(next, 'g1'), gameOf(next, 'g2')])).toBe(closedBefore);
    expect(next.config).toEqual(state.config);
  });
  it('plays a whole FIXED_ORDER programme with skips, an abort without result and bounded playOrder', () => {
    let state = p3();
    state = skip(state, 'g3');
    state = add(state, 'g4', 'wissensduell');
    const bound = bindRun(prepare(state, 'g4'), 'g4', 'room-b', 1, 'wissensduell');
    expect(gameOf(bound, 'g4')?.playOrder).toBe(3);
    const closed = closeGame(bound, 'g4', 'ABORTED_NO_RESULT', resultFact('room-b', 1, 'wissensduell', { aborted: true }));
    expect(closed.phase).toBe('INTERMISSION');
    expect(states(closed)).toEqual(['g1:CLOSED', 'g2:CLOSED', 'g3:CLOSED', 'g4:CLOSED']);
    expect(closed.games.map(game => game.playOrder)).toEqual([1, 2, null, 3]);
    expect(closed.eventStateVersion).toBe(p3().eventStateVersion + 5);
  });
  it('P12: stores P2 as JSON, loads it and continues to the identical end state as without the interruption', () => {
    const direct = p3();
    const resumed = play(parseEventSeriesState(JSON.parse(JSON.stringify(p2()))), 'g2', 'room-a', 2, 'jeopardy');
    expect(resumed).toEqual(direct);
    expect(parseEventSeriesState(clone(direct))).toEqual(direct);
    // also between bind and close
    const bound = bindRun(prepare(p1(), 'g1'), 'g1', 'room-a', 1, 'wissensduell');
    const closed = closeGame(parseEventSeriesState(clone(bound)), 'g1', 'COMPLETED', resultFact('room-a', 1, 'wissensduell'));
    expect(closed).toEqual(p2());
  });
  it('keeps an independent second event unaffected', () => {
    const other = createEventSeries({ eventSeriesId: 'ev-2', orderMode: 'FLEXIBLE_ORDER' });
    const first = p2();
    const other2 = add(other, 'g1', 'wissensduell');
    // the same room and run in another event are separate scopes
    const prepared = prepare(start(other2), 'g1');
    const bound = applyEventSeriesCommand(prepared, cmd(prepared, 'BIND_RUN', { eventGameId: 'g1', roomId: 'room-a', runIndex: 1 }), runFact('room-a', 1, 'wissensduell'));
    expect(gameOf(bound, 'g1')?.playOrder).toBe(1);
    expect(first.eventSeriesId).toBe('ev-1');
    expectRefusedWith(first, { ...cmd(first, 'BIND_RUN', { eventGameId: 'g2', roomId: 'room-c', runIndex: 1 }), eventSeriesId: 'ev-2' }, runFact('room-c', 1, 'jeopardy'), 'EVENT_SERIES_SCOPE_MISMATCH');
  });
  it('reports version exhaustion for BIND_RUN and CLOSE_GAME without change', () => {
    const top = Number.MAX_SAFE_INTEGER;
    const prepared = { ...prepare(p1(), 'g1'), eventStateVersion: top };
    expectRefusedWith(prepared, { type: 'BIND_RUN', eventSeriesId: 'ev-1', expectedVersion: top, eventGameId: 'g1', roomId: 'room-a', runIndex: 1 }, runFact('room-a', 1, 'wissensduell'), 'EVENT_SERIES_VERSION_EXHAUSTED');
    const bound = { ...bindRun(prepare(p1(), 'g1'), 'g1', 'room-a', 1, 'wissensduell'), eventStateVersion: top };
    expectRefusedWith(bound, { type: 'CLOSE_GAME', eventSeriesId: 'ev-1', expectedVersion: top, eventGameId: 'g1', outcome: 'COMPLETED' }, resultFact('room-a', 1, 'wissensduell'), 'EVENT_SERIES_VERSION_EXHAUSTED');
    const intermission = { ...p2(), eventStateVersion: top };
    expectRefusedWith(intermission, { type: 'PREPARE_GAME', eventSeriesId: 'ev-1', expectedVersion: top, eventGameId: 'g2' }, undefined, 'EVENT_SERIES_VERSION_EXHAUSTED');
  });
  it('carries no fact values in an error', () => {
    const prepared = prepare(p1(), 'g1');
    const error = (() => {
      try {
        applyEventSeriesCommand(prepared, cmd(prepared, 'BIND_RUN', { eventGameId: 'g1', roomId: 'room-a', runIndex: 1 }), runFact('geheim-raum', 1, 'wissensduell'));
      } catch (e) { return e as Error; }
      return null;
    })();
    expect(error?.message).toBe('EVENT_SERIES_RUN_MISMATCH');
    expect(JSON.stringify(error)).not.toContain('geheim');
  });
});

describe('strict loading of runs, results and INTERMISSION', () => {
  const mutate = (build: () => EventSeriesState, fn: (state: Record<string, any>) => void) => { const state = clone(build()) as Record<string, any>; fn(state); return state; };
  const boundState = () => bindRun(prepare(p1(), 'g1'), 'g1', 'room-a', 1, 'wissensduell');
  const noResult = () => closeGame(boundState(), 'g1', 'ABORTED_NO_RESULT', resultFact('room-a', 1, 'wissensduell', { aborted: true }));
  const secondBound = () => bindRun(prepare(p2(), 'g2'), 'g2', 'room-a', 2, 'jeopardy');
  const flexibleBound = () => bindRun(prepare(start(e0('FLEXIBLE_ORDER')), 'g1'), 'g1', 'room-a', 1, 'wissensduell');

  it('accepts every reachable state and its JSON copy', () => {
    for (const state of [boundState(), p2(), p3(), noResult(), secondBound(), cancel(prepare(p2(), 'g2'), 'g2'), skip(p2(), 'g2'), flexibleBound()]) {
      expect(parseEventSeriesState(clone(state))).toEqual(state);
    }
  });
  it('rejects damaged or unreachable states with STATE_INVALID', () => {
    const damaged: Record<string, unknown> = {
      'INTERMISSION with current entry': mutate(boundState, s => { s.phase = 'INTERMISSION'; }),
      'INTERMISSION with prepared entry': mutate(() => prepare(p2(), 'g2'), s => { s.phase = 'INTERMISSION'; }),
      'INTERMISSION without played game': mutate(() => skip(p1(), 'g1'), s => { s.phase = 'INTERMISSION'; }),
      'INTERMISSION without any entry closed': mutate(p1, s => { s.phase = 'INTERMISSION'; }),
      'ACTIVE after a played game without current': mutate(p2, s => { s.phase = 'ACTIVE'; }),
      'SETUP phase with played game': mutate(p2, s => { s.phase = 'SETUP'; s.config = null; }),
      'running entry without run': mutate(boundState, s => { s.games[0].run = null; }),
      'running entry without playOrder': mutate(boundState, s => { s.games[0].playOrder = null; }),
      'running entry with outcome': mutate(boundState, s => { s.games[0].outcome = 'COMPLETED'; }),
      'running entry with result': mutate(boundState, s => { s.games[0].result = { resultId: 'x', resultRevision: 1 }; }),
      'running entry with extra run field': mutate(boundState, s => { s.games[0].run.extra = 1; }),
      'run engineVersion 0': mutate(boundState, s => { s.games[0].run.engineVersion = 0; }),
      'run index 0': mutate(boundState, s => { s.games[0].run.runIndex = 0; }),
      'run room invalid': mutate(boundState, s => { s.games[0].run.roomId = 'a b'; }),
      'run missing field': mutate(boundState, s => { delete s.games[0].run.engineVersion; }),
      'playOrder 0': mutate(boundState, s => { s.games[0].playOrder = 0; }),
      'playOrder starts at 2': mutate(boundState, s => { s.games[0].playOrder = 2; }),
      'playOrder fraction': mutate(boundState, s => { s.games[0].playOrder = 1.5; }),
      'playOrder gap': mutate(p3, s => { s.games[1].playOrder = 3; }),
      'playOrder duplicate': mutate(p3, s => { s.games[1].playOrder = 1; }),
      'running entry not highest': mutate(secondBound, s => { s.games[0].playOrder = 2; s.games[1].playOrder = 1; }),
      'duplicate run pair': mutate(secondBound, s => { s.games[1].run.runIndex = 1; }),
      'duplicate result id': mutate(p3, s => { s.games[1].result.resultId = s.games[0].result.resultId; }),
      'two current entries': mutate(flexibleBound, s => { s.games[1].state = 'SETUP'; }),
      'FIXED planned before running entry': mutate(boundState, s => { s.games = [s.games[1], s.games[0], s.games[2]]; }),
      'COMPLETED without result': mutate(p2, s => { s.games[0].result = null; }),
      'COMPLETED without run': mutate(p2, s => { s.games[0].run = null; }),
      'COMPLETED without playOrder': mutate(p2, s => { s.games[0].playOrder = null; }),
      'ABORTED_WITH_VALID_RESULT without result': mutate(p2, s => { s.games[0].outcome = 'ABORTED_WITH_VALID_RESULT'; s.games[0].result = null; }),
      'ABORTED_NO_RESULT with result': mutate(noResult, s => { s.games[0].result = { resultId: 'r-room-a-1', resultRevision: 3 }; }),
      'SKIPPED_BEFORE_START with run': mutate(() => skip(p1(), 'g1'), s => { s.games[0].run = { roomId: 'room-a', runIndex: 1, engineVersion: 1 }; s.games[0].playOrder = 1; }),
      'closed outcome missing': mutate(p2, s => { s.games[0].outcome = null; }),
      'closed outcome unknown': mutate(p2, s => { s.games[0].outcome = 'DONE'; }),
      'result revision 0': mutate(p2, s => { s.games[0].result.resultRevision = 0; }),
      'result extra field': mutate(p2, s => { s.games[0].result.extra = 1; }),
      'result id invalid': mutate(p2, s => { s.games[0].result.resultId = ''; }),
      'result missing field': mutate(p2, s => { delete s.games[0].result.resultRevision; }),
      'planned entry with run': mutate(p2, s => { s.games[1].run = { roomId: 'room-z', runIndex: 1, engineVersion: 1 }; }),
      'planned entry with playOrder': mutate(p2, s => { s.games[1].playOrder = 2; }),
      'prepared entry with result': mutate(() => prepare(p2(), 'g2'), s => { s.games[1].result = { resultId: 'x', resultRevision: 1 }; }),
    };
    for (const [name, raw] of Object.entries(damaged)) expect([name, codeOf(() => parseEventSeriesState(raw))]).toEqual([name, 'EVENT_SERIES_STATE_INVALID']);
  });
  it('a damaged INTERMISSION state blocks every command', () => {
    const raw = mutate(p2, s => { s.games[0].result = null; });
    expectRefused(raw, { type: 'PREPARE_GAME', eventSeriesId: 'ev-1', expectedVersion: 8, eventGameId: 'g2' }, 'EVENT_SERIES_STATE_INVALID');
  });
});
