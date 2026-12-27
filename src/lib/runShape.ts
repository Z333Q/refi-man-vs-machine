// ─── Run shape ────────────────────────────────────────────────────────────────
// A run is not a flat list of checkpoints. It has acts (the arena's phases, in
// the order they were authored), a place where each act closes, and a decision
// that cost the most. The screens used to treat every checkpoint the same, so
// a 22 checkpoint arena read as 22 repetitions with no place to stop.
//
// Everything here is pure and derived from authored content plus the committed
// decisions. Nothing is stored, so a replayed run has the same shape by
// construction (docs/PLAN-run-shape.md).

import type { ActionCode, ArenaId, CheckpointPhase } from './gameTypes';
import { getArena, getCheckpoint } from './arenas';

/** The fields of a committed decision this module reads. Live and recorded decisions both satisfy it. */
export interface PlayedDecision {
  checkpointSequence: number;
  actionCode: ActionCode;
  scoreContribution: number;
  machineActionCode: ActionCode;
}

// ─── Acts ─────────────────────────────────────────────────────────────────────

/** An arena shorter than this is one sitting and gets no act breaks. */
export const ACT_BREAK_MIN_CHECKPOINTS = 10;
/** An act this short closes without ceremony: a recap of one decision is the decision. */
export const ACT_BREAK_MIN_LENGTH = 2;

export interface Act {
  /** 1-based position in the arena. */
  index: number;
  phase: CheckpointPhase;
  first: number;
  last: number;
}

export function phaseLabel(phase: CheckpointPhase): string {
  return phase.replace(/_/g, ' ');
}

/** The arena's acts: consecutive checkpoints that share a phase. */
export function acts(arenaId: ArenaId): Act[] {
  const out: Act[] = [];
  for (const cp of getArena(arenaId)?.checkpoints ?? []) {
    const open = out[out.length - 1];
    if (open && open.phase === cp.phase && cp.sequence === open.last + 1) {
      open.last = cp.sequence;
    } else {
      out.push({ index: out.length + 1, phase: cp.phase, first: cp.sequence, last: cp.sequence });
    }
  }
  return out;
}

/** Whether this arena is long enough to be played in acts. */
export function playedInActs(arenaId: ArenaId): boolean {
  return (getArena(arenaId)?.checkpoints.length ?? 0) >= ACT_BREAK_MIN_CHECKPOINTS;
}

export interface ActBreak {
  closed: Act;
  next: Act;
  actCount: number;
}

/**
 * The act break that follows this checkpoint, if there is one.
 *
 * Null on the final checkpoint (the run's ending is its own moment), in short
 * arenas, and after an act too short to recap.
 */
export function actBreakAfter(arenaId: ArenaId, sequence: number): ActBreak | null {
  if (!playedInActs(arenaId)) return null;
  const all = acts(arenaId);
  const i = all.findIndex(a => a.last === sequence);
  if (i < 0 || i === all.length - 1) return null;
  const closed = all[i];
  if (closed.last - closed.first + 1 < ACT_BREAK_MIN_LENGTH) return null;
  return { closed, next: all[i + 1], actCount: all.length };
}

export interface ActLine extends Act {
  /** Checkpoints of this act the player has committed. */
  played: number;
  /** Sum of the player's checkpoint scores across those checkpoints. */
  points: number;
  /** Sum of the published par across the same checkpoints. */
  par: number;
  /** Decisions that were not HOLD. A count, never a score (rule 6). */
  trades: number;
  machineTrades: number;
}

/** What the player did in one act. Checkpoints not yet committed are not counted on either side. */
export function actLine(arenaId: ArenaId, act: Act, decisions: readonly PlayedDecision[]): ActLine {
  const line: ActLine = { ...act, played: 0, points: 0, par: 0, trades: 0, machineTrades: 0 };
  for (const d of decisions) {
    if (d.checkpointSequence < act.first || d.checkpointSequence > act.last) continue;
    line.played += 1;
    line.points += d.scoreContribution;
    line.par += getCheckpoint(arenaId, d.checkpointSequence)?.machinePar ?? 0;
    if (d.actionCode !== 'HOLD') line.trades += 1;
    if (d.machineActionCode !== 'HOLD') line.machineTrades += 1;
  }
  return line;
}

/** Every act the player has committed at least one checkpoint in, in order. */
export function actLines(arenaId: ArenaId, decisions: readonly PlayedDecision[]): ActLine[] {
  return acts(arenaId)
    .map(a => actLine(arenaId, a, decisions))
    .filter(l => l.played > 0);
}

/** A margin against par, stated as plain fact. A one point margin reads like a fifteen point one (61A). */
export function parMargin(points: number, par: number): string {
  const delta = Math.round(points - par);
  if (delta === 0) return 'AT PAR';
  return delta > 0 ? `${delta} OVER PAR` : `${-delta} UNDER PAR`;
}

// ─── The thesis question ──────────────────────────────────────────────────────

/**
 * Whether the decision just committed (the last one) should be asked WHY.
 *
 * Asked after every commit, the question became a tax: most answers were the
 * same chip pressed again, or the timeout. It is asked when the answer can be
 * news: the first decision of a run, a stance that differs from the last one,
 * and the first decision of a new phase or a regime change, where holding the
 * same stance is itself a claim worth stating.
 *
 * A decision that is not asked records no thesis at all. That is different
 * from THESIS_UNSTATED, which means the player was asked and declined.
 */
export function thesisDue(
  arenaId: ArenaId,
  decisions: readonly Pick<PlayedDecision, 'checkpointSequence' | 'actionCode'>[],
): boolean {
  const last = decisions[decisions.length - 1];
  if (!last) return false;
  const prev = decisions[decisions.length - 2];
  if (!prev) return true;
  if (prev.actionCode !== last.actionCode) return true;

  const cp = getCheckpoint(arenaId, last.checkpointSequence);
  if (!cp) return true;
  if (cp.isRegimeChange) return true;
  return getCheckpoint(arenaId, prev.checkpointSequence)?.phase !== cp.phase;
}

// ─── The biggest gap ──────────────────────────────────────────────────────────

export interface Gap {
  sequence: number;
  phase: CheckpointPhase;
  crisisDay: string;
  signalTitle: string;
  /** Points under par at that checkpoint. Always positive. */
  shortfall: number;
}

/**
 * The single decision that fell furthest short of par.
 *
 * Null when no decision fell short: a run with nothing under par has no gap to
 * name, and an autopsy that invents one is worse than one that says so. Ties
 * go to the earliest checkpoint, so the answer is stable across replays.
 */
export function biggestGap(arenaId: ArenaId, decisions: readonly PlayedDecision[]): Gap | null {
  let gap: Gap | null = null;
  for (const d of decisions) {
    const cp = getCheckpoint(arenaId, d.checkpointSequence);
    if (!cp) continue;
    const shortfall = Math.round(cp.machinePar - d.scoreContribution);
    if (shortfall <= 0) continue;
    if (!gap || shortfall > gap.shortfall) {
      gap = {
        sequence: cp.sequence, phase: cp.phase, crisisDay: cp.crisisDay,
        signalTitle: cp.signalTitle, shortfall,
      };
    }
  }
  return gap;
}

/** `CP07 · PANIC · 14 UNDER PAR` */
export function gapLine(gap: Gap): string {
  return `CP${String(gap.sequence).padStart(2, '0')} · ${phaseLabel(gap.phase)} · ${gap.shortfall} UNDER PAR`;
}
