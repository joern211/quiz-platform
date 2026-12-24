// ============================================================
// N12B1/N12B2 — Event series: SETUP and ACTIVE phase, start and game preparation (pure domain, SERVER-PRIVATE)
//
// A small, validated, serialisable event state: identity, an EXPLICIT order mode, a programme of games and a version counter. Transitions:
// create (version 1), ADD_GAME, REMOVE_GAME, REORDER_GAMES, START_EVENT, PREPARE_GAME, CANCEL_PREPARATION, SKIP_GAME. Every accepted command checks the
// event id, `expectedVersion`, the command shape and the loaded state invariants, and raises the version exactly once. A refused command changes nothing;
// the input state is never mutated.
//
// NOT part of this module (open, later N12B packages): BIND_RUN, CLOSE_GAME, the phase INTERMISSION, game state ACTIVE, outcomes other than
// SKIPPED_BEFORE_START, runs, results, points, persistence, API, socket, UI. This is NOT an event engine and nothing calls it.
// There is NO default for `orderMode`. No clock, no randomness, no database here.
// ============================================================

import { z } from 'zod';
import { GAME_SLUGS, resolveCanonicalSlug } from '@quiz/shared';

export const EVENT_SERIES_SCHEMA_VERSION = 1 as const;
export const EVENT_SERIES_ORDER_MODES = ['FIXED_ORDER', 'FLEXIBLE_ORDER'] as const;
export type EventSeriesOrderMode = (typeof EVENT_SERIES_ORDER_MODES)[number];

/** Error codes of the SETUP subset (names from N12A design §12.4). Later packages add the remaining codes. */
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
const OrderModeSchema = z.enum(EVENT_SERIES_ORDER_MODES);
const CANONICAL_SLUGS: ReadonlySet<string> = new Set(Object.values(GAME_SLUGS));
const isCanonicalSlug = (slug: string): boolean => CANONICAL_SLUGS.has(slug) && resolveCanonicalSlug(slug) === slug;
const SlugSchema = z.string().refine(isCanonicalSlug);

/**
 * Reachable entries in this package: SCHEDULED, SETUP (prepared, no run yet) and CLOSED with SKIPPED_BEFORE_START.
 * run, playOrder, outcome and result are explicitly null (never absent) unless the outcome is set (CLOSED).
 */
const entryBase = { eventGameId: IdSchema, gameSlug: SlugSchema, playOrder: z.null(), run: z.null(), result: z.null() };
const ScheduledGameSchema = z.object({ ...entryBase, state: z.literal('SCHEDULED'), outcome: z.null() }).strict();
const PreparedGameSchema = z.object({ ...entryBase, state: z.literal('SETUP'), outcome: z.null() }).strict();
const SkippedGameSchema = z.object({ ...entryBase, state: z.literal('CLOSED'), outcome: z.literal('SKIPPED_BEFORE_START') }).strict();
const GameSchema = z.discriminatedUnion('state', [ScheduledGameSchema, PreparedGameSchema, SkippedGameSchema]);
export type EventSeriesGame = z.infer<typeof GameSchema>;

const ConfigSchema = z.object({ schemaVersion: z.literal(EVENT_SERIES_SCHEMA_VERSION), orderMode: OrderModeSchema }).strict();

export const EventSeriesStateSchema = z.object({
  kind: z.literal('EVENT_SERIES'),
  schemaVersion: z.literal(EVENT_SERIES_SCHEMA_VERSION),
  eventSeriesId: IdSchema,
  eventStateVersion: VersionSchema,
  phase: z.enum(['SETUP', 'ACTIVE']),
  orderMode: OrderModeSchema,
  config: ConfigSchema.nullable(),
  games: z.array(GameSchema),
}).strict();
export type EventSeriesState = z.infer<typeof EventSeriesStateSchema>;

const CreateSchema = z.object({ eventSeriesId: IdSchema, orderMode: OrderModeSchema }).strict();

const base = { eventSeriesId: IdSchema, expectedVersion: VersionSchema };
const CommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ADD_GAME'), ...base, eventGameId: IdSchema, gameSlug: SlugSchema }).strict(),
  z.object({ type: z.literal('REMOVE_GAME'), ...base, eventGameId: IdSchema }).strict(),
  z.object({ type: z.literal('REORDER_GAMES'), ...base, orderedGameIds: z.array(IdSchema) }).strict(),
  z.object({ type: z.literal('START_EVENT'), ...base }).strict(),
  z.object({ type: z.literal('PREPARE_GAME'), ...base, eventGameId: IdSchema }).strict(),
  z.object({ type: z.literal('CANCEL_PREPARATION'), ...base, eventGameId: IdSchema }).strict(),
  z.object({ type: z.literal('SKIP_GAME'), ...base, eventGameId: IdSchema }).strict(),
]);
export type EventSeriesCommand = z.infer<typeof CommandSchema>;

// ── Loading ──────────────────────────────────────────────────

/** Strict load: structure first, then invariants. A damaged state is rejected as a whole, never repaired. Returns a fresh copy. */
export function parseEventSeriesState(raw: unknown): EventSeriesState {
  const parsed = EventSeriesStateSchema.safeParse(raw);
  if (!parsed.success) throw new EventSeriesError('EVENT_SERIES_STATE_INVALID');
  const state = parsed.data;
  const invalid = () => new EventSeriesError('EVENT_SERIES_STATE_INVALID');
  if (new Set(state.games.map(game => game.eventGameId)).size !== state.games.length) throw invalid();
  if (state.phase === 'SETUP') {
    // not started: no frozen config, every entry still planned
    if (state.config !== null || state.games.some(game => game.state !== 'SCHEDULED')) throw invalid();
  } else if (state.config === null || state.config.orderMode !== state.orderMode) {
    throw invalid();
  }
  // at most one current (prepared) entry
  const currentIndex = state.games.findIndex(game => game.state === 'SETUP');
  if (state.games.filter(game => game.state === 'SETUP').length > 1) throw invalid();
  // FIXED_ORDER: nothing planned may stand before the current entry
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
 * Applies one command. Check order: stored state → command shape → event id → version → entry → order → free version step.
 * Success returns a NEW state with `eventStateVersion + 1`; the input is untouched. Any error leaves everything unchanged.
 */
export function applyEventSeriesCommand(rawState: unknown, rawCommand: unknown): EventSeriesState {
  const state = parseEventSeriesState(rawState);
  const parsed = CommandSchema.safeParse(rawCommand);
  if (!parsed.success) throw new EventSeriesError('EVENT_SERIES_COMMAND_INVALID');
  const command = parsed.data;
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
      if (state.phase !== 'ACTIVE' || state.games.some(game => game.state === 'SETUP')) throw new EventSeriesError('EVENT_SERIES_PHASE_INVALID');
      if (state.orderMode === 'FIXED_ORDER' && state.games.find(game => game.state === 'SCHEDULED')?.eventGameId !== entry.eventGameId) {
        throw new EventSeriesError('EVENT_SERIES_ORDER_INVALID');
      }
      games = replace(entry.eventGameId, { ...entry, state: 'SETUP' });
      break;
    }
    case 'CANCEL_PREPARATION': {
      const entry = find(command.eventGameId);
      if (entry.state !== 'SETUP') throw new EventSeriesError('EVENT_SERIES_GAME_LOCKED');
      // no game has been played in this scope, so the phase stays ACTIVE (INTERMISSION is not reachable yet)
      games = replace(entry.eventGameId, { ...entry, state: 'SCHEDULED' });
      break;
    }
    case 'SKIP_GAME': {
      const entry = find(command.eventGameId);
      if (entry.state !== 'SCHEDULED') throw new EventSeriesError('EVENT_SERIES_GAME_LOCKED');
      if (state.phase !== 'ACTIVE') throw new EventSeriesError('EVENT_SERIES_PHASE_INVALID');
      games = replace(entry.eventGameId, { ...entry, state: 'CLOSED', outcome: 'SKIPPED_BEFORE_START' });
      break;
    }
  }

  const next = state.eventStateVersion + 1;
  if (!Number.isSafeInteger(next)) throw new EventSeriesError('EVENT_SERIES_VERSION_EXHAUSTED');
  // the result passes the same strict loader as a stored state (fresh copy, invariants re-checked)
  return parseEventSeriesState({ ...state, phase, config, eventStateVersion: next, games });
}
