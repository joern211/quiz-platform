// INDEPENDENT FOLLOW-UP PROBES (PR #41, re-check of 06.11.2026 at head 334ca74), adopted as regression tests for N11-R1 and N11-R2. The two test bodies and their
// expectations are the reviewer's, unchanged; only unused imports / helpers copied from boardState.test.ts were removed (lint). EXPLICIT TEST GEOMETRY, no game rule.
import { describe, expect, it } from 'vitest';
import { type BoardGeometry, type BoardMoveIntent } from '@quiz/shared/board';
import { DICE_CONFIG_SINGLE_D6 } from '@quiz/shared/dice';
import { boardActionArgsFromIntent, moveFigure, parseBoardState, prepareBoard, projectBoard, readBoardMoveIntent, type BoardPolicy, type BoardState } from './boardState.js';
import { openDiceTurn, rollDice, type DiceTurnState } from './diceTurn.js';
import { currentTurnHolder, prepareTurnSequence, startTurnSequence, turnSequenceScopeOf, type TurnEligibility, type TurnSequenceState } from './turnSequence.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Draft = any;

const BASE = { runIndex: 1, sequenceId: 'seq-1', rosterRevision: 'roster-1' };
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

// ── TEST GEOMETRY (explicit configuration for the proofs, NOT a platform default) ─────────────
// a: sa t1 t2 t3 t4 ha     b: sb t3 t4 t5 t6 hb     the ring fields t3 and t4 are shared; capacity 1 on the ring, 2 on start and home fields.
const GEOMETRY: BoardGeometry = {
  fields: [
    { id: 'sa', capacity: 2 }, { id: 'sb', capacity: 2 }, { id: 't1', capacity: 1 }, { id: 't2', capacity: 1 }, { id: 't3', capacity: 1 }, { id: 't4', capacity: 1 },
    { id: 't5', capacity: 1 }, { id: 't6', capacity: 1 }, { id: 'ha', capacity: 2 }, { id: 'hb', capacity: 2 },
  ],
  routes: [
    { ownerId: 'a', route: ['sa', 't1', 't2', 't3', 't4', 'ha'] },
    { ownerId: 'b', route: ['sb', 't3', 't4', 't5', 't6', 'hb'] },
  ],
};
const FIGURES = [{ id: 'a1', ownerId: 'a' }, { id: 'a2', ownerId: 'a' }, { id: 'b1', ownerId: 'b' }, { id: 'b2', ownerId: 'b' }];
const ALLOW: BoardPolicy = { capture: 'ALLOWED' };
const OPEN_GATE = { admitted: true, phaseOpen: true, paused: false };

const level = (activeIds: string[], version: number, trackId: string, knownIds: string[], runIndex = BASE.runIndex) => ({ runIndex, trackId, rosterRevision: 'track-roster-1', version, knownIds, activeIds });
const KNOWN_PLAYERS = ['a', 'b', 'c', 'd'];
const KNOWN_TEAMS = ['T1', 'T2'];
const KNOWN_MEMBERS = ['A', 'B', 'C', 'D'];
const pel = (actors: string[], version = 1): TurnEligibility => ({ actors: level(actors, version, 'players-track', KNOWN_PLAYERS), members: null });
const tel = (teams: string[], members: string[], version = 1): TurnEligibility => ({ actors: level(teams, version, 'teams-track', KNOWN_TEAMS), members: level(members, version, 'members-track', KNOWN_MEMBERS) });
const everyone = (seq: TurnSequenceState, version = 1): TurnEligibility => (seq.unit === 'PLAYER' ? pel(seq.order, version) : tel(seq.order, seq.teams!.flatMap(t => t.members), version));
const sc = (seq: TurnSequenceState) => turnSequenceScopeOf(seq);

interface World { seq: TurnSequenceState; dice: DiceTurnState; board: BoardState }
const playerSequence = (): TurnSequenceState => {
  const prepared = prepareTurnSequence({ ...BASE, unit: 'PLAYER', mode: 'FIXED', order: ['a', 'b', 'c'] });
  return startTurnSequence(prepared, { scope: sc(prepared), expectedVersion: 0, eligibility: pel(['a', 'b', 'c']) }).state;
};
const callerOf = (seq: TurnSequenceState) => { const h = currentTurnHolder(seq)!; return { role: 'PLAYER' as const, participantId: h.playerId, teamId: h.teamId }; };
const openDice = (seq: TurnSequenceState, diceId = 'dice-1') => openDiceTurn({ scope: sc(seq), diceId, config: DICE_CONFIG_SINGLE_D6, sequence: seq, expectedTurnNumber: seq.turnNumber });
/** a roll with a KNOWN face (the random source is replaced; the board never draws) */
const rollWith = (dice: DiceTurnState, seq: TurnSequenceState, face: number): DiceTurnState => rollDice(dice, {
  scope: sc(seq), diceId: dice.diceId, sequence: seq, expectedTurnNumber: seq.turnNumber, expectedSequenceVersion: seq.version, expectedVersion: dice.version, expectedRollCount: dice.rollCount,
  caller: callerOf(seq), gate: OPEN_GATE, eligibility: everyone(seq), source: () => face,
}).state;
/** Builds a world: the sequence, the dice of turn 1 rolled with `face`, and a board whose figures stand where `at` says (default: all on their start). */
function world(face: number, at: Record<string, string> = {}, geometry: BoardGeometry = GEOMETRY): World {
  const seq = playerSequence();
  const dice = rollWith(openDice(seq), seq, face);
  const fresh = prepareBoard({ scope: sc(seq), boardId: 'board-1', geometry, figures: FIGURES, sequence: seq });
  const board = parseBoardState({ ...fresh, figures: fresh.figures.map(f => ({ ...f, at: at[f.id] ?? f.at })) });
  return { seq, dice, board };
}
/** The intent a UI would send: the ORIGIN is what the client was shown, figure and target are its choice. */
const intentFor = (w: World, figureId: string, to: string, over: Draft = {}): BoardMoveIntent => ({
  scope: sc(w.seq), boardId: w.board.boardId, turnNumber: w.seq.turnNumber, sequenceVersion: w.seq.version, boardVersion: w.board.version,
  diceId: w.dice.diceId, diceVersion: w.dice.version, rollCount: w.dice.rollCount, figureId, to, ...over,
});
/** The stand-in of an adapter's last steps: validate the intent, take the ORIGIN from it, add only the trusted facts. */
function move(w: World, intent: unknown, over: Draft = {}, policy: BoardPolicy = ALLOW) {
  const parsed = readBoardMoveIntent(intent);
  return moveFigure(w.board, { ...boardActionArgsFromIntent(parsed), sequence: w.seq, dice: w.dice, caller: callerOf(w.seq), gate: OPEN_GATE, eligibility: everyone(w.seq), policy, ...over });
}
const positions = (state: BoardState) => Object.fromEntries(state.figures.map(f => [f.id, f.at]));

describe('independent N11 follow-up capture consistency', () => {
  it('refuses a projection whose last move and exact consumed roll disagree about steps', () => {
    const w = world(3);
    const moved = move(w, intentFor(w, 'a1', 't3')).state;
    const corruptedDice = { ...w.dice, values: [1] };
    expect(() => projectBoard({ role: 'PLAYER', participantId: 'a', teamId: null }, moved, { scope: sc(w.seq), sequence: w.seq, dice: corruptedDice, policy: ALLOW, release: 'FIGURES', stateVersion: 10 })).toThrow('BOARD_STATE_INVALID');
  });
  it('refuses a last capture that leaves another figure on the target', () => {
    const geometry = clone(GEOMETRY);
    geometry.fields.find(f => f.id === 't3')!.capacity = 2;
    const w = world(3, { b1: 't3', b2: 't3' }, geometry);
    const moved = move(w, intentFor(w, 'a1', 't3')).state;
    expect(positions(moved)).toEqual({ a1: 't3', a2: 'sa', b1: 'sb', b2: 'sb' });
    const corrupted = { ...moved, figures: moved.figures.map(f => f.id === 'a2' ? { ...f, at: 't3' } : f) };
    expect(() => parseBoardState(corrupted)).toThrow('BOARD_STATE_INVALID');
  });
});
