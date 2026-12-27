import { test } from 'node:test';
import assert from 'node:assert/strict';
import './arenaIndex';
import { allArenas, getCheckpoint } from './arenas';
import type { ActionCode, ArenaId, CheckpointData } from './gameTypes';
import {
  acts, actBreakAfter, actLine, actLines, biggestGap, gapLine, parMargin, playedInActs, thesisDue,
  type ActBreak, type PlayedDecision,
} from './runShape';

const COVID: ArenaId = 'covid_black_swan';

function decision(arenaId: ArenaId, sequence: number, action: ActionCode, vsPar = 0, machine: ActionCode = 'HOLD'): PlayedDecision {
  const par = getCheckpoint(arenaId, sequence)!.machinePar;
  return { checkpointSequence: sequence, actionCode: action, scoreContribution: par + vsPar, machineActionCode: machine };
}

test('acts cover every checkpoint exactly once, in order', () => {
  for (const arena of allArenas()) {
    const all = acts(arena.id);
    assert.equal(all[0].first, 1);
    assert.equal(all[all.length - 1].last, arena.checkpoints.length);
    all.forEach((a, i) => {
      assert.equal(a.index, i + 1);
      if (i > 0) assert.equal(a.first, all[i - 1].last + 1);
      for (let s = a.first; s <= a.last; s++) assert.equal(getCheckpoint(arena.id, s)!.phase, a.phase);
    });
  }
});

test('a phase that returns later is a new act, not the old one reopened', () => {
  const phases = acts('recovery_trap').map(a => a.phase);
  assert.ok(phases.length > new Set(phases).size);
});

test('only an arena long enough to need a stopping point is played in acts', () => {
  assert.equal(playedInActs(COVID), true);
  for (const id of ['recovery_trap', 'inflation_shift', 'banking_stress', 'taco_protocol'] as ArenaId[]) {
    assert.equal(playedInActs(id), false);
    for (const cp of allArenas().find(a => a.id === id)!.checkpoints) {
      assert.equal(actBreakAfter(id, cp.sequence), null);
    }
  }
});

test('COVID breaks where its phases close, never mid-act and never at the end', () => {
  const total = allArenas().find(a => a.id === COVID)!.checkpoints.length;
  const breaks: number[] = [];
  for (let s = 1; s <= total; s++) if (actBreakAfter(COVID, s)) breaks.push(s);

  assert.ok(breaks.length >= 3, 'a 22 checkpoint arena has several stopping points');
  assert.ok(!breaks.includes(total), 'the ending is not an act break');
  for (const s of breaks) {
    const b: ActBreak = actBreakAfter(COVID, s)!;
    assert.equal(b.closed.last, s);
    assert.equal(b.next.first, s + 1);
    assert.notEqual(getCheckpoint(COVID, s)!.phase, getCheckpoint(COVID, s + 1)!.phase);
    assert.ok(b.closed.last - b.closed.first >= 1, 'a one checkpoint act closes without a recap');
  }
});

test('an act line counts only what was committed, on both sides', () => {
  const first = acts(COVID)[0];
  const played = [decision(COVID, 1, 'HOLD', +4), decision(COVID, 2, 'REDUCE', -10, 'REDUCE')];
  const line = actLine(COVID, first, played);
  assert.equal(line.played, 2);
  assert.equal(line.points - line.par, -6);
  assert.equal(line.trades, 1);
  assert.equal(line.machineTrades, 1);
  assert.deepEqual(actLines(COVID, played).map(l => l.index), [1]);
});

test('HOLD is never counted as a trade', () => {
  const line = actLine(COVID, acts(COVID)[0], [decision(COVID, 1, 'HOLD'), decision(COVID, 2, 'HOLD')]);
  assert.equal(line.trades, 0);
});

test('a margin is stated as the same plain fact at one point and at fifteen', () => {
  assert.equal(parMargin(101, 100), '1 OVER PAR');
  assert.equal(parMargin(115, 100), '15 OVER PAR');
  assert.equal(parMargin(99, 100), '1 UNDER PAR');
  assert.equal(parMargin(100, 100), 'AT PAR');
});

test('the thesis is asked on the first decision and whenever the stance changes', () => {
  assert.equal(thesisDue(COVID, []), false);
  assert.equal(thesisDue(COVID, [decision(COVID, 1, 'HOLD')]), true);
  assert.equal(thesisDue(COVID, [decision(COVID, 1, 'HOLD'), decision(COVID, 2, 'REDUCE')]), true);
});

test('the same stance inside the same phase is not asked again', () => {
  assert.equal(getCheckpoint(COVID, 1)!.phase, getCheckpoint(COVID, 2)!.phase);
  assert.equal(Boolean(getCheckpoint(COVID, 2)!.isRegimeChange), false);
  assert.equal(thesisDue(COVID, [decision(COVID, 1, 'HOLD'), decision(COVID, 2, 'HOLD')]), false);
});

test('the same stance carried into a new phase or a regime change is asked', () => {
  const total = allArenas().find(a => a.id === COVID)!.checkpoints.length;
  for (let s = 2; s <= total; s++) {
    const cp: CheckpointData = getCheckpoint(COVID, s)!;
    const newPhase: boolean = getCheckpoint(COVID, s - 1)!.phase !== cp.phase;
    const due = thesisDue(COVID, [decision(COVID, s - 1, 'HOLD'), decision(COVID, s, 'HOLD')]);
    assert.equal(due, newPhase || Boolean(cp.isRegimeChange), `checkpoint ${s}`);
  }
});

test('a player who never changes stance is still asked several times a run, and far fewer than every time', () => {
  for (const arena of allArenas()) {
    let asked = 0;
    const played: PlayedDecision[] = [];
    for (const cp of arena.checkpoints) {
      played.push(decision(arena.id, cp.sequence, 'HOLD'));
      if (thesisDue(arena.id, played)) asked += 1;
    }
    assert.ok(asked >= 2, `${arena.id} asked ${asked}`);
    if (arena.checkpoints.length >= 10) assert.ok(asked <= arena.checkpoints.length / 2, `${arena.id} asked ${asked}`);
  }
});

test('the biggest gap is the decision furthest under par, earliest on a tie', () => {
  const played = [
    decision(COVID, 1, 'HOLD', -5), decision(COVID, 2, 'REDUCE', -12),
    decision(COVID, 3, 'HOLD', +9), decision(COVID, 4, 'HOLD', -12),
  ];
  const gap = biggestGap(COVID, played)!;
  assert.equal(gap.sequence, 2);
  assert.equal(gap.shortfall, 12);
  assert.match(gapLine(gap), /^CP02 · .+ · 12 UNDER PAR$/);
});

test('a run with nothing under par has no gap to name', () => {
  assert.equal(biggestGap(COVID, [decision(COVID, 1, 'HOLD', 0), decision(COVID, 2, 'HOLD', +3)]), null);
  assert.equal(biggestGap(COVID, []), null);
});
