# Run shape sprint: reasons to come back, and a run with a shape

Owner request, 2026-12-26: improve immersion and stickiness. The checkpoint
loop is strong. What is weak is everything around it: every checkpoint plays
the same sequence, a 22 checkpoint arena has no place to stop, the run ends by
jumping to another screen, and the things a returning player came back for sit
behind screens they have to click through again.

Rulings taken as accepted when the owner said "proceed with your
recommendations":

1. **WHY is asked less often.** Fewer thesis records per run is accepted. A
   timed-out answer was never real data.
2. **Landmark checkpoints are CP08, CP11 and CP14 in COVID** (the halt, the
   policy response, the low). Recorded here; built in slice 3.
3. **Scope is slices 1 and 2.** Slice 3 waits for the numbers.

## Law

- Interface freeze (61A): no new panels, routes or controls where an existing
  surface can carry the fact. Everything here lands on the title screen's
  action zone, the resolve view, the run-complete view and the autopsy's
  action zone.
- No casino mechanics (rule 16, 61A): margins are stated as plain fact, XP
  stays flat, nothing here is a streak, a multiplier or an urgency device.
- Trade count is a count, never a score (rule 6). HOLD is not a trade.
- Deterministic: act structure, the thesis rule and the biggest gap are pure
  functions of authored content and committed decisions (`src/lib/runShape.ts`).
  Nothing is added to run state or the run record, so replays are unaffected.
- Accessibility (62): the new surfaces are static text with no motion of their
  own. Every action is a visible button with its keyboard equivalent.

## Slice 1: reasons to come back

1. **Rematch from the autopsy.** The action zone names the biggest gap (the
   decision furthest under par) and offers RUN IT AGAIN beside CONTINUE. A run
   with nothing under par says so instead of inventing a weakness. TACO
   rematches go back through its gate.
2. **Title screen doors.** With a run in progress the primary action is RESUME
   RUN, which restores it directly; NEW RUN is the secondary. A returning
   player also gets DAILY TAPE. A first-time visitor sees the screen unchanged.
3. **A finished arena can be replayed from the map.** Found while testing: a
   completed arena fell through to the LOCKED branch, so nothing a player had
   finished could be played again from the map. It now reads REPLAY ARENA.

## Slice 2: the run has a shape

4. **Act breaks.** An arena's acts are its consecutive same-phase checkpoints.
   When an act closes, the resolve view says which act closed, what the player
   did in it against par, and that the run is saved and this is a place to
   stop. While that checkpoint's race is still running the primary action
   reads SKIP TO RESULT, so one reflexive press cannot carry a player past the
   break. Only arenas of 10 or more checkpoints are played in acts (today:
   COVID), and a one checkpoint act closes without a recap.
5. **The ending.** The final checkpoint closes the run on the run screen:
   result, the score trace against par, and the run by act. VIEW AUTOPSY is the
   one door onward. It used to jump straight to the autopsy.
6. **WHY when it is news.** Asked on the first decision, on a changed stance,
   and on the first decision of a new phase or a regime change. A decision that
   is not asked records no thesis, which is distinct from THESIS UNSTATED
   (asked and declined).

## Slice 3: staging (not in this sprint)

- Landmark checkpoints at the three rulings above, with historical annotation.
- Regime shifts and routine tips arrive in the terminal as wire lines; blocking
  dialogs are kept for the critical breach.
- Process Streak and medals (both permitted by 61A), after slices 1 and 2 have
  shown an effect.

## Known gaps, stated

- Dates are visible during play in every arena, so the ending cannot be the
  date reveal of spec 21.3 CP22. Hiding dates in Challenge Mode is a separate
  decision and is not taken here.
- The Daily Tape reveals its result on commit, not the next day as spec 6.3
  describes. Not changed here.
- COVID's last act is ten checkpoints (13 to 22) with no break inside it,
  because the authored phase does not change. A break there needs a content
  decision, not a rule.

## Measurement

Baseline before release, then the same numbers after:

- Share of `arena.started` runs that reach each `checkpoint.loaded` sequence
  (where players leave).
- Share of finished runs followed by another `arena.started` in the same
  session (rematch and next arena).
- Returning sessions that start from RESUME RUN.

## Verification

- Unit: `src/lib/runShape.test.ts`.
- e2e: `e2e/run-shape.spec.ts`, plus the existing playthrough specs updated
  for the ending.
