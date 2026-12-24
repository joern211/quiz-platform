// ============================================================
// N12B1/N12B2/N12B3 — Event series: SETUP, ACTIVE and INTERMISSION phase, game preparation, run binding and closing (pure domain, SERVER-PRIVATE)
//
// A small, validated, serialisable event state: identity, an EXPLICIT order mode, a programme of games and a version counter. Transitions:
// create (version 1), ADD_GAME, REMOVE_GAME, REORDER_GAMES, START_EVENT, PREPARE_GAME, CANCEL_PREPARATION, SKIP_GAME, BIND_RUN, CLOSE_GAME. Every
// accepted command checks the event id, `expectedVersion`, the command shape and the loaded state invariants, and raises the version exactly once.
// A refused command changes nothing; the input state is never mutated.
//
// Trusted facts: BIND_RUN needs a RunFact and CLOSE_GAME a ResultFact. They come from a SEPARATE third argument (the adapter reads them inside its
// transaction), never from client fields of the command. Facts are strictly validated; a missing or malformed fact refuses the command.
//
// NOT part of this module (open, later packages): persistence, CAS, receipts, rights, points, API, socket, UI, real game engines, and any way out of
// a bound run that is never finalised (OF-03/OF-04). This is NOT an event engine and nothing calls it.
// There is NO default for `orderMode`. No clock, no randomness, no database here.
// ============================================================

import { z } from 'zod';
import { GAME_SLUGS, resolveCanonicalSlug } from '@quiz/shared';

export const EVENT_SERIES_SCHEMA_VERSION = 1 as const;
export const EVENT_SERIES_ORDER_MODES = ['FIXED_ORDER', 'FLEXIBLE_ORDER'] as const;
export type EventSeriesOrderMode = (typeof EVENT_SERIES_ORDER_MODES)[number];

/** Error codes (names from N12A design §12.4). EVENT_SERIES_RESULT_ALREADY_PINNED is an addition of N12B3 (see handoff). */
export const EVENT_SERIES_ERROR_CODES = [
  'EVENT_SERIES_STATE_INVALID',
  'EVENT_SERIES_COMMAND_INVALID',
  'EVENT_SERIES_SCOPE_MISMATCH',
  'EVENT_SERIES_VERSION_STALE',
  'EVENT_SERIES_VERSION_EXHAUSTED',
  'EVENT_SERIES_GAME_UNKNOWN',
  'EVENT_SERIES_GAME_DUPLICATE',
  'EVENT_SERIES_GAME_LOCKED',
  'EVENT_SERIES_PHASE_INVALID',
  'EVENT_SERIES_ORDER_INVALID',
  'EVENT_SERIES_RUN_MISMATCH',
  'EVENT_SERIES_RUN_ALREADY_BOUND',
  'EVENT_SERIES_RESULT_NOT_FINAL',
  'EVENT_SERIES_RESULT_UNVERIFIED',
  'EVENT_SERIES_OUTCOME_MISMATCH',
  'EVENT_SERIES_RESULT_ALREADY_PINNED',
] as const;
export type EventSeriesErrorCode = (typeof EVENT_SERIES_ERROR_CODES)[number];

/** Code-only error: no input values, no state fragments. */
export class EventSeriesError extends Error {
  constructor(readonly code: EventSeriesErrorCode) {
    super(code);
    this.name = 'EventSeriesError';
  }
}

// ── Schemas ──────────────────────────────────────────────────

const IdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const VersionSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const PositiveIntSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const OrderModeSchema = z.enum(EVENT_SERIES_ORDER_MODES);
const CANONICAL_SLUGS: ReadonlySet<string> = new Set(Object.values(GAME_SLUGS));
const isCanonicalSlug = (slug: string): boolean => CANONICAL_SLUGS.has(slug) && resolveCanonicalSlug(slug) === slug;
const SlugSchema = z.string().refine(isCanonicalSlug);

const RunSchema = z.object({ roomId: IdSchema, runIndex: PositiveIntSchema, engineVersion: PositiveIntSchema }).strict();
const ResultRefSchema = z.object({ resultId: IdSchema, resultRevision: PositiveIntSchema }).strict();

/**
 * Entry shapes (design §12.5, invariants 3 to 5). run, playOrder, outcome and result are explicitly null (never absent) where they are not set.
 *  - SCHEDULED, SETUP: all four null.
 *  - ACTIVE: run and playOrder set, outcome and result null.
 *  - CLOSED: SKIPPED_BEFORE_START without run/playOrder/result; COMPLETED and ABORTED_WITH_VALID_RESULT with run, playOrder and pinned result;
 *    ABORTED_NO_RESULT with run and playOrder but result null.
 */
const entryBase = { eventGameId: IdSchema, gameSlug: SlugSchema };
const noRun = { playOrder: z.null(), run: z.null(), result: z.null() };
const ScheduledGameSchema = z.object({ ...entryBase, ...noRun, state: z.literal('SCHEDULED'), outcome: z.null() }).strict();
const PreparedGameSchema = z.object({ ...entryBase, ...noRun, state: z.literal('SETUP'), outcome: z.null() }).strict();
const ActiveGameSchema = z.object({
  ...entryBase, state: z.literal('ACTIVE'), playOrder: PositiveIntSchema, run: RunSchema, outcome: z.null(), result: z.null(),
}).strict();
const SkippedGameSchema = z.object({ ...entryBase, ...noRun, state: z.literal('CLOSED'), outcome: z.literal('SKIPPED_BEFORE_START') }).strict();
const ClosedWithResultSchema = z.object({
  ...entryBase, state: z.literal('CLOSED'), playOrder: PositiveIntSchema, run: RunSchema,
  outcome: z.enum(['COMPLETED', 'ABORTED_WITH_VALID_RESULT']), result: ResultRefSchema,
}).strict();
const ClosedNoResultSchema = z.object({
  ...entryBase, state: z.literal('CLOSED'), playOrder: PositiveIntSchema, run: RunSchema, outcome: z.literal('ABORTED_NO_RESULT'), result: z.null(),
}).strict();
const GameSchema = z.union([
  ScheduledGameSchema, PreparedGameSchema, ActiveGameSchema, SkippedGameSchema, ClosedWithResultSchema, ClosedNoResultSchema,
]);
export type EventSeriesGame = z.infer<typeof GameSchema>;

const ConfigSchema = z.object({ schemaVersion: z.literal(EVENT_SERIES_SCHEMA_VERSION), orderMode: OrderModeSchema }).strict();

export const EventSeriesStateSchema = z.object({
  kind: z.literal('EVENT_SERIES'),
  schemaVersion: z.literal(EVENT_SERIES_SCHEMA_VERSION),
  eventSeriesId: IdSchema,
  eventStateVersion: VersionSchema,
  phase: z.enum(['SETUP', 'ACTIVE', 'INTERMISSION']),
  orderMode: OrderModeSchema,
  config: ConfigSchema.nullable(),
  games: z.array(GameSchema),
}).strict();
export type EventSeriesState = z.infer<typeof EventSeriesStateSchema>;

const CreateSchema = z.object({ eventSeriesId: IdSchema, orderMode: OrderModeSchema }).strict();

const CloseOutcomeSchema = z.enum(['COMPLETED', 'ABORTED_WITH_VALID_RESULT', 'ABORTED_NO_RESULT']);

const base = { eventSeriesId: IdSchema, expectedVersion: VersionSchema };
const CommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ADD_GAME'), ...base, eventGameId: IdSchema, gameSlug: SlugSchema }).strict(),
  z.object({ type: z.literal('REMOVE_GAME'), ...base, eventGameId: IdSchema }).strict(),
  z.object({ type: z.literal('REORDER_GAMES'), ...base, orderedGameIds: z.array(IdSchema) }).strict(),
  z.object({ type: z.literal('START_EVENT'), ...base }).strict(),
  z.object({ type: z.literal('PREPARE_GAME'), ...base, eventGameId: IdSchema }).strict(),
  z.object({ type: z.literal('CANCEL_PREPARATION'), ...base, eventGameId: IdSchema }).strict(),
  z.object({ type: z.literal('SKIP_GAME'), ...base, eventGameId: IdSchema }).strict(),
  z.object({ type: z.literal('BIND_RUN'), ...base, eventGameId: IdSchema, roomId: IdSchema, runIndex: PositiveIntSchema }).strict(),
  // a missing outcome is reported as OUTCOME_MISMATCH (design §12.4), an unknown one as COMMAND_INVALID; the outcome is never derived from `aborted`
  z.object({ type: z.literal('CLOSE_GAME'), ...base, eventGameId: IdSchema, outcome: CloseOutcomeSchema.optional() }).strict(),
]);
export type EventSeriesCommand = z.infer<typeof CommandSchema>;

/** Trusted adapter input (design §12.2), read inside the transaction and never taken from the client. */
const RunFactSchema = z.object({
  roomId: IdSchema, runIndex: PositiveIntSchema, gameSlug: z.string().max(128), engineVersion: PositiveIntSchema,
}).strict();
const ResultFactSchema = z.object({
  roomId: IdSchema, runIndex: PositiveIntSchema, gameSlug: z.string().max(128), engineVersion: PositiveIntSchema,
  resultId: IdSchema, resultRevision: PositiveIntSchema,
  status: z.enum(['GAME_END', 'RESULT_REVIEW', 'FINALIZED']), aborted: z.boolean(), integrity: z.enum(['VERIFIED', 'REVIEW_REQUIRED']),
}).strict();
export type EventSeriesRunFact = z.infer<typeof RunFactSchema>;
export type EventSeriesResultFact = z.infer<typeof ResultFactSchema>;

function parseFact<S extends z.ZodTypeAny>(schema: S, raw: unknown): z.infer<S> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new EventSeriesError('EVENT_SERIES_COMMAND_INVALID');
  return parsed.data as z.infer<S>;
}

// ── Loading ──────────────────────────────────────────────────

const isCurrent = (game: EventSeriesGame): boolean => game.state === 'SETUP' || game.state === 'ACTIVE';
/** A game was played when it was closed with a bound run (skipped entries never had one). */
const isPlayed = (game: EventSeriesGame): boolean => game.state === 'CLOSED' && game.run !== null;

/** Strict load: structure first, then invariants 1 to 10 of design §12.5. A damaged state is rejected as a whole, never repaired. Returns a fresh copy. */
export function parseEventSeriesState(raw: unknown): EventSeriesState {
  const parsed = EventSeriesStateSchema.safeParse(raw);
  if (!parsed.success) throw new EventSeriesError('EVENT_SERIES_STATE_INVALID');
  const state = parsed.data;
  const invalid = () => new EventSeriesError('EVENT_SERIES_STATE_INVALID');
  // 1: unique entry ids, unique (roomId, runIndex) pairs, unique result ids
  if (new Set(state.games.map(game => game.eventGameId)).size !== state.games.length) throw invalid();
  const runKeys = state.games.flatMap(game => (game.run ? [JSON.stringify([game.run.roomId, game.run.runIndex])] : []));
  if (new Set(runKeys).size !== runKeys.length) throw invalid();
  const resultIds = state.games.flatMap(game => (game.result ? [game.result.resultId] : []));
  if (new Set(resultIds).size !== resultIds.length) throw invalid();
  // 7: config
  if (state.phase === 'SETUP') {
    // not started: no frozen config, every entry still planned
    if (state.config !== null || state.games.some(game => game.state !== 'SCHEDULED')) throw invalid();
  } else if (state.config === null || state.config.orderMode !== state.orderMode) {
    throw invalid();
  }
  // 2: at most one current entry (prepared or running)
  const current = state.games.filter(isCurrent);
  if (current.length > 1) throw invalid();
  // 6: playOrder is gapless 1..n; a running entry carries the highest value
  const orders = state.games.flatMap(game => (game.playOrder !== null ? [game.playOrder] : [])).sort((a, b) => a - b);
  if (orders.some((order, index) => order !== index + 1)) throw invalid();
  const running = current[0];
  if (running && running.state === 'ACTIVE' && running.playOrder !== orders.length) throw invalid();
  // 8 and 9: INTERMISSION needs a played game and no current entry; ACTIVE needs a current entry or no played game yet
  const played = state.games.some(isPlayed);
  if (state.phase === 'INTERMISSION' && (current.length > 0 || !played)) throw invalid();
  if (state.phase === 'ACTIVE' && current.length === 0 && played) throw invalid();
  // 10: FIXED_ORDER: nothing planned may stand before the current entry
  const currentIndex = state.games.findIndex(isCurrent);
  if (state.orderMode === 'FIXED_ORDER' && currentIndex >= 0 && state.games.slice(0, currentIndex).some(game => game.state === 'SCHEDULED')) throw invalid();
  return state;
}

// ── Transitions ──────────────────────────────────────────────

/** Creates a new event in SETUP at version 1 with an empty programme. `orderMode` is required; there is no default. */
export function createEventSeries(raw: unknown): EventSeriesState {
  const parsed = CreateSchema.safeParse(raw);
  if (!parsed.success) throw new EventSeriesError('EVENT_SERIES_COMMAND_INVALID');
  return parseEventSeriesState({
    kind: 'EVENT_SERIES',
    schemaVersion: EVENT_SERIES_SCHEMA_VERSION,
    eventSeriesId: parsed.data.eventSeriesId,
    eventStateVersion: 1,
    phase: 'SETUP',
    orderMode: parsed.data.orderMode,
    config: null,
    games: [],
  });
}

/**
 * Applies one command. Check order: stored state → command shape → event id → version → entry → entry state → phase → order → facts → free version step.
 * `rawFacts` is the trusted adapter input: a RunFact for BIND_RUN, a ResultFact for CLOSE_GAME; any other command refuses a supplied fact.
 * Success returns a NEW state with `eventStateVersion + 1`; the input is untouched. Any error leaves everything unchanged.
 */
export function applyEventSeriesCommand(rawState: unknown, rawCommand: unknown, rawFacts?: unknown): EventSeriesState {
  const state = parseEventSeriesState(rawState);
  const parsed = CommandSchema.safeParse(rawCommand);
  if (!parsed.success) throw new EventSeriesError('EVENT_SERIES_COMMAND_INVALID');
  const command = parsed.data;
  if (rawFacts !== undefined && command.type !== 'BIND_RUN' && command.type !== 'CLOSE_GAME') throw new EventSeriesError('EVENT_SERIES_COMMAND_INVALID');
  if (command.eventSeriesId !== state.eventSeriesId) throw new EventSeriesError('EVENT_SERIES_SCOPE_MISMATCH');
  if (command.expectedVersion !== state.eventStateVersion) throw new EventSeriesError('EVENT_SERIES_VERSION_STALE');

  let games: EventSeriesGame[] = state.games;
  let phase = state.phase;
  let config = state.config;
  const find = (eventGameId: string): EventSeriesGame => {
    const entry = state.games.find(game => game.eventGameId === eventGameId);
    if (!entry) throw new EventSeriesError('EVENT_SERIES_GAME_UNKNOWN');
    return entry;
  };
  const replace = (eventGameId: string, next: EventSeriesGame): EventSeriesGame[] => state.games.map(game => (game.eventGameId === eventGameId ? next : game));
  switch (command.type) {
    case 'ADD_GAME': {
      if (state.games.some(game => game.eventGameId === command.eventGameId)) throw new EventSeriesError('EVENT_SERIES_GAME_DUPLICATE');
      games = [...state.games, {
        eventGameId: command.eventGameId, gameSlug: command.gameSlug, state: 'SCHEDULED', playOrder: null, run: null, outcome: null, result: null,
      }];
      break;
    }
    case 'REMOVE_GAME': {
      const entry = state.games.find(game => game.eventGameId === command.eventGameId);
      if (!entry) throw new EventSeriesError('EVENT_SERIES_GAME_UNKNOWN');
      if (entry.state !== 'SCHEDULED') throw new EventSeriesError('EVENT_SERIES_GAME_LOCKED');
      games = state.games.filter(game => game.eventGameId !== command.eventGameId);
      break;
    }
    case 'REORDER_GAMES': {
      const byId = new Map(state.games.filter(game => game.state === 'SCHEDULED').map(game => [game.eventGameId, game] as const));
      const ids = command.orderedGameIds;
      // exactly one permutation of the SCHEDULED ids: same size, no duplicate, nothing unknown (prepared / closed ids are unknown here)
      if (ids.length !== byId.size || new Set(ids).size !== ids.length || ids.some(id => !byId.has(id))) throw new EventSeriesError('EVENT_SERIES_ORDER_INVALID');
      // only the slots of SCHEDULED entries are refilled; all other entries keep their position
      let cursor = 0;
      games = state.games.map(game => (game.state === 'SCHEDULED' ? byId.get(ids[cursor++]!)! : game));
      break;
    }
    case 'START_EVENT': {
      if (state.phase !== 'SETUP') throw new EventSeriesError('EVENT_SERIES_PHASE_INVALID');
      phase = 'ACTIVE';
      config = { schemaVersion: EVENT_SERIES_SCHEMA_VERSION, orderMode: state.orderMode };
      break;
    }
    case 'PREPARE_GAME': {
      const entry = find(command.eventGameId);
      if (entry.state !== 'SCHEDULED') throw new EventSeriesError('EVENT_SERIES_GAME_LOCKED');
      // allowed after the start, also from INTERMISSION; any prepared or running entry blocks it
      if (state.phase === 'SETUP' || state.games.some(isCurrent)) throw new EventSeriesError('EVENT_SERIES_PHASE_INVALID');
      if (state.orderMode === 'FIXED_ORDER' && state.games.find(game => game.state === 'SCHEDULED')?.eventGameId !== entry.eventGameId) {
        throw new EventSeriesError('EVENT_SERIES_ORDER_INVALID');
      }
      games = replace(entry.eventGameId, { ...entry, state: 'SETUP' });
      phase = 'ACTIVE';
      break;
    }
    case 'CANCEL_PREPARATION': {
      const entry = find(command.eventGameId);
      if (entry.state !== 'SETUP') throw new EventSeriesError('EVENT_SERIES_GAME_LOCKED');
      // back to INTERMISSION when a game was already played, otherwise the event simply stays ACTIVE (invariants 8 and 9)
      games = replace(entry.eventGameId, { ...entry, state: 'SCHEDULED' });
      phase = state.games.some(isPlayed) ? 'INTERMISSION' : 'ACTIVE';
      break;
    }
    case 'SKIP_GAME': {
      const entry = find(command.eventGameId);
      if (entry.state !== 'SCHEDULED') throw new EventSeriesError('EVENT_SERIES_GAME_LOCKED');
      if (state.phase === 'SETUP') throw new EventSeriesError('EVENT_SERIES_PHASE_INVALID');
      games = replace(entry.eventGameId, { ...entry, state: 'CLOSED', outcome: 'SKIPPED_BEFORE_START' });
      break;
    }
    case 'BIND_RUN': {
      const entry = find(command.eventGameId);
      if (entry.state !== 'SETUP') throw new EventSeriesError('EVENT_SERIES_GAME_LOCKED');
      if (state.phase !== 'ACTIVE') throw new EventSeriesError('EVENT_SERIES_PHASE_INVALID');
      const fact = parseFact(RunFactSchema, rawFacts);
      // First verify the run identity. A previously bound run stays bound even when the new entry has a different slug.
      if (fact.roomId !== command.roomId || fact.runIndex !== command.runIndex) {
        throw new EventSeriesError('EVENT_SERIES_RUN_MISMATCH');
      }
      if (state.games.some(game => game.run?.roomId === fact.roomId && game.run.runIndex === fact.runIndex)) throw new EventSeriesError('EVENT_SERIES_RUN_ALREADY_BOUND');
      if (fact.gameSlug !== entry.gameSlug) throw new EventSeriesError('EVENT_SERIES_RUN_MISMATCH');
      const playOrder = state.games.filter(game => game.playOrder !== null).length + 1;
      games = replace(entry.eventGameId, {
        eventGameId: entry.eventGameId, gameSlug: entry.gameSlug, state: 'ACTIVE', playOrder,
        run: { roomId: fact.roomId, runIndex: fact.runIndex, engineVersion: fact.engineVersion }, outcome: null, result: null,
      });
      break;
    }
    case 'CLOSE_GAME': {
      const entry = find(command.eventGameId);
      if (entry.state !== 'ACTIVE') throw new EventSeriesError('EVENT_SERIES_GAME_LOCKED');
      if (state.phase !== 'ACTIVE') throw new EventSeriesError('EVENT_SERIES_PHASE_INVALID');
      const fact = parseFact(ResultFactSchema, rawFacts);
      if (fact.roomId !== entry.run.roomId || fact.runIndex !== entry.run.runIndex || fact.gameSlug !== entry.gameSlug || fact.engineVersion !== entry.run.engineVersion) {
        throw new EventSeriesError('EVENT_SERIES_RUN_MISMATCH');
      }
      if (fact.status !== 'FINALIZED') throw new EventSeriesError('EVENT_SERIES_RESULT_NOT_FINAL');
      if (fact.integrity !== 'VERIFIED') throw new EventSeriesError('EVENT_SERIES_RESULT_UNVERIFIED');
      // the outcome is explicit and must agree with `aborted`; it is never guessed
      const outcome = command.outcome;
      if (outcome === undefined || (fact.aborted ? outcome === 'COMPLETED' : outcome !== 'COMPLETED')) throw new EventSeriesError('EVENT_SERIES_OUTCOME_MISMATCH');
      const common = { eventGameId: entry.eventGameId, gameSlug: entry.gameSlug, state: 'CLOSED' as const, playOrder: entry.playOrder, run: entry.run };
      if (outcome === 'ABORTED_NO_RESULT') {
        games = replace(entry.eventGameId, { ...common, outcome, result: null });
      } else {
        // a result is pinned once: the same result id must not count for a second entry
        if (state.games.some(game => game.result?.resultId === fact.resultId)) throw new EventSeriesError('EVENT_SERIES_RESULT_ALREADY_PINNED');
        games = replace(entry.eventGameId, { ...common, outcome, result: { resultId: fact.resultId, resultRevision: fact.resultRevision } });
      }
      phase = 'INTERMISSION';
      break;
    }
  }

  const next = state.eventStateVersion + 1;
  if (!Number.isSafeInteger(next)) throw new EventSeriesError('EVENT_SERIES_VERSION_EXHAUSTED');
  // the result passes the same strict loader as a stored state (fresh copy, invariants re-checked)
  return parseEventSeriesState({ ...state, phase, config, eventStateVersion: next, games });
}
