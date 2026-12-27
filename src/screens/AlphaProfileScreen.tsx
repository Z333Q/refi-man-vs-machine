import ActionZone, { SecondaryAction } from '../components/ui/ActionZone';
import ClaimHandoffButton from '../components/ClaimHandoffButton';
import { useMemo } from 'react';
import { HANDOFF_MODE, claimHandoff } from '../lib/handoff';
import { listRunRecords } from '../lib/runRecord';
import { gameCompleted } from '../lib/progressionLaw';
import { latestBasket } from '../lib/basket';
import { allArenas } from '../lib/arenas';
import { useGame } from '../context/GameContext';
import type { DimensionCode } from '../lib/gameTypes';
import { isDimensionProvisional, PROVISIONAL_UNTIL_DECISIONS } from '../lib/decisionContract';
import { getArchetypeLabel } from '../lib/scoringEngine';

interface Props {
  onBasketWriter: () => void;
  onArenaMap: () => void;
  onBack: () => void;
}

// The dimensions this screen reports, in reading order. Scores come from the
// player's own profile: this screen previously rendered a fixed mock array, so
// every player saw the same seven numbers from the specification's example.
// The profile is the one surface that argues from the player's own behaviour,
// and it cannot do that with someone else's data.
const DIMENSION_ROWS: { code: DimensionCode; label: string }[] = [
  { code: 'STOCK_SELECTION', label: 'STOCK SELECTION' },
  { code: 'POSITION_SIZING', label: 'POSITION SIZING' },
  { code: 'LOSS_CONTROL', label: 'LOSS CONTROL' },
  { code: 'REENTRY_DISCIPLINE', label: 'RE-ENTRY DISCIPLINE' },
  { code: 'TURNOVER_DISCIPLINE', label: 'TURNOVER DISCIPLINE' },
  { code: 'REGIME_ADAPTATION', label: 'REGIME ADAPTATION' },
  { code: 'RULE_ADHERENCE', label: 'RULE ADHERENCE' },
];

function BarScore({ score }: { score: number }) {
  const filled = Math.round(score / 10);
  return (
    <div className="flex items-center gap-2">
      <div className="flex gap-0.5">
        {Array.from({ length: 10 }, (_, i) => (
          <div
            key={i}
            className="w-3 h-3"
            style={{
              background: i < filled ? (score >= 70 ? '#0CD4A0' : score >= 50 ? '#D6A647' : '#D94C4C') : '#08110D',
              border: '1px solid rgba(12,212,160,0.15)',
            }}
          />
        ))}
      </div>
      <span className="font-mono text-xs text-phosphor-mid w-6">{score}</span>
    </div>
  );
}

export default function AlphaProfileScreen({ onBasketWriter, onArenaMap, onBack }: Props) {
  const { state } = useGame();

  const records = useMemo(() => listRunRecords(), []);
  const decisionCount = records.reduce((n, r) => n + r.decisions.length, 0);
  const basket = useMemo(() => latestBasket(), []);
  // The conclusion (docs/PLAN-endgame.md step 5). TACO finished, win or lose,
  // is the end of the historical game; this screen becomes the record of it
  // and the spec 4.6 primary handoff becomes the door.
  const complete = gameCompleted(records);
  const finalRows = useMemo(() => allArenas().map(a => {
    const finished = records
      .filter(r => r.arenaId === a.id && r.completedAt !== null)
      .sort((x, y) => (x.completedAt! < y.completedAt! ? 1 : -1))[0];
    return { id: a.id, name: a.name, record: finished ?? null };
  }), [records]);

  // Read the player's own dimensions. sampleSize already rides on each one, so
  // the provisional rule needs no schema change.
  const rows = DIMENSION_ROWS.map(r => {
    const d = state.profile.dimensions[r.code] ?? { score: 50, sampleSize: 0 };
    return {
      ...r,
      score: Math.round(d.score),
      sampleSize: d.sampleSize,
      provisional: isDimensionProvisional(r.code, d.sampleSize),
    };
  });

  // A dimension nobody has evidence for is not a strength or a gap. Provisional
  // conviction dimensions are also held back: Amendment 1 removed the governor,
  // so a first-decision 95 must be allowed to be wrong without that verdict
  // hardening into an identity the player did not earn.
  const reportable = rows.filter(r => r.sampleSize > 0 && !r.provisional);
  const strengths = reportable.filter(r => r.score >= 70);
  const gaps = reportable.filter(r => r.score < 55);
  const anyProvisional = rows.some(r => r.provisional);

  // The pattern is read off the player's own extremes rather than authored.
  // A claim about someone's behaviour has to come from their behaviour, or it
  // is just copy wearing a data costume.
  const best = [...reportable].sort((a, b) => b.score - a.score)[0];
  const worst = [...reportable].sort((a, b) => a.score - b.score)[0];
  const pattern: string[] = [];
  if (best && best.score >= 70) pattern.push(`YOUR STRONGEST DIMENSION IS ${best.label}.`);
  if (worst && worst.score < 55 && worst.code !== best?.code) {
    pattern.push(`${worst.label} IS COSTING YOU MORE THAN YOUR CALLS ARE.`);
  }

  return (
    <div className="terminal-screen min-h-screen flex flex-col">
      <div className="border-b border-phosphor/20 px-6 py-3 flex items-center justify-between">
        <div className="font-mono text-xs text-phosphor-mid tracking-widest">
          REFI ALPHA // ALPHA PROFILE
        </div>
        <button onClick={onBack} className="font-mono text-xs text-phosphor-dim hover:text-phosphor">
          [ESC] BACK
        </button>
      </div>

      <div className="flex-1 flex items-start justify-center px-8 py-10">
        <div className="max-w-3xl w-full space-y-6">
          <div>
            <div className="font-mono text-xs text-phosphor-dim tracking-widest mb-2">
              BASED ON {decisionCount} DECISION{decisionCount === 1 ? '' : 'S'}
            </div>
            <h1 className="font-mono text-3xl font-bold text-phosphor-hot terminal-glow-strong">ALPHA PROFILE</h1>
          </div>

          {complete && (
            <div className="terminal-panel-deep p-5 space-y-4" data-testid="game-complete">
              <div className="font-mono text-xs text-phosphor-dim tracking-widest">MAN VS MACHINE</div>
              <div className="font-mono text-2xl font-bold text-phosphor-hot terminal-glow-strong">YOU COMPLETED THE HISTORICAL GAME</div>
              <div className="font-mono text-xs text-phosphor-mid leading-6">
                {finalRows.length} REGIMES. {state.profile.machineBeats} MACHINE{state.profile.machineBeats === 1 ? '' : 'S'} BEATEN IN {state.profile.machineAttempts} ARENA{state.profile.machineAttempts === 1 ? '' : 'S'}.
                HISTORY TESTED YOUR MACHINE. THE LIVE MARKET IS NOT CLOSED.
              </div>
              <div className="font-mono text-xs">
                {/* A table from sm up; on a phone each regime is one line of
                    labelled figures, so nothing is squeezed into four columns. */}
                <div className="hidden sm:grid sm:grid-cols-4 gap-2 text-phosphor-dim tracking-widest border-b border-phosphor/20 pb-1 mb-1">
                  <span>REGIME</span><span className="text-right">YOU</span><span className="text-right">MACHINE</span><span className="text-right">YOUR MACHINE</span>
                </div>
                {finalRows.map(row => (
                  <div key={row.id} className="py-1 sm:py-0.5 tabular-nums border-b border-phosphor/10 sm:border-0 sm:grid sm:grid-cols-4 sm:gap-2">
                    <span className="block text-phosphor truncate">{row.name}</span>
                    <span className="block sm:text-right text-phosphor">
                      <span className="sm:hidden text-phosphor-dim">YOU </span>{row.record ? row.record.playerScore : '--'}
                    </span>
                    <span className="block sm:text-right text-phosphor-mid">
                      <span className="sm:hidden text-phosphor-dim">MACHINE </span>{row.record ? row.record.machineScore : '--'}
                    </span>
                    <span className="block sm:text-right text-phosphor-mid">
                      <span className="sm:hidden text-phosphor-dim">YOUR MACHINE </span>{row.record?.deployedScore ?? '--'}
                    </span>
                  </div>
                ))}
              </div>
              <div className="font-mono text-xs text-phosphor-dim leading-5">
                SIMULATION RESULT BASED ON PLAYER DECISIONS OVER HISTORICAL MARKET DATA. NOT LIVE CLIENT PERFORMANCE.
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Dimension scores */}
            <div className="terminal-panel p-5 space-y-4">
              <div className="font-mono text-xs text-phosphor-dim tracking-widest border-b border-phosphor/20 pb-3">
                DIMENSION SCORES
              </div>
              <div className="space-y-4">
                {rows.map(item => (
                  <div key={item.code} className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs text-phosphor-mid">{item.label}</span>
                      {item.provisional && (
                        <span className="font-mono text-xs text-alert-amber border border-alert-amber/40 px-1.5 tracking-widest">
                          PROVISIONAL
                        </span>
                      )}
                      {item.sampleSize === 0 && !item.provisional && (
                        <span className="font-mono text-xs text-phosphor-dim tracking-widest">NO DATA YET</span>
                      )}
                    </div>
                    <BarScore score={item.score} />
                  </div>
                ))}
              </div>
              {anyProvisional && (
                <div className="font-mono text-xs text-phosphor-dim leading-5 border-t border-phosphor/10 pt-3">
                  PROVISIONAL: CONVICTION SCORES SETTLE AFTER {PROVISIONAL_UNTIL_DECISIONS} DECISIONS.
                  EARLY CALIBRATION IS EXPECTED TO BE WRONG.
                </div>
              )}
            </div>

            {/* Right panel */}
            <div className="space-y-4">
              <div className="terminal-panel p-5 space-y-4">
                <div className="font-mono text-xs text-phosphor-dim tracking-widest border-b border-phosphor/20 pb-3">
                  PATTERN DETECTED
                </div>
                <div className="space-y-3 font-mono text-sm text-phosphor leading-7">
                  {pattern.length === 0 ? (
                    <div className="text-phosphor-dim">
                      COMMIT MORE DECISIONS AND A PATTERN WILL APPEAR HERE.
                    </div>
                  ) : pattern.map(line => <div key={line}>{line}</div>)}
                </div>
              </div>

              <div className="terminal-panel p-5 space-y-4">
                <div className="font-mono text-xs text-phosphor-dim tracking-widest border-b border-phosphor/20 pb-3">
                  STRENGTHS
                </div>
                <div className="space-y-2 font-mono text-xs">
                  {strengths.length === 0 ? (
                    <div className="text-phosphor-dim">NOT ENOUGH DECISIONS YET.</div>
                  ) : strengths.map(d => (
                    <div key={d.code} className="flex items-center gap-3">
                      <div className="w-2 h-2 rounded-full bg-phosphor flex-shrink-0" />
                      <span className="text-phosphor">{d.label}</span>
                      <span className="text-phosphor-dim ml-auto">{d.score}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="terminal-panel p-5 space-y-4">
                <div className="font-mono text-xs text-phosphor-dim tracking-widest border-b border-phosphor/20 pb-3">
                  SYSTEMATIC GAPS
                </div>
                <div className="space-y-2 font-mono text-xs">
                  {gaps.length === 0 ? (
                    <div className="text-phosphor-dim">NOT ENOUGH DECISIONS YET.</div>
                  ) : gaps.map(d => (
                    <div key={d.code} className="flex items-center gap-3">
                      <div className="w-2 h-2 rounded-full bg-alert-amber flex-shrink-0" />
                      <span className="warning-value">{d.label}</span>
                      <span className="text-phosphor-dim ml-auto">{d.score}</span>
                    </div>
                  ))}
                </div>
                <div className="font-mono text-xs text-phosphor-dim leading-5 border-t border-phosphor/10 pt-3">
                  RULES REDUCE THE IMPACT OF SYSTEMATIC GAPS.
                </div>
              </div>

              <div className="terminal-panel-deep p-4 space-y-3">
                <div className="font-mono text-sm text-phosphor leading-6">
                  BUILD A BASKET AROUND YOUR STRENGTHS.
                </div>
                <div className="font-mono text-sm text-phosphor leading-6">
                  WRITE RULES AROUND YOUR WEAKNESSES.
                </div>
              </div>
            </div>
          </div>

          {/* The session record. This block was a typed fixture (3 arenas, 1
              beaten, 33.3%) until 2026-09-05, when the Hub's SESSION STATS
              moved here and brought the real profile figures with it. */}
          <div className="terminal-panel p-5 space-y-4">
            <div className="font-mono text-xs text-phosphor-dim tracking-widest border-b border-phosphor/20 pb-3 flex justify-between">
              <span>MACHINE BEAT RATE</span>
              <span>{getArchetypeLabel(state.profile.archetype)}</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 font-mono text-xs">
              {[
                { label: 'ARENAS PLAYED', value: String(state.profile.machineAttempts) },
                { label: 'MACHINE BEATEN', value: String(state.profile.machineBeats) },
                { label: 'BEAT RATE', value: state.profile.machineAttempts > 0
                    ? `${((state.profile.machineBeats / state.profile.machineAttempts) * 100).toFixed(1)}%` : '--' },
                { label: 'BEST STREAK', value: String(state.profile.bestStreak) },
              ].map(stat => (
                <div key={stat.label} className="text-center">
                  <div className="text-2xl font-bold text-phosphor-hot terminal-glow mb-1">{stat.value}</div>
                  <div className="text-phosphor-dim text-xs">{stat.label}</div>
                </div>
              ))}
            </div>
            <div className="font-mono text-xs text-phosphor-dim text-center mt-2">
              ONE WIN IS NOT CONSISTENCY. THREE DISTINCT REGIMES IS.
            </div>
          </div>

          {/* Handoff to the investor product */}
          <div className="terminal-panel p-5 space-y-3">
            <div className="font-mono text-xs text-phosphor-dim tracking-widest border-b border-phosphor/20 pb-3">
              TAKE YOUR ALPHA TO THE REAL PRODUCT
            </div>
            <div className="font-mono text-xs text-phosphor-mid leading-6">
              {HANDOFF_MODE === 'MINTED'
                ? `Carry your progress into ReFi and continue to eligibility. Your
                   in-game behavioral scores stay in the game: only your arena and
                   machine milestones travel.`
                : `Continue to ReFi and start eligibility there. Your run stays saved
                   on this device: nothing from the game travels with you yet, and
                   your in-game behavioral scores never do.`}
            </div>
            <div className="font-mono text-xs text-phosphor-dim tracking-widest border-t border-phosphor/10 pt-3" data-testid="profile-basket">
              {basket
                ? `BASKET LOCKED · ${basket.constituents.length} POSITIONS · ${basket.hash}`
                : 'NO BASKET LOCKED YET'}
            </div>
            <ClaimHandoffButton destination="ELIGIBILITY" />
          </div>
        </div>
      </div>

      {complete ? (
        <ActionZone
          note="HISTORY IS CLOSED. THE LIVE MARKET IS NOT."
          primary={{ label: 'ENTER PAPER MODE', onClick: () => { void claimHandoff('PAPER'); }, keyHint: '[ENTER]' }}
          secondaryLeft={<SecondaryAction label="Basket writer" onClick={onBasketWriter} />}
          secondaryRight={<SecondaryAction label="Arena map" onClick={onArenaMap} />}
        />
      ) : (
        <ActionZone
          note="BUILD A BASKET AROUND YOUR STRENGTHS. WRITE RULES AROUND YOUR WEAKNESSES."
          // The way on is the primary. This screen and the autopsy used to lead
          // only to each other, so a player without an ESC key could not reach
          // the next arena at all.
          primary={{ label: 'NEXT ARENA', onClick: onArenaMap, keyHint: '[ENTER]' }}
          secondaryLeft={<SecondaryAction label="Basket writer" onClick={onBasketWriter} />}
        />
      )}
    </div>
  );
}
