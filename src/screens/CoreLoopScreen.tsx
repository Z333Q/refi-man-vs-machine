import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useGame } from '../context/GameContext';
import { latestUnfinishedRun, type RunRecord } from '../lib/runRecord';
import { getArena, getCheckpoint } from '../lib/arenas';
import { actBreakAfter, actLine, actLines, parMargin, phaseLabel, playedInActs, thesisDue } from '../lib/runShape';
import { useTips, type TipGameState } from '../context/TipContext';
import { useSound, SoundToggle } from '../context/SoundContext';
import { runIntensity } from '../lib/audioPolicy';
import type { ActionBranch, ActionCode, ArenaId, ModuleCode, ThesisCode } from '../lib/gameTypes';
import { getQualityColor } from '../lib/scoringEngine';
import { deriveVerdict, verdictStamp } from '../lib/verdict';
import {
  canCommitAction, stanceUnavailableReason, exceedsAllowance, turnoverCostFor, observationModeReason, resolveRunResult,
  portfolioBeforeCheckpoint, simulatePortfolioAdvance, allocationEffectFor,
  STARTING_CAPITAL, runRiskAdjusted, type DecisionCommand,
} from '../lib/runEngine';
import {
  thesisLabel, thesisOptionsFor, stanceTitle,
  convictionSpan, convictionGovernor, isGovernorActive, clampConviction,
  convictionToConfidence, confidenceToConviction, isDetent, isLandmark, CONVICTION_DEFAULT,
  CONVICTION_KEY_STEP, CONVICTION_KEY_STEP_COARSE,
  GOVERNOR_CAPTION, PANEL_MODULE, THESIS_TIMEOUT_MS, THESIS_TIMEOUT_CODE,
} from '../lib/decisionContract';
import { classifyDevice, type DeviceClass, type RegionBounds } from '../lib/gestureGeometry';
import PullToCommit from '../components/game/PullToCommit';
import { InflationCompression, BankingContagion, SupplyChain, Reflexivity, TacoPortrait, ScoreTrace } from '../components/game/AsciiPlates';
import { CorrelationPanel, DrawdownPanel, RegimePanel } from '../components/game/ModulePanels';
import PortfolioConstellation from '../components/game/PortfolioConstellation';
import BlockField from '../components/game/BlockField';
import { blocksFromPortfolio, previewStanceBlocks, type BlockInput } from '../lib/blockField';
import MachineReveal from '../components/game/MachineReveal';
import ResolutionRace from '../components/game/ResolutionRace';
import MachineEvolution from '../components/game/MachineEvolution';
import { useVisualEvents, visualRegistry } from '../components/game/VisualEventLayer';
import { Spotlight } from '../components/onboarding/Spotlight';
import ActionZone, { SecondaryAction } from '../components/ui/ActionZone';
import CheckpointAnalysis from '../components/game/CheckpointAnalysis';
import { FiveQuestionSpine, type SpineFocus } from '../components/onboarding/FiveQuestionSpine';
import { MACHINE_LADDER, getModuleByCode } from '../lib/progressionEngine';

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * Where a newly earned module actually lives in the run terminal.
 *
 * An unlock that the player cannot find is not an unlock. Three modules get
 * their own tab; the other two land inside a panel that already exists (the
 * Block Field is the portfolio's geometry, staged execution is a stance on the
 * decide surface). Anything absent from this map has no home in a run and is
 * announced without a jump.
 */
const MODULE_DEST: Partial<Record<ModuleCode, { panel: ActivePanel; label: string; key: string }>> = {
  CORRELATION_MATRIX: { panel: 'CORRELATION', label: 'CORRELATION', key: 'C' },
  DRAWDOWN_MAP: { panel: 'DRAWDOWN', label: 'DRAWDOWN', key: 'W' },
  REGIME_SCANNER: { panel: 'REGIME', label: 'REGIME', key: 'G' },
  BLOCK_FIELD: { panel: 'PORTFOLIO', label: 'PORTFOLIO', key: 'P' },
  STAGED_EXECUTION: { panel: 'DECIDE', label: 'DECIDE', key: 'D' },
};

type ActivePanel =
  | 'SIGNAL' | 'PORTFOLIO' | 'RISK' | 'DECIDE'
  // Panels that exist only once their module is unlocked. Modules used to
  // unlock into nothing at all — `activeModules` was read by the dot rack in
  // the right rail and by nothing else — so earning one announced a module,
  // ticked a counter, and gave the player nowhere to go and nothing to open.
  | 'CORRELATION' | 'DRAWDOWN' | 'REGIME';

const DIRECTION_COLORS = {
  up: 'text-paper-green',
  down: 'text-phosphor',
  neutral: 'text-phosphor-mid',
};

const MAGNITUDE_CLASSES = {
  low: 'opacity-60',
  medium: 'opacity-80',
  high: 'opacity-100',
  extreme: 'opacity-100 animate-pulse',
};

/** Sharpe needs two resolved checkpoints before it means anything. */
function fmtSharpe(v: number | null): string {
  return v === null ? '--' : v.toFixed(2);
}

interface Props {
  /** The arena this run plays. Chosen on the map and carried through. */
  arenaId?: ArenaId;
  /** The opponent this run faces. Chosen on the ladder and carried through. */
  machineId?: string;
  /**
   * The player asked to resume from the title screen. The stored run is
   * restored without the resume offer, which would only ask them again.
   */
  autoResume?: boolean;
  onComplete: () => void;
  onBack: () => void;
  onHelp?: () => void;
}

export default function CoreLoopScreen({ arenaId = 'covid_black_swan', machineId = 'refi_rules', autoResume = false, onComplete, onBack, onHelp }: Props) {
  const {
    state,
    startRun,
    resumeRun,
    clearRun,
    investigateModule,
    setPendingAction,
    attachThesis,
    setPendingConfidence,
    commitDecision,
    advanceCheckpoint,
    completeRun,
    clearModuleUnlock,
    currentCheckpointData,
  } = useGame();

  const { run, lastCheckpointScore, lastCheckpointFlags, moduleJustUnlocked, xpJustEarned } = state;
  const { triggerEvent, reportGameState } = useTips();
  const { prefs: soundPrefs, setRunState: reportRunStateToSound } = useSound();
  const { emit: emitVisual } = useVisualEvents();

  // ─── Tip tracking refs (prevent duplicate triggers) ──────────────────────────
  const tipsTriggered = useRef<Set<string>>(new Set());
  const tipOnce = useCallback((key: string, fn: () => void) => {
    if (!tipsTriggered.current.has(key)) {
      tipsTriggered.current.add(key);
      fn();
    }
  }, []);

  // ─── Local UI state ─────────────────────────────────────────────────────────
  // The decision itself (stance, thesis, conviction) lives in run state. Local
  // state is only which panel is open and whether the confirm step is showing.

  const [activePanel, setActivePanel] = useState<ActivePanel>('SIGNAL');
  const [commitConfirm, setCommitConfirm] = useState(false);
  const [revealDelay, setRevealDelay] = useState(0);
  // The pre-commit allocation, snapshotted at the moment of commit so the
  // reveal can ghost what the field looked like before the world moved.
  const blocksBeforeRef = useRef<BlockInput[]>([]);
  // Portfolio value at the same frozen moment, so the reveal can state the
  // checkpoint's portfolio move as a fact rather than re-deriving it.
  const valueBeforeRef = useRef<number | null>(null);
  // Which stance the earned Block Field is previewing. Preview only: it never
  // touches pending decision state, so looking cannot become deciding.
  const [previewStance, setPreviewStance] = useState<ActionCode | null>(null);
  // The post-commit thesis prompt. Shown between the release and the reveal so
  // the player explains an instinct already exposed (Addendum B B2, C C.5).
  const [thesisPrompt, setThesisPrompt] = useState(false);
  // Whole seconds left before the prompt auto-skips, so the window is visible
  // on the surface rather than expiring under the player's hand.
  const [thesisSecondsLeft, setThesisSecondsLeft] = useState(
    Math.ceil(THESIS_TIMEOUT_MS / 1000),
  );
  // The sub-metrics and the authored teaching note live one tap deeper, so the
  // result reads as one verdict rather than a verdict arguing with a lecture.
  const [showBreakdown, setShowBreakdown] = useState(false);

  // ─── Gesture geometry ───────────────────────────────────────────────────────
  // The device class is decided once per run from the usable decision region,
  // never from raw viewport dimensions (Addendum C C.3). Browser chrome, safe
  // areas and embedded webviews all distort the viewport, and a class that
  // moved mid-run would silently recalibrate the hand. Resize and orientation
  // still cancel an active gesture through the state machine; they do not
  // reclassify the geometry.
  const convictionInputRef = useRef<HTMLInputElement | null>(null);
  const [regionBounds, setRegionBounds] = useState<RegionBounds | null>(null);
  const [deviceClass, setDeviceClass] = useState<DeviceClass>('STANDARD');

  /**
   * Measure the decision region the moment it first exists, and freeze the
   * classification for the rest of the run.
   *
   * This is a callback ref rather than an effect on purpose. The stance region
   * lives inside the DECIDE panel, which is gated on both `activePanel` and
   * `decisionPhase`; an effect would have to name every piece of state that can
   * mount it, and the day one of them is missed the region stays unmeasured and
   * every pull silently falls back to the precise controls forever. React calls
   * this when the node attaches, whatever caused the mount.
   *
   * It measures once. Later attachments (panel reopened, next checkpoint) find
   * bounds already set and leave the class alone, so the geometry cannot shift
   * under a hand that has already calibrated to it.
   */
  const measureDecisionRegion = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    setRegionBounds(prev => {
      if (prev) return prev;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return prev;
      setDeviceClass(classifyDevice({ width: rect.width, height: rect.height }));
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    });
  }, []);

  // ─── First-run coaching (P0 IA: a guided, spotlit first checkpoint) ───────────
  const [reducedMotion, setReducedMotion] = useState(false);
  const [coachStep, setCoachStep] = useState(0);
  const [coachDone, setCoachDone] = useState(() => {
    try { return localStorage.getItem('refi_cp1_coached') === '1'; } catch { return true; }
  });
  const COACH_STEPS = [
    {
      sel: '[data-spotlight="cp-signal"]',
      title: 'READ WHAT CHANGED',
      body: 'This is the market signal at this moment in history. It tells you what changed: it does not tell you what to do. That call is yours.',
      hint: 'THE SIGNAL IS YOUR INFORMATION EDGE',
    },
    {
      sel: '[data-action-zone="inline"]',
      title: 'CHOOSE YOUR STANCE',
      body: 'Press DECIDE. Pick the stance (your move) that matches your read. HOLD is a real, scored decision. Then set your conviction: how strongly you believe it. Trading more is never rewarded.',
      hint: 'STANCE · CONVICTION · COMMIT',
    },
  ];
  const finishCoach = () => {
    setCoachDone(true);
    try { localStorage.setItem('refi_cp1_coached', '1'); } catch { /* best-effort */ }
  };

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const h = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, []);

  // Keep the signal panel visible while the first coaching step points at it.
  useEffect(() => {
    const active = !coachDone && run?.currentCheckpoint === 1 &&
      (run?.phase === 'SIGNAL' || run?.phase === 'INVESTIGATING');
    if (active && coachStep === 0) setActivePanel('SIGNAL');
  }, [coachDone, coachStep, run?.currentCheckpoint, run?.phase]);

  // ─── Side effects ────────────────────────────────────────────────────────────

  // A stored run is offered, never forced. Silently dropping the player back
  // into a run they left is disorienting, and opening a fresh one over the top
  // of it buries the record. So the screen asks, once, before any run exists.
  //
  // The gate is explicit state rather than a ref, because a ref guard is not
  // idempotent: StrictMode invokes the effect twice, and the second pass sees
  // the ref already tripped while the offer it set is still one render away,
  // so it falls through and starts the very run the offer was meant to
  // prevent. Every state here is reachable exactly once and re-running the
  // effect from it changes nothing.
  const [resumeGate, setResumeGate] = useState<'CHECKING' | 'OFFERING' | 'CLEAR'>('CHECKING');
  const [resumeOffer, setResumeOffer] = useState<RunRecord | null>(null);

  // The run in memory outlives this screen, so entering again finds whatever was
  // last played. Only an unfinished run for this same arena and opponent is the
  // one being entered. Anything else is dropped here: a finished run used to
  // stand in for the next arena, showing RUN COMPLETE with no way to play on.
  //
  // Mount only. Later in this screen's life the run may legitimately differ
  // from the props, because a resume offer can restore another arena's run.
  useEffect(() => {
    if (run && (run.phase === 'COMPLETE' || run.arenaId !== arenaId || run.machineId !== machineId)) {
      clearRun();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (resumeGate !== 'CHECKING') return;
    const stored = latestUnfinishedRun();
    if (stored && stored.decisions.length > 0) {
      if (autoResume) {
        // Same rule as the offer's RESUME button: a run that cannot be
        // replayed exactly is not resumed into shifted numbers.
        setResumeGate(resumeRun() ? 'OFFERING' : 'CLEAR');
        return;
      }
      setResumeOffer(stored);
      setResumeGate('OFFERING');
    } else {
      setResumeGate('CLEAR');
    }
  }, [resumeGate, autoResume, resumeRun]);

  useEffect(() => {
    if (resumeGate === 'CLEAR' && !run) startRun(arenaId, machineId);
  }, [resumeGate, run, startRun, arenaId, machineId]);

  // Tip: first signal
  useEffect(() => {
    if (run?.phase === 'SIGNAL' && run.currentCheckpoint === 1) {
      tipOnce('signal_tip', () => triggerEvent('tutorial.first_signal'));
    }
  }, [run?.phase, run?.currentCheckpoint, tipOnce, triggerEvent]);

  // Visual: regime change
  useEffect(() => {
    if (run?.phase === 'SIGNAL' && currentCheckpointData?.isRegimeChange) {
      const cpKey = `vis_regime_${run.currentCheckpoint}`;
      tipOnce(cpKey, () =>
        emitVisual({
          type: 'REGIME_SHIFT',
          intensity: 0.8,
          payload: {
            regime: currentCheckpointData.phase.replace(/_/g, ' '),
            description: currentCheckpointData.signalTitle,
          },
          ...visualRegistry.REGIME_SHIFT,
        }),
      );
    }
  }, [run?.phase, run?.currentCheckpoint, currentCheckpointData, tipOnce, emitVisual]);

  // Tip: machine reveal
  useEffect(() => {
    if (run?.phase === 'RESOLVING') {
      tipOnce('machine_reveal_tip', () => {
        setTimeout(() => triggerEvent('tutorial.machine_reveal'), 1200);
      });
    }
  }, [run?.phase, tipOnce, triggerEvent]);

  // Tip: first score
  useEffect(() => {
    if (run?.phase === 'LEARNING' && lastCheckpointScore) {
      tipOnce('score_tip', () => triggerEvent('tutorial.first_score'));
    }
  }, [run?.phase, lastCheckpointScore, tipOnce, triggerEvent]);

  // Amendment 1 compensating control: the governor is gone, so the calibration
  // lesson has to arrive as consequence instead. Fires once, at the second
  // checkpoint, where the player has already committed once and the number
  // starts to mean something.
  useEffect(() => {
    if (run?.currentCheckpoint === 2 && run.phase === 'SIGNAL') {
      tipOnce('conviction_consequence', () => triggerEvent('decision.conviction_available'));
    }
  }, [run?.currentCheckpoint, run?.phase, tipOnce, triggerEvent]);

  // Tip: covid arena enter
  useEffect(() => {
    if (run?.arenaId === 'covid_black_swan' && run.currentCheckpoint === 1 && run.phase === 'SIGNAL') {
      tipOnce('covid_enter', () => triggerEvent('arena.covid_enter'));
    }
  }, [run?.arenaId, run?.currentCheckpoint, run?.phase, tipOnce, triggerEvent]);

  // Tip + visual: drawdown warning
  useEffect(() => {
    if (run && run.portfolio.drawdown < -0.08) {
      tipOnce('drawdown_warn', () => triggerEvent('risk.drawdown_warning'));
      tipOnce('vis_drawdown', () =>
        emitVisual({
          type: 'DRAWDOWN_WARNING',
          intensity: Math.min(1, Math.abs(run.portfolio.drawdown) / 0.2),
          payload: {
            drawdown: run.portfolio.drawdown,
            message: `PORTFOLIO DRAWDOWN AT ${(run.portfolio.drawdown * 100).toFixed(1)}%. REVIEW RISK EXPOSURE.`,
          },
          ...visualRegistry.DRAWDOWN_WARNING,
        }),
      );
    }
  }, [run?.portfolio.drawdown, tipOnce, triggerEvent, emitVisual]);

  // Tip + visual: correlation spike
  useEffect(() => {
    if (run && run.portfolio.correlationIndex > 0.75) {
      tipOnce('correlation_spike', () => triggerEvent('arena.correlation_spike'));
      tipOnce('vis_correlation', () =>
        emitVisual({
          type: 'CORRELATION_COLLAPSE',
          intensity: run.portfolio.correlationIndex,
          payload: {
            correlationBefore: 0.35,
            correlationAfter: run.portfolio.correlationIndex,
            riskClustersBefore: 5,
            riskClustersAfter: 2,
          },
          ...visualRegistry.CORRELATION_COLLAPSE,
        }),
      );
    }
  }, [run?.portfolio.correlationIndex, tipOnce, triggerEvent, emitVisual]);

  // Tip + visual: cash raised
  useEffect(() => {
    if (run && run.portfolio.cashWeight > 0.30) {
      tipOnce('cash_raised', () => triggerEvent('arena.cash_raised'));
      tipOnce('vis_cash', () =>
        emitVisual({
          type: 'CASH_RAISED',
          intensity: run.portfolio.cashWeight,
          payload: {
            cashBefore: Math.max(0, run.portfolio.cashWeight - 0.12),
            cashAfter: run.portfolio.cashWeight,
          },
          ...visualRegistry.CASH_RAISED,
        }),
      );
    }
  }, [run?.portfolio.cashWeight, tipOnce, triggerEvent, emitVisual]);

  // Tip: module unlocks
  useEffect(() => {
    if (moduleJustUnlocked === 'CORRELATION_MATRIX') {
      triggerEvent('module.correlation_matrix_unlocked');
    }
    if (moduleJustUnlocked === 'REGIME_SCANNER') {
      triggerEvent('module.regime_scanner_unlocked');
    }
    if (moduleJustUnlocked === 'STAGED_EXECUTION') {
      triggerEvent('arena.staged_execution_unlocked');
    }
    // No timer. The unlock used to clear itself after 3000ms, and because it is
    // raised by the commit, those three seconds were spent underneath the
    // resolution animation: the one moment in a run where a module arrives was
    // announced and withdrawn while the player was watching something else.
    //
    // It now stands until the player leaves the checkpoint that earned it, or
    // dismisses it. Clearing on advance is handled by the reducer, which owns
    // the checkpoint boundary.
  }, [moduleJustUnlocked, triggerEvent]);

  // Tell the tip system what is on screen, so it can hold a tip back rather
  // than open one over an animation or over the timed thesis prompt (§11).
  //
  // Derived from the presentation, not the run phase: the engine leaves the
  // run in RESOLVING for the whole resolve-and-score stretch, and only this
  // screen knows whether the race is still running or the result is sitting
  // there readable.
  useEffect(() => {
    const state: TipGameState =
      thesisPrompt ? 'THESIS_PROMPT'
      : commitConfirm ? 'COMMIT_CONFIRM'
      : run?.phase === 'RESOLVING' && revealDelay === 0 ? 'MARKET_ADVANCING'
      : run?.phase === 'RESOLVING' ? 'MACHINE_REVEAL'
      : run?.phase === 'COMPLETE' ? 'COMPLETE'
      : run ? 'DECISION_REQUIRED'
      : 'IDLE';
    reportGameState(state);
    // The same presentation state drives the sound scene: decision music,
    // the tape under the advance, the duck under the reveal, the closing bell.
    reportRunStateToSound(state, runIntensity(currentCheckpointData?.phase));
  }, [thesisPrompt, commitConfirm, run?.phase, revealDelay, run, reportGameState, reportRunStateToSound, currentCheckpointData?.phase]);

  // Leaving the run screen must reopen the gate, or a tip queued during a
  // resolution would be stuck behind a state nothing is going to change.
  useEffect(() => () => {
    reportGameState('IDLE');
    reportRunStateToSound('IDLE', 'CALM');
  }, [reportGameState, reportRunStateToSound]);

  // RESOLVING: MachinePipeline drives reveal via onComplete → setRevealDelay(1)
  // COMPARING/LEARNING: show content immediately
  useEffect(() => {
    if (run?.phase === 'RESOLVING') {
      setRevealDelay(0);
    } else if (run?.phase === 'COMPARING' || run?.phase === 'LEARNING') {
      setRevealDelay(1);
    }
  }, [run?.phase]);

  // The module announced by the advance, read by the reset below without
  // making it a dependency: the reset must run when the checkpoint changes and
  // only then. Dismissing the notice later must not send the player back to
  // the signal tab they have since navigated away from.
  const unlockRef = useRef<ModuleCode | null>(null);
  unlockRef.current = moduleJustUnlocked;

  // Reset the decision surface when the checkpoint advances.
  //
  // This is the single place that decides what a new checkpoint opens on.
  // Normally the signal; when the advance also announced a module, that
  // module's own panel, so an unlock is the thing the player is looking at
  // rather than a tab they have to find among the others. Two effects racing
  // to set this was the earlier bug: declaration order decided it, and the
  // reset won.
  useEffect(() => {
    setCommitConfirm(false);
    setThesisPrompt(false);
    const dest = unlockRef.current ? MODULE_DEST[unlockRef.current] : undefined;
    setActivePanel(dest?.panel ?? 'SIGNAL');
  }, [run?.currentCheckpoint]);

  // The thesis prompt never blocks the reveal. On timeout the decision records
  // THESIS_UNSTATED, which is a real behavioral signal rather than a gap.
  //
  // The countdown is ticked in whole seconds and rendered, because an unstated
  // thesis has to be a choice the player declined to make. A prompt that
  // vanished mid-read records a behaviour the player never had, and that lands
  // in the Alpha Profile as fact.
  useEffect(() => {
    if (!thesisPrompt) {
      setThesisSecondsLeft(Math.ceil(THESIS_TIMEOUT_MS / 1000));
      return;
    }
    const deadline = Date.now() + THESIS_TIMEOUT_MS;
    const tick = setInterval(() => {
      setThesisSecondsLeft(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    }, 250);
    const t = setTimeout(() => {
      attachThesis(THESIS_TIMEOUT_CODE);
      setThesisPrompt(false);
    }, THESIS_TIMEOUT_MS);
    return () => { clearInterval(tick); clearTimeout(t); };
  }, [thesisPrompt, attachThesis]);

  // ─── Handlers ────────────────────────────────────────────────────────────────

  const openPanel = useCallback((panel: ActivePanel) => {
    setActivePanel(panel);
    if (panel === 'PORTFOLIO') {
      investigateModule(PANEL_MODULE.PORTFOLIO);
      tipOnce('portfolio_open', () => triggerEvent('tutorial.portfolio_open'));
    }
    if (panel === 'RISK') {
      investigateModule(PANEL_MODULE.RISK);
      tipOnce('risk_view', () => triggerEvent('risk.first_risk_contribution_view'));
    }
  }, [investigateModule, tipOnce, triggerEvent]);

  const selectStance = useCallback((branch: ActionBranch) => {
    setPendingAction(branch.actionCode);
    setCommitConfirm(false);
    setActivePanel('DECIDE');
    tipOnce('stance_selected', () => triggerEvent('tutorial.stance_selected'));
    if (branch.actionCode !== 'HOLD' && run && run.portfolio.drawdown < -0.10) {
      tipOnce('large_reduction', () => triggerEvent('arena.large_reduction_proposed'));
    }
    if (branch.actionCode === 'HOLD') {
      tipOnce('hold_available', () => triggerEvent('tutorial.hold_available'));
    }
  }, [setPendingAction, tipOnce, triggerEvent, run]);

  const adjustConviction = useCallback((next: number) => {
    if (!run) return;
    setPendingConfidence(convictionToConfidence(clampConviction(next, run.currentCheckpoint)));
  }, [run, setPendingConfidence]);

  /**
   * The precise fallback, and the destination of anything that is not a clean
   * pull: keyboard activation, a timid dead-zone release, and a grip without
   * the clearance to reach full draw all land here.
   *
   * An unaffordable stance is never selected by this path. The card can explain
   * why it is priced out, but it must not become the pending decision through a
   * callback shared with the affordable cards.
   */
  const openFocusedControls = useCallback((branch: ActionBranch) => {
    if (!run) return;
    if (!canCommitAction(run, branch.actionCode, currentCheckpointData)) return;
    selectStance(branch);
    setActivePanel('DECIDE');
    // An actual focus move, not just a state change: the fallback has to leave
    // the caret on the control the player now needs.
    window.requestAnimationFrame(() => {
      const input = convictionInputRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      input.scrollIntoView({ block: 'center', behavior: reducedMotion ? 'auto' : 'smooth' });
    });
  }, [run, currentCheckpointData, selectStance, reducedMotion]);

  const handleReview = useCallback(() => {
    if (!run?.pendingAction) return;
    setCommitConfirm(true);
    setActivePanel('DECIDE');
    tipOnce('review_ready', () => triggerEvent('tutorial.review_ready'));
  }, [run?.pendingAction, tipOnce, triggerEvent]);

  // The post-commit UI sequence, shared by both doors so the screen cannot end
  // up in a different state depending on how the decision was made.
  //
  // WHY is asked only when the answer can be news (thesisDue). A decision that
  // is not asked goes straight to the market and records no thesis.
  const afterCommit = useCallback((askThesis: boolean) => {
    setCommitConfirm(false);
    setThesisPrompt(askThesis);
  }, []);

  /**
   * The one place this screen commits. Both doors call it with a complete
   * command; nothing here reads pending state, so a commit can never pick up a
   * half-applied stance or a stale conviction.
   */
  const submitDecision = useCallback((command: DecisionCommand) => {
    // Freeze the pre-commit allocation for the reveal's ghost. Read from the
    // run itself so the snapshot is the exact state the engine advances from.
    if (run) {
      blocksBeforeRef.current = blocksFromPortfolio(run.portfolio.positions, run.portfolio.cashWeight);
      valueBeforeRef.current = run.portfolio.value;
    }
    setPreviewStance(null);
    commitDecision(command);
    // Decided from the committed history plus this command, because the run
    // in hand is still the one from before the commit.
    afterCommit(Boolean(run) && thesisDue(run!.arenaId, [
      ...run!.decisions,
      { checkpointSequence: run!.currentCheckpoint, actionCode: command.action },
    ]));
  }, [commitDecision, afterCommit, run]);

  // The precise door: whatever the slider and keyboard have built becomes the
  // command. Same boundary as the gesture, same engine call.
  const handleFinalCommit = useCallback(() => {
    if (!run?.pendingAction) return;
    submitDecision({
      action: run.pendingAction,
      conviction: confidenceToConviction(run.pendingConfidence),
    });
  }, [run?.pendingAction, run?.pendingConfidence, submitDecision]);

  const pickThesis = useCallback((code: ThesisCode) => {
    attachThesis(code);
    setThesisPrompt(false);
  }, [attachThesis]);

  const handleLearnNext = useCallback(() => {
    if (!run) return;
    if (run.currentCheckpoint >= run.totalCheckpoints) {
      const won = run.playerScore > run.machineScore;
      // The run closes here, on this screen. It used to jump straight to the
      // autopsy, so the last checkpoint of a 22 checkpoint arena ended exactly
      // like the first: no result, no shape, just another screen.
      completeRun(won ? 'MACHINE_BEATEN' : 'PASSED');
    } else {
      // No countdown. The next signal arrives when the player asks for it.
      advanceCheckpoint();
    }
  }, [run, completeRun, advanceCheckpoint]);

  // ─── Keyboard ────────────────────────────────────────────────────────────────
  // Every key here has a visible, clickable equivalent on screen.

  const decisionPhase = run?.phase === 'SIGNAL' || run?.phase === 'INVESTIGATING' || run?.phase === 'COMMITTING';
  const branches = useMemo(
    () => currentCheckpointData?.availableActions ?? [],
    [currentCheckpointData],
  );

  useEffect(() => {
    if (!decisionPhase || !run) return;
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

      if (e.key === 'Enter') {
        if (commitConfirm) handleFinalCommit();
        else handleReview();
        return;
      }
      if (e.key === 'Escape') { setCommitConfirm(false); return; }
      if (e.key === 'p' || e.key === 'P') { openPanel('PORTFOLIO'); return; }
      if (e.key === 'r' || e.key === 'R') { openPanel('RISK'); return; }
      if (e.key === 's' || e.key === 'S') { openPanel('SIGNAL'); return; }
      if (e.key === 'd' || e.key === 'D') { openPanel('DECIDE'); return; }
      // Module keys only bind once the module is unlocked, so a key never
      // opens a panel the player has not earned.
      if ((e.key === 'c' || e.key === 'C') && run?.activeModules.includes('CORRELATION_MATRIX')) { openPanel('CORRELATION'); return; }
      if ((e.key === 'w' || e.key === 'W') && run?.activeModules.includes('DRAWDOWN_MAP')) { openPanel('DRAWDOWN'); return; }
      if ((e.key === 'g' || e.key === 'G') && run?.activeModules.includes('REGIME_SCANNER')) { openPanel('REGIME'); return; }

      // 1..4 select a stance card
      const n = Number(e.key);
      if (Number.isInteger(n) && n >= 1 && n <= branches.length) {
        const branch = branches[n - 1];
        if (canCommitAction(run, branch.actionCode, currentCheckpointData)) selectStance(branch);
        return;
      }

      // Conviction, once a stance is chosen. Integer resolution would make a
      // plain arrow traverse 45 keystrokes wide, so the keyboard gets the same
      // three speeds the hand gets from detents: fine, detent, and end stop.
      if (run.pendingAction) {
        const current = confidenceToConviction(run.pendingConfidence);
        const bounds = convictionGovernor(run.currentCheckpoint);
        const coarse = e.shiftKey;
        const step = coarse ? CONVICTION_KEY_STEP_COARSE : CONVICTION_KEY_STEP;

        if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
          e.preventDefault();
          adjustConviction(current + step);
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
          e.preventDefault();
          adjustConviction(current - step);
        }
        if (e.key === 'PageUp') {
          e.preventDefault();
          adjustConviction(current + CONVICTION_KEY_STEP_COARSE);
        }
        if (e.key === 'PageDown') {
          e.preventDefault();
          adjustConviction(current - CONVICTION_KEY_STEP_COARSE);
        }
        if (e.key === 'Home') { e.preventDefault(); adjustConviction(bounds.min); }
        if (e.key === 'End') { e.preventDefault(); adjustConviction(bounds.max); }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [
    decisionPhase, run, branches, currentCheckpointData, commitConfirm,
    handleFinalCommit, handleReview, openPanel, selectStance, adjustConviction,
  ]);

  // Thesis prompt keyboard: same 1..n grammar as the stance cards.
  useEffect(() => {
    if (!thesisPrompt || !run) return;
    const decision = run.decisions[run.decisions.length - 1];
    const branch = decision
      ? (currentCheckpointData?.availableActions ?? []).find(b => b.actionCode === decision.actionCode)
      : undefined;
    if (!branch) return;
    const options = thesisOptionsFor(branch);
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { pickThesis(THESIS_TIMEOUT_CODE); return; }
      const n = Number(e.key);
      if (Number.isInteger(n) && n >= 1 && n <= options.length) pickThesis(options[n - 1].code);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [thesisPrompt, run, currentCheckpointData, pickThesis]);

  // ─── Guard ───────────────────────────────────────────────────────────────────

  if (!run && resumeGate === 'OFFERING' && resumeOffer) {
    const behind = resumeOffer.playerScore - resumeOffer.machineScore;
    return (
      <div className="min-h-screen bg-terminal-black flex items-center justify-center p-6 font-mono">
        <div className="border border-phosphor/30 bg-terminal-deep/60 p-6 max-w-md w-full space-y-5">
          <div className="text-phosphor-dim text-xs tracking-widest">RUN IN PROGRESS</div>
          <div className="text-phosphor text-sm leading-6">
            You left {resumeOffer.arenaId.replace(/_/g, ' ').toUpperCase()} at
            checkpoint {resumeOffer.currentCheckpoint} of {resumeOffer.totalCheckpoints}.
          </div>
          {/* Below sm the count takes its own row and the two scores keep the
              row beneath it, because they are the comparison and belong beside
              each other at any width. */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs border-y border-phosphor/10 py-3">
            <div className="col-span-2 sm:col-span-1">
              <Stat label="COMMITTED" value={String(resumeOffer.decisions.length)} />
            </div>
            <Stat label="YOU" value={String(resumeOffer.playerScore)} />
            <Stat
              label="MACHINE"
              value={String(resumeOffer.machineScore)}
              note={behind === 0 ? 'LEVEL' : behind > 0 ? `YOU +${behind}` : `MCH +${-behind}`}
            />
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <button
              onClick={() => {
                // A refused replay means the run cannot be reproduced exactly.
                // Fall through to CLEAR and start fresh rather than resume into
                // numbers that have quietly shifted.
                const resumed = resumeRun();
                setResumeOffer(null);
                setResumeGate(resumed ? 'OFFERING' : 'CLEAR');
              }}
              className="cmd-button-primary flex-1 py-2.5 text-xs tracking-widest"
            >
              RESUME RUN ▶
            </button>
            <button
              onClick={() => { setResumeOffer(null); setResumeGate('CLEAR'); }}
              className="flex-1 py-2.5 text-xs tracking-widest border border-phosphor/25 text-phosphor-dim hover:text-phosphor hover:border-phosphor/50 transition-colors"
            >
              START OVER
            </button>
          </div>
          <div className="text-phosphor-dim/70 text-xs leading-snug">
            STARTING OVER OPENS A NEW RUN. THE ONE YOU LEFT STAYS IN YOUR RECORDS.
          </div>
        </div>
      </div>
    );
  }

  if (!run || !currentCheckpointData) {
    return (
      <div className="min-h-screen bg-terminal-black flex items-center justify-center">
        <span className="font-mono text-phosphor text-sm tracking-widest animate-pulse">
          INITIALIZING RUN...
        </span>
      </div>
    );
  }

  const cp = currentCheckpointData;
  const phase = run.phase;
  const portfolio = run.portfolio;
  const portfolioGain = ((portfolio.value - STARTING_CAPITAL) / STARTING_CAPITAL) * 100;
  const isObservation = run.criticalFailure;

  // ─── Decision state ──────────────────────────────────────────────────────────

  const stance = run.pendingAction;
  const conviction = confidenceToConviction(run.pendingConfidence);
  // The control always spans the permanent range; the governor caps the value.
  const span = convictionSpan();
  const governor = convictionGovernor(run.currentCheckpoint);
  const governed = isGovernorActive(run.currentCheckpoint);
  const decisionReady = Boolean(stance);
  // Which of the five questions the screen is answering right now.
  const spineFocus: SpineFocus =
    thesisPrompt || run.phase === 'RESOLVING' ? 'onCommit'
    : run.phase === 'COMPARING' || run.phase === 'LEARNING' || run.phase === 'COMPLETE' ? 'vsMachine'
    : activePanel === 'DECIDE' ? 'canDo'
    : activePanel === 'SIGNAL' ? 'happening'
    : 'info';

  // ─── Primary action ─────────────────────────────────────────────────────────
  // One control advances the run, in the same territory below the workspace in
  // every phase. Only its label and availability change.
  //
  // It does not replace the pull gesture: pulling a stance card is still the
  // signature commit, and this is the button door the gesture has always had
  // (§9 keyboard parity, and the destination of a timid release). Having both
  // end in the same territory is the point.
  const isResolvePhase = phase === 'RESOLVING' || phase === 'COMPARING' || phase === 'LEARNING';
  // While the stance cards are open the rails recede, the same device the
  // conviction block already uses: one focal point per phase.
  const railsDimmed = decisionPhase && activePanel === 'DECIDE';
  const isFinalCheckpoint = run.currentCheckpoint >= run.totalCheckpoints;
  // The act this checkpoint closes, once its result is readable. Derived from
  // authored content, so it is the same on a replay and costs nothing to store.
  const closingAct = isResolvePhase && !thesisPrompt
    ? actBreakAfter(run.arenaId, run.currentCheckpoint)
    : null;
  const raceRunning = phase === 'RESOLVING' && revealDelay === 0;
  // Shown only once the result is readable: the recap states the act's margin
  // against par, which would give away the race still being run above it.
  const actBreak = raceRunning ? null : closingAct;
  const closedAct = actBreak ? actLine(run.arenaId, actBreak.closed, run.decisions) : null;

  const primaryAction = commitConfirm
    ? {
        label: 'COMMIT',
        onClick: handleFinalCommit,
        keyHint: '[ENTER]',
        bindEnter: false, // the screen already binds ENTER while confirming
      }
    : decisionPhase && activePanel !== 'DECIDE'
      ? {
          // One forward door per phase (2026-09-01 guidance sweep). From the
          // signal, the only way onward is into DECIDE, and it lives here
          // rather than as a second primary inside the panel or a third in
          // the bar below. The [D] key and the DECIDE tab remain the
          // keyboard and navigation equivalents (§9).
          label: 'DECIDE',
          onClick: () => openPanel('DECIDE'),
          keyHint: '[D]',
          bindEnter: false,
        }
    : decisionPhase
      ? {
          // While no stance is chosen the label points at the cards rather
          // than reporting a blocker. A control that reads REVIEW & COMMIT and
          // does nothing teaches the player that the screen is broken; this
          // tells them where to look.
          label: stance ? 'REVIEW & COMMIT' : 'PICK A STANCE ABOVE',
          onClick: handleReview,
          disabled: !decisionReady,
          keyHint: '[ENTER]',
          bindEnter: false, // the decision keymap owns ENTER in this phase
        }
      : closingAct && raceRunning
        ? {
            // An act is closing. One reflexive press used to carry a player
            // straight past the only place the run tells them they can stop,
            // so the first press lands on the result and the second moves on.
            label: 'SKIP TO RESULT',
            onClick: () => setRevealDelay(1),
            keyHint: '[ENTER]',
          }
      : isResolvePhase
        ? {
            label: isFinalCheckpoint ? 'VIEW RUN RESULTS' : 'NEXT SIGNAL',
            onClick: handleLearnNext,
            keyHint: '[ENTER]',
          }
        : { label: 'VIEW AUTOPSY', onClick: onComplete, keyHint: '[ENTER]' };

  const primaryNote = commitConfirm
    ? 'THIS DECISION BECOMES PART OF YOUR RUN RECORD.'
    : decisionPhase && activePanel !== 'DECIDE'
      ? `CP ${String(run.currentCheckpoint).padStart(2, '0')} · READ THE SIGNAL, THEN DECIDE`
    : decisionPhase
      ? `CP ${String(run.currentCheckpoint).padStart(2, '0')} · ${stance ? 'STANCE SELECTED' : 'NO STANCE SELECTED'}`
      : isResolvePhase
        ? actBreak
          ? `ACT ${actBreak.closed.index} OF ${actBreak.actCount} CLOSED · YOUR RUN IS SAVED ON THIS DEVICE`
          : 'THE MACHINE FACED THE SAME INFORMATION CUTOFF.'
        : phase === 'COMPLETE'
          ? 'THE RECORD IS CLOSED. SEE WHERE THE GAP CAME FROM.'
          : undefined;

  const selectedBranch = branches.find(b => b.actionCode === stance) ?? null;

  // The conviction committed at the previous checkpoint, drawn as a faint
  // marker on the pull meter so the hand has a reference to move against.
  // One verdict per checkpoint, derived from the score the player is looking at.
  const verdict = lastCheckpointScore
    ? deriveVerdict(lastCheckpointScore, lastCheckpointFlags)
    : null;

  // A stable seed for the resolution race. §54 authors a per-run `seed` on
  // arena_runs; RunState does not carry one yet, so the race is seeded from the
  // arena identity instead. Presentation only: it never reaches scoring, and
  // the curves are pinned to authored endpoints regardless.
  // Not memoised: this sits after the run guard, where a hook would be
  // conditional, and an FNV hash of a short string is cheaper than the memo.
  const raceSeed = (() => {
    let h = 2166136261;
    for (const ch of run.arenaId) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    return h >>> 0;
  })();

  const previousDecision = run.decisions[run.decisions.length - 1];
  const previousConviction = previousDecision
    ? confidenceToConviction(previousDecision.confidence ?? 0)
    : null;

  // TODO(addendum-c): the player-facing mute/settings surface is not built yet,
  // so the tick channel is left audible and only reduced motion is honoured.
  // Tracked as outstanding Addendum C work; see the PR report.
  // The gesture click follows the FX switch in the chrome bar.
  const audioMuted = !soundPrefs.fx;

  // ─── Turnover ────────────────────────────────────────────────────────────────

  const turnoverBudget = run.turnoverBudget;
  const turnoverSpentPct = turnoverBudget > 0 ? portfolio.turnoverUsed / turnoverBudget : 1;
  // Past the allowance nothing is locked; the discipline score pays. The
  // notice says so, because a spent meter used to grey the stances out with
  // no explanation and read as a bug (2026-09-13).
  const overAllowance = portfolio.turnoverUsed > turnoverBudget + 1e-9;
  // The meter's ARIA contract is 0..100; the spend is not, so valuenow is
  // clamped and the real figure travels in valuetext (owner review of #77).
  const turnoverPct = Math.round(turnoverSpentPct * 100);
  const turnoverValueNow = Math.min(100, turnoverPct);
  const turnoverValueText = overAllowance
    ? `${turnoverPct}% of turnover allowance spent. Allowance exceeded; stances remain available and turnover discipline is penalized.`
    : `${turnoverPct}% of turnover allowance spent`;
  // Allowance state is caution at most. Red is the critical drawdown breach only.
  const turnoverColor = turnoverSpentPct > 0.60 ? 'text-alert-amber' : 'text-phosphor';
  const turnoverBarColor = turnoverSpentPct > 0.60 ? 'bg-alert-amber' : 'bg-phosphor';
  // Drawdown: red once the run has actually breached the arena's limit
  // (observation mode), amber inside the last half of the way there, plain
  // otherwise. A 6% loss in a 20% arena is a fact, not an alarm.
  const criticalDd = getArena(run.arenaId)?.criticalDrawdown ?? -0.2;
  const drawdownColor =
    isObservation ? 'text-risk-red'
    : portfolio.drawdown <= criticalDd * 0.5 ? 'text-alert-amber'
    : 'text-phosphor';

  // A run in observation mode cannot report MACHINE_BEATEN, whatever the
  // average score says. The engine resolves it; the screen only reports it.
  const observationReason = observationModeReason(run);
  const beatTheMachine =
    resolveRunResult(run, run.playerScore > run.machineScore ? 'MACHINE_BEATEN' : 'PASSED') === 'MACHINE_BEATEN';

  const lastDecision = run.decisions[run.decisions.length - 1];
  // The opponent by name. The reveal cites the run record: for a policy-driven
  // opponent that is the reason the engine recorded; for the authored one it
  // is the content's policyReason, as before.
  const opponentLabel = MACHINE_LADDER.find(m => m.id === run.machineId)?.label ?? 'MACHINE';
  const opponentReasoning: string[] =
    lastDecision?.machineReason ? [lastDecision.machineReason] : cp.machineDecision.reasoning.slice(0, 3);

  // Endpoints for the race, replayed through the same engine the commit used,
  // so the curve cannot finish where the score disagrees.
  //
  // These were the checkpoint's authored bias times a per-stance multiplier,
  // which stopped being the return the moment a stance moved real weight: the
  // curve would have drawn an outcome the portfolio never had.
  //
  // Not memoised: this sits after the screen's early returns, where a hook
  // cannot go, and the replay is a few dozen multiplications over at most 22
  // checkpoints.
  const raceBook = portfolioBeforeCheckpoint(run, cp.sequence);
  const raceStep = (a: ActionCode) =>
    simulatePortfolioAdvance(raceBook, a, cp.sequence, run.arenaId).value / raceBook.value - 1;
  const racePlayerReturn = lastDecision ? raceStep(lastDecision.actionCode) : 0;
  const raceMachineReturn = raceStep(lastDecision?.machineActionCode ?? cp.machineDecision.actionCode);

  // The branch that was actually committed, for the post-commit thesis prompt.
  const selectedCommittedBranch = lastDecision
    ? branches.find(b => b.actionCode === lastDecision.actionCode) ?? null
    : null;
  const earnedProcessCredit = Boolean(lastDecision?.behavioralFlags.includes('GOOD_PROCESS')) && cp.isRegimeChange;

  // The arena's own name, so a run never announces itself as the wrong regime.

  // §41/§42/§48 plates, chosen by what the arena is actually teaching. COVID
  // and Recovery already carry their own signature visuals, so they get none
  // here rather than a decorative one.
  const correlation = cp.portfolioEffect.correlationLevel ?? 0;
  const arenaPlate = (() => {
    if (run.arenaId === 'banking_stress') {
      const banks = portfolio.positions.filter(p => p.sector === 'FINANCIALS').slice(0, 6);
      if (banks.length === 0) return null;
      return (
        <BankingContagion
          nodes={banks.map(b => ({
            symbol: b.symbol,
            // Risk contribution above weight is the liquidity story: the name
            // is carrying more of the portfolio's risk than of its capital.
            liquidity: Math.max(0.1, Math.min(1, 1 - (b.riskContrib - b.weight) * 4)),
          }))}
          correlation={correlation}
        />
      );
    }
    if (run.arenaId === 'inflation_shift') {
      const rows = portfolio.positions.slice(0, 5).map(p => ({
        symbol: p.symbol,
        before: p.weight,
        // Higher risk contribution compresses harder: long-duration equity is
        // what a rate move actually re-prices.
        after: p.weight * Math.max(0.45, 1 - p.riskContrib * 1.6),
      }));
      return <InflationCompression rows={rows} />;
    }
    if (run.arenaId === 'taco_protocol') {
      const sectors = [...new Set(portfolio.positions.map(p => p.sector))].slice(0, 4);
      // §48: the portrait resolves as the player works through the episode,
      // beside the plate for the round they are actually in.
      return (
        <div className="flex gap-4 items-start">
          <TacoPortrait
            round={run.currentCheckpoint}
            totalRounds={run.totalCheckpoints}
            className="flex-shrink-0 hidden sm:block"
          />
          <div className="min-w-0 flex-1">
            {run.currentCheckpoint >= 4
              ? <Reflexivity />
              : <SupplyChain sectors={sectors} />}
          </div>
        </div>
      );
    }
    return null;
  })();
  // The arena's own risk budget. Printed rather than assumed: these strings
  // said -20% on every arena, which misstates the rule on four of the five.
  const riskLimitPct = `${Math.round((getArena(run.arenaId)?.criticalDrawdown ?? -0.2) * 100)}%`;

  // Risk-adjusted standing, reconstructed from the decision record each render.
  const riskAdjusted = runRiskAdjusted(run.decisions, run.arenaId);

  // An unlocked module has to become somewhere the player can actually go.
  // These tabs appear the moment the module is earned and carry the same
  // access key the module has always advertised in TERMINAL_MODULES.
  const MODULE_TABS: { id: ActivePanel; label: string; key: string; module: ModuleCode }[] = [
    { id: 'CORRELATION', label: 'CORRELATION', key: 'C', module: 'CORRELATION_MATRIX' },
    { id: 'DRAWDOWN', label: 'DRAWDOWN', key: 'W', module: 'DRAWDOWN_MAP' },
    { id: 'REGIME', label: 'REGIME', key: 'G', module: 'REGIME_SCANNER' },
  ];
  const unlockedModuleTabs = MODULE_TABS.filter(t => run.activeModules.includes(t.module));

  const PANEL_TABS: { id: ActivePanel; label: string; key: string }[] = [
    { id: 'SIGNAL', label: 'SIGNAL', key: 'S' },
    { id: 'PORTFOLIO', label: 'PORTFOLIO', key: 'P' },
    { id: 'RISK', label: 'RISK', key: 'R' },
    ...unlockedModuleTabs.map(({ id, label, key }) => ({ id, label, key })),
    { id: 'DECIDE', label: decisionReady ? 'DECIDE ✓' : 'DECIDE', key: 'D' },
  ];

  // screen-fit, not min-h-screen. The run's panes scroll internally, so the
  // screen must be exactly the viewport rather than at least it: that is what
  // keeps the action zone on screen without page scrolling, and it is what this
  // class was written for (src/index.css). The run terminal is the archetypal
  // such screen and had simply never opted in.
  return (
    <div className="screen-fit bg-terminal-black terminal-screen flex flex-col font-mono">

      {/* ── Top bar ──
           Wraps rather than compressing. The left group could shrink but its
           children are all `whitespace-nowrap`, and the right group refused to
           shrink at all, so on a phone the two groups overran each other and
           CP 01 / 22 was printed on top of YOU 50. Letting the bar take a
           second row costs a few points of height and keeps every figure
           legible. */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3 sm:px-4 py-2 border-b border-phosphor/15 bg-terminal-deep/60 flex-shrink-0">
        <div className="flex items-center gap-2 sm:gap-4 min-w-0">
          <button
            onClick={onBack}
            className="text-phosphor-dim text-xs hover:text-phosphor transition-colors tracking-widest"
          >
            ← ABORT
          </button>
          <div className="h-4 w-px bg-phosphor/20" />
          <span className="text-phosphor text-xs tracking-widest whitespace-nowrap tabular-nums">
            CP {String(run.currentCheckpoint).padStart(2, '0')} / {String(run.totalCheckpoints).padStart(2, '0')}
          </span>
          {isObservation && (
            <span className="text-alert-amber text-xs tracking-widest animate-pulse border border-alert-amber/40 px-2 py-0.5">
              OBSERVATION MODE
            </span>
          )}
        </div>
        {/* Four figures, no more: where am I, how am I doing against the
            machine, how is the money doing, and the way to Help. The arena
            name is on the briefing, the arc rail is on the Hub, Sharpe and the
            machine's Sharpe are in the RISK panel head-to-head, and the build
            stamp is on the title screen. Behind is printed plainly: it is a
            fact about the round, not an alarm (red is critical failure only). */}
        <div className="flex items-center gap-3 sm:gap-6 flex-shrink-0 ml-auto">
          <div className="flex items-center gap-1.5 sm:gap-2 whitespace-nowrap tabular-nums">
            <span className={`text-xs font-bold ${run.playerScore >= run.machineScore ? 'text-paper-green' : 'text-phosphor'}`}>
              YOU {run.playerScore}
            </span>
            <span className="text-phosphor-dim text-xs">·</span>
            <span className="text-phosphor-mid text-xs">MACHINE {run.machineScore}</span>
          </div>
          <span
            className={`text-xs font-bold whitespace-nowrap tabular-nums ${portfolioGain >= 0 ? 'text-paper-green' : 'text-phosphor'}`}
            title="PORTFOLIO RETURN SINCE THE START OF THE RUN"
          >
            {portfolioGain >= 0 ? '+' : ''}{portfolioGain.toFixed(2)}%
          </span>
          {/* The run is fullscreen, so the chrome bar's sound switches are
              not on screen. Compact copy here on wide layouts; on narrow ones
              the help screen carries them. */}
          <div className="hidden sm:flex items-center h-4 pl-1">
            <SoundToggle compact />
          </div>
          {onHelp && (
            <button
              onClick={onHelp}
              className="text-phosphor-dim text-xs hover:text-phosphor transition-colors whitespace-nowrap pl-1"
            >
              ? HELP
            </button>
          )}
        </div>
      </div>

      {/* Progress bar */}
      <div className="h-0.5 bg-terminal-panel">
        <div
          className="h-full bg-phosphor/40 transition-all duration-700"
          style={{ width: `${((run.currentCheckpoint - 1) / run.totalCheckpoints) * 100}%` }}
        />
      </div>

      {/* The floating MODULE UNLOCKED card is gone. It sat over the market
          playback announcing a tab that was not rendered yet, it explained
          nothing about what the module does, and the player's next keystroke
          deleted it. The unlock now arrives with the next checkpoint
          (gameReducer ADVANCE_CHECKPOINT), opens the module's own panel, and
          is explained by a spotlight on the tab it created. What remains here
          is the accessible announcement, for a reader who is not looking at
          the spotlight. */}
      {moduleJustUnlocked && (
        <div role="status" className="sr-only">
          MODULE UNLOCKED: {moduleJustUnlocked.replace(/_/g, ' ')}
        </div>
      )}

      {/* ── Main area ── */}
      {/* Mobile status strip.

          Cash, drawdown and the turnover meter live in the left rail, which
          is hidden below lg. On a phone that left the player unable to see
          the one constraint that silently removes their options: the budget
          prices out stances, the cards stop responding, and nothing on
          screen says why. The meter carries the same aria attributes as the
          rail's, so assistive tech gets it at every width rather than only
          on a desktop. */}
      <div className="lg:hidden border-b border-phosphor/10 bg-terminal-deep/40 px-3 py-2">
        <div className="flex items-center gap-4 text-xs">
          <span className="text-phosphor-dim">CASH</span>
          <span className="text-phosphor tabular-nums">{(portfolio.cashWeight * 100).toFixed(0)}%</span>
          <span className="text-phosphor-dim">DD</span>
          <span className={`tabular-nums ${drawdownColor}`}>
            {(portfolio.drawdown * 100).toFixed(1)}%
          </span>
          <span className="text-phosphor-dim ml-auto">TURNOVER</span>
          <span className={`tabular-nums ${turnoverColor}`}>
            {(portfolio.turnoverUsed * 100).toFixed(0)}% / {(turnoverBudget * 100).toFixed(0)}%
          </span>
        </div>
        <div
          className="mt-1 h-1 bg-phosphor/10"
          role="meter"
          aria-label="TURNOVER ALLOWANCE SPENT"
          aria-valuenow={turnoverValueNow}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuetext={turnoverValueText}
        >
          <div
            className={`h-full ${turnoverBarColor}`}
            style={{ width: `${Math.min(100, turnoverSpentPct * 100)}%` }}
          />
        </div>
        <div className="text-phosphor-dim/60 tracking-widest mt-1" style={{ fontSize: '10px' }}>
          {overAllowance
            ? 'ALLOWANCE SPENT. EVERY STANCE STAYS OPEN. EACH ONE NOW COSTS DISCIPLINE SCORE.'
            : 'SHARE OF THE BOOK TRADED THIS RUN. PAST THE ALLOWANCE, SCORE PAYS. NOTHING LOCKS.'}
        </div>
      </div>

      {/* min-h-0: a flex item will not shrink below its content without it,
          so this row grew to fit the resolve pane and pushed the action zone
          off the viewport. */}
      <div className="flex flex-1 min-h-0 overflow-hidden">

        {/* ── Left: signal sidebar ──
             Desktop only. Below lg the rails would consume 464px of a 390px
             viewport without shrinking, collapsing the centre pane (which holds
             every interactive control) to nothing behind an overflow-hidden
             parent. The signal headline and body are step 1 of the checkpoint
             loop, so they are re-rendered above the tabs on small screens
             rather than dropped.

             The rail used to print the signal body in full and repeat all four
             event-feed items under a WIRE heading — the exact text the centre
             panel was already showing under SUPPORTING DETAIL. The checkpoint
             screen was therefore rendering the same paragraph twice and the
             same four items twice, which is most of the reason players said
             they could not tell where to look. The rail now keeps only what is
             genuinely its own: where we are, the headline as orientation, the
             market data table, and the standing portfolio numbers. The signal
             itself has one home, in the centre. */}
        <div className={`hidden lg:flex w-64 flex-shrink-0 border-r border-phosphor/10 flex-col transition-opacity duration-300 ${railsDimmed ? 'opacity-40' : ''}`}>
          <div className="px-4 py-3 border-b border-phosphor/10 bg-terminal-deep/40">
            <div className="text-phosphor-dim text-xs tracking-widest mb-1">
              {cp.phase.replace(/_/g, ' ')} · {cp.crisisDay}
            </div>
            <div className="text-phosphor text-sm font-bold leading-tight">{cp.signalTitle}</div>
          </div>


          <div className="px-4 py-3 border-b border-phosphor/10">
            <div className="text-phosphor-dim text-xs tracking-widest mb-2">MARKET DATA</div>
            <div className="space-y-1.5">
              {cp.marketSignals.map((sig, i) => (
                <div key={i} className="flex justify-between items-center">
                  <span className="text-phosphor-dim text-xs">{sig.indicator}</span>
                  <span className={`text-xs font-bold tabular-nums ${DIRECTION_COLORS[sig.direction]} ${MAGNITUDE_CLASSES[sig.magnitude]}`}>
                    {sig.value}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="flex-1" />

          <div className="px-4 py-2 border-t border-phosphor/10 bg-terminal-deep/40 text-xs space-y-0.5">
            <div className="flex justify-between">
              <span className="text-phosphor-dim">CASH</span>
              <span className="text-phosphor">{(portfolio.cashWeight * 100).toFixed(0)}%</span>
            </div>
            <div className="flex justify-between">
              <span className="text-phosphor-dim">DRAWDOWN <span className="text-phosphor-dim/60">· LOSS FROM PEAK</span></span>
              <span className={drawdownColor}>
                {(portfolio.drawdown * 100).toFixed(1)}%
              </span>
            </div>
            <div>
              <div className="flex justify-between">
                <span className="text-phosphor-dim">TURNOVER <span className="text-phosphor-dim/60">· TRADING BUDGET USED</span></span>
                <span className={turnoverColor}>
                  {(portfolio.turnoverUsed * 100).toFixed(0)}% / {(turnoverBudget * 100).toFixed(0)}%
                </span>
              </div>
              <div
                className="mt-1 h-1.5 bg-phosphor/10"
                role="meter"
                aria-label="TURNOVER ALLOWANCE SPENT"
                aria-valuenow={turnoverValueNow}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuetext={turnoverValueText}
              >
                <div
                  className={`h-full ${turnoverBarColor}`}
                  style={{ width: `${Math.min(100, turnoverSpentPct * 100)}%` }}
                />
              </div>
              <div className="text-phosphor-dim/60 tracking-widest mt-1" style={{ fontSize: '10px' }}>
                {overAllowance
                  ? 'ALLOWANCE SPENT. EVERY STANCE STAYS OPEN. EACH ONE NOW COSTS DISCIPLINE SCORE.'
                  : 'SHARE OF THE BOOK TRADED THIS RUN. PAST THE ALLOWANCE, SCORE PAYS. NOTHING LOCKS.'}
              </div>
            </div>
          </div>
        </div>

        {/* ── Center: decision workspace ──
             min-h-0 is load-bearing. A flex item defaults to min-height:auto,
             which refuses to shrink below its content, so the resolve pane's
             overflow-y-auto never engaged: the column grew to fit the race,
             the reveal, the score card and the analysis, and pushed the action
             zone (NEXT SIGNAL) off the bottom of the viewport. The player had
             to scroll for the one control that advances the run, every single
             checkpoint (2026-09-12 playtest). */}
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">

          {decisionPhase && (
            <>
              {/* The READ step, for viewports with no left rail.
                  Headline only, and suppressed on the SIGNAL tab, which renders
                  the same headline and body directly below it. Carrying both
                  filled the entire first screen of a phone with one paragraph
                  printed twice. This is a persistent orientation strip for the
                  other three tabs, not a second copy of the signal. */}
              {activePanel !== 'SIGNAL' && (
                <div className="lg:hidden px-4 py-2 border-b border-phosphor/10 bg-terminal-deep/40 flex-shrink-0">
                  <div className="text-phosphor-dim text-xs tracking-widest">
                    {cp.phase.replace(/_/g, ' ')} · {cp.crisisDay}
                  </div>
                  <div className="text-phosphor-hot text-xs font-bold leading-tight mt-0.5">{cp.signalTitle}</div>
                </div>
              )}

              {/* Panel tabs. Scrollable rather than wrapping: four tabs at a
                  legible tap size exceed a narrow viewport, and a wrapped row
                  would push the decision surface below the fold. */}
              <div className="flex border-b border-phosphor/15 flex-shrink-0 overflow-x-auto scrollbar-hide">
                {PANEL_TABS.map(tab => (
                  <button
                    key={tab.id}
                    data-spotlight={`tab-${tab.id}`}
                    onClick={() => openPanel(tab.id)}
                    className={`px-4 py-2.5 text-xs tracking-widest border-r border-phosphor/10 transition-colors flex-shrink-0 ${
                      activePanel === tab.id
                        ? 'text-phosphor bg-phosphor/8 border-b border-phosphor'
                        : 'text-phosphor-dim hover:text-phosphor-mid hover:bg-phosphor/5'
                    }`}
                  >
                    {tab.label}
                    <span className="ml-1.5 text-phosphor-dim/50 text-xs">[{tab.key}]</span>
                  </button>
                ))}
              </div>

              {/* Panel content. The commit control used to live inside this
                  scroller, which is why it needed 28 units of bottom padding to
                  stay clear of the phone's browser chrome and home indicator.
                  It now sits in the action zone below, outside the scroller and
                  carrying its own safe-area inset, so the padding here is back
                  to ordinary breathing room. */}
              <div className="flex-1 overflow-y-auto pb-6"
                   style={{ scrollPaddingBottom: 'env(safe-area-inset-bottom, 0px)' }}>

                {/* SIGNAL panel */}
                {activePanel === 'SIGNAL' && (
                  <div className="p-5" data-spotlight="cp-signal">
                    {/* §34: the plate explains the state this arena is about,
                        and is built from the run's own numbers rather than
                        drawn once — a picture that disagrees with the portfolio
                        beside it is worse than no picture. */}
                    {arenaPlate && <div className="mb-5">{arenaPlate}</div>}
                    {/* The signal is the only thing on this screen that is new
                        at this checkpoint. Everything else — portfolio, risk,
                        machine card, event feed — is state the player can
                        already see, and it was all rendered at the same weight
                        in the same green, so the eye had nowhere to land. This
                        block now carries the screen's single piece of emphasis,
                        and the feed below it is explicitly demoted to context. */}
                    <div
                      key={run.currentCheckpoint}
                      className={`signal-block ${reducedMotion ? '' : 'signal-block-arriving'} pl-4 pr-3 py-3 mb-5`}
                    >
                      <div className="flex items-center gap-2 mb-1.5">
                        <span
                          className={`text-phosphor-hot text-xs ${reducedMotion ? '' : 'signal-new-marker'}`}
                          aria-hidden="true"
                        >
                          ●
                        </span>
                        <span className="text-phosphor-hot text-xs tracking-widest">
                          NEW INFORMATION · READ THIS FIRST
                        </span>
                      </div>
                      <h2 className="text-phosphor-hot text-xl font-bold mb-2 leading-snug terminal-glow">
                        {cp.signalTitle}
                      </h2>
                      <div className="text-phosphor text-sm leading-relaxed">{cp.signalBody}</div>
                    </div>

                    <div className="text-phosphor-dim text-xs tracking-widest mb-2">
                      SUPPORTING DETAIL
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-5">
                      {cp.eventFeed.map((ev, i) => (
                        <div key={i} className="border-l border-phosphor/15 pl-3">
                          <div className="text-phosphor-dim/70 text-xs tracking-widest">{ev.category}</div>
                          <div className="text-phosphor-dim text-xs mt-0.5 leading-snug">{ev.text}</div>
                        </div>
                      ))}
                    </div>

                    {cp.isRegimeChange && (
                      <div className="border border-alert-amber/40 bg-alert-amber/5 px-4 py-2.5 text-alert-amber text-xs tracking-widest mb-3">
                        ▲ REGIME CHANGE SIGNAL
                      </div>
                    )}

                    {isObservation && (
                      <div className="border border-alert-amber/60 bg-alert-amber/8 px-4 py-3 mb-3 text-alert-amber text-xs leading-relaxed">
                        OBSERVATION MODE: DRAWDOWN EXCEEDS {riskLimitPct}. RUN CONTINUES BUT CANNOT PASS. USE THIS TIME TO STUDY MACHINE DECISIONS.
                      </div>
                    )}
                  </div>
                )}

                {/* Module panels. These exist only once earned, which is the
                    whole point: the unlock now leads somewhere. */}
                {activePanel === 'CORRELATION' && (
                  <CorrelationPanel portfolio={portfolio} checkpoint={cp} />
                )}
                {activePanel === 'DRAWDOWN' && (
                  <DrawdownPanel
                    portfolio={portfolio}
                    decisions={run.decisions}
                    criticalDrawdown={getArena(run.arenaId)?.criticalDrawdown ?? -0.2}
                  />
                )}
                {activePanel === 'REGIME' && (
                  <RegimePanel portfolio={portfolio} checkpoint={cp} />
                )}

                {/* PORTFOLIO panel: read-only investigation */}
                {activePanel === 'PORTFOLIO' && (
                  <div className="p-5">
                    <div className="text-phosphor-dim text-xs tracking-widest mb-3">
                      YOUR POSITIONS · READ ONLY
                    </div>

                    {portfolio.positions.length > 0 && (
                      <div className="flex justify-center mb-4 border border-phosphor/10 bg-terminal-deep/40 py-2">
                        <PortfolioConstellation
                          positions={portfolio.positions}
                          correlationIndex={portfolio.correlationIndex}
                          drawdown={portfolio.drawdown}
                          width={340}
                          height={200}
                        />
                      </div>
                    )}

                    {/* Block Field: the earned allocation view. Preview is
                        allocation only, driven by the engine's own cash
                        authority, and it never touches the pending decision.
                        Absent until the module is earned in COVID. */}
                    {run.activeModules.includes('BLOCK_FIELD') && (
                      <div className="mb-4 border border-phosphor/10 bg-terminal-deep/40 p-3" data-testid="block-field-home">
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-phosphor-dim text-xs tracking-widest">BLOCK FIELD · ALLOCATION</span>
                          {previewStance && (
                            <span className="text-alert-amber text-xs tracking-widest">PREVIEW · {previewStance.replace(/_/g, ' ')}</span>
                          )}
                        </div>
                        <BlockField
                          blocks={
                            previewStance
                              ? previewStanceBlocks(portfolio.positions, portfolio.cashWeight, previewStance, allocationEffectFor(previewStance, cp))
                              : blocksFromPortfolio(portfolio.positions, portfolio.cashWeight)
                          }
                          previous={previewStance ? blocksFromPortfolio(portfolio.positions, portfolio.cashWeight) : null}
                          height={170}
                          reducedMotion={reducedMotion}
                          caption={previewStance ? 'ALLOCATION EFFECT ONLY. THE MARKET IS NOT IN THIS PICTURE.' : 'CASH DRAWN HOLLOW. AREA IS ALLOCATION.'}
                        />
                        {decisionPhase && branches.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 mt-2">
                            {branches.map(branch => {
                              const affordable = canCommitAction(run, branch.actionCode, currentCheckpointData);
                              const active = previewStance === branch.actionCode;
                              return (
                                <button
                                  key={branch.actionCode}
                                  disabled={!affordable}
                                  aria-pressed={active}
                                  onClick={() => setPreviewStance(active ? null : branch.actionCode)}
                                  className={`text-xs px-2 py-1 border tracking-widest transition-colors ${
                                    !affordable
                                      ? 'border-phosphor/10 text-phosphor-dim cursor-not-allowed opacity-50'
                                      : active
                                        ? 'border-alert-amber text-alert-amber'
                                        : 'border-phosphor/25 text-phosphor-dim hover:text-phosphor'
                                  }`}
                                >
                                  {branch.actionCode.replace(/_/g, ' ')}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="space-y-1.5">
                      {portfolio.positions.map(pos => (
                        <div
                          key={pos.symbol}
                          className="w-full flex items-center justify-between text-xs p-2.5 border border-phosphor/15 text-phosphor-mid"
                        >
                          <div className="flex items-center gap-3">
                            <span className="font-bold text-phosphor w-10">{pos.symbol}</span>
                            <span className="text-phosphor-dim">{pos.sector}</span>
                          </div>
                          <div className="flex items-center gap-3 tabular-nums">
                            <span>{Math.round(pos.weight * 100)}%</span>
                            <span className={pos.pnl >= 0 ? 'text-paper-green' : 'text-phosphor'}>
                              {pos.pnl >= 0 ? '+' : ''}{(pos.pnl * 100).toFixed(1)}%
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="text-phosphor-dim text-xs leading-relaxed mt-4 border-t border-phosphor/10 pt-3">
                      YOU DO NOT TRADE INDIVIDUAL POSITIONS. YOU SET A STANCE FOR THE WHOLE PORTFOLIO.
                    </div>
                  </div>
                )}

                {/* RISK panel: read-only investigation */}
                {activePanel === 'RISK' && (
                  <div className="p-5 space-y-4">
                    {/* The head-to-head the run is actually scored on. Return
                        alone flatters whoever took the most risk, so it is
                        never shown here without the Sharpe beside it. */}
                    <div className="terminal-panel p-4">
                      <div className="flex items-baseline justify-between mb-3">
                        <span className="text-phosphor-dim text-xs tracking-widest">RISK-ADJUSTED · YOU VS MACHINE</span>
                        <span className="text-phosphor-dim/70 text-xs tracking-widest">
                          {riskAdjusted.samples} CHECKPOINT{riskAdjusted.samples === 1 ? '' : 'S'}
                        </span>
                      </div>
                      {/* Three columns need 360pt of width they do not have on a
                          phone, so below sm the label takes its own line and the
                          two figures sit side by side under it. The column
                          headers go with it; each figure carries its own prefix
                          instead, because a header row a phone cannot show is
                          not a label. */}
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-1 sm:gap-y-3 text-xs">
                        <div className="hidden sm:block" />
                        <div className="hidden sm:block text-phosphor-dim tracking-widest text-right">YOU</div>
                        <div className="hidden sm:block text-phosphor-dim tracking-widest text-right">MACHINE</div>

                        <div className="col-span-2 sm:col-span-1 text-phosphor-dim">RETURN</div>
                        <div className="text-phosphor font-bold tabular-nums text-left sm:text-right">
                          <span className="sm:hidden text-phosphor-dim font-normal">YOU </span>
                          {(riskAdjusted.playerReturn * 100).toFixed(2)}%
                        </div>
                        <div className="text-phosphor-mid font-bold tabular-nums text-right">
                          <span className="sm:hidden text-phosphor-dim font-normal">MCH </span>
                          {(riskAdjusted.machineReturn * 100).toFixed(2)}%
                        </div>

                        <div className="col-span-2 sm:col-span-1 text-phosphor-dim mt-2 sm:mt-0">SHARPE</div>
                        <div className="text-phosphor font-bold tabular-nums text-left sm:text-right">
                          <span className="sm:hidden text-phosphor-dim font-normal">YOU </span>
                          {fmtSharpe(riskAdjusted.playerSharpe)}
                        </div>
                        <div className="text-phosphor-mid font-bold tabular-nums text-right">
                          <span className="sm:hidden text-phosphor-dim font-normal">MCH </span>
                          {fmtSharpe(riskAdjusted.machineSharpe)}
                        </div>
                      </div>
                      <div className="text-phosphor-dim/70 text-xs leading-snug mt-3 border-t border-phosphor/10 pt-2">
                        SHARPE IS RETURN PER UNIT OF RISK TAKEN. PER-CHECKPOINT,
                        RISK-FREE RATE 0, NOT ANNUALISED. THIS IS A RUN
                        STATISTIC, NOT A REFI BENCHMARK FIGURE.
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      {[
                        { label: 'PORTFOLIO VALUE', value: `$${Math.round(portfolio.value).toLocaleString()}`, warn: false },
                        { label: 'DRAWDOWN', value: `${(portfolio.drawdown * 100).toFixed(1)}%`, warn: portfolio.drawdown < -0.10 },
                        { label: 'VOLATILITY', value: `${(portfolio.volatility * 100).toFixed(1)}%`, warn: portfolio.volatility > 0.25 },
                        { label: 'TURNOVER USED', value: `${(portfolio.turnoverUsed * 100).toFixed(0)}%`, warn: portfolio.turnoverUsed > 0.30 },
                        { label: 'CASH WEIGHT', value: `${(portfolio.cashWeight * 100).toFixed(0)}%`, warn: portfolio.cashWeight < 0.05 },
                        { label: 'CORRELATION', value: portfolio.correlationIndex.toFixed(2), warn: portfolio.correlationIndex > 0.80 },
                      ].map(m => (
                        <div key={m.label} className="terminal-panel p-3">
                          <div className="text-phosphor-dim text-xs tracking-widest mb-1">{m.label}</div>
                          <div className={`text-sm font-bold ${m.warn ? 'text-alert-amber' : 'text-phosphor'}`}>
                            {m.value}
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="terminal-panel p-4">
                      <div className="text-phosphor-dim text-xs tracking-widest mb-3">SECTOR EXPOSURE</div>
                      <div className="space-y-2">
                        {Object.entries(portfolio.sectorExposure).map(([sector, pct]) => (
                          <div key={sector}>
                            <div className="flex justify-between text-xs mb-0.5">
                              <span className="text-phosphor-dim">{sector}</span>
                              <span className={pct > 0.25 ? 'text-alert-amber' : 'text-phosphor'}>
                                {Math.round(pct * 100)}%
                              </span>
                            </div>
                            <div className="h-1 bg-phosphor/10">
                              <div
                                className={`h-full transition-all ${pct > 0.25 ? 'bg-alert-amber' : 'bg-phosphor/40'}`}
                                style={{ width: `${Math.min(100, pct * 300)}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {cp.isRegimeChange && (
                      <div className="border border-phosphor/25 bg-phosphor/5 px-4 py-2.5 text-phosphor text-xs tracking-widest">
                        ✓ RISK CONSULTED BEFORE A REGIME CALL. THIS IS RECORDED.
                      </div>
                    )}

                    {isObservation && (
                      <div className="border border-risk-red/60 bg-risk-red/5 px-4 py-3 text-risk-red text-xs leading-relaxed">
                        OBSERVATION MODE ACTIVE. DRAWDOWN {Math.abs(portfolio.drawdown * 100).toFixed(1)}% EXCEEDS THE {riskLimitPct} THRESHOLD. RUN CONTINUES, MACHINE COMPARISON ONLY.
                      </div>
                    )}
                  </div>
                )}

                {/* DECIDE panel: stance, thesis, conviction */}
                {activePanel === 'DECIDE' && (
                  <div className="p-5">

                    {/* ── 1. Stance ── */}
                    <div className="text-phosphor-dim text-xs tracking-widest mb-2">
                      1 · STANCE <span className="text-phosphor-dim/60">· YOUR MOVE</span>
                    </div>
                    <div className="space-y-2 mb-6" ref={measureDecisionRegion}>
                      {branches.map((branch, i) => {
                        const unavailableReason = stanceUnavailableReason(portfolio, branch.actionCode, cp);
                        const selected = stance === branch.actionCode;
                        const cost = turnoverCostFor(portfolio, branch.actionCode, cp);
                        return (
                          <PullToCommit
                            key={branch.actionCode}
                            branch={branch}
                            index={i}
                            affordable={unavailableReason === null}
                            unavailableReason={unavailableReason}
                            overAllowance={exceedsAllowance(run, branch.actionCode, cp)}
                            turnoverCost={cost}
                            checkpointSequence={run.currentCheckpoint}
                            selected={selected}
                            reducedMotion={reducedMotion}
                            muted={audioMuted}
                            deviceClass={deviceClass}
                            regionBounds={regionBounds}
                            previousConviction={previousConviction}
                            onCommit={conviction => submitDecision({ action: branch.actionCode, conviction })}
                            onOpenFocusedControls={() => openFocusedControls(branch)}
                          />
                        );
                      })}
                    </div>

                    {/* ── 2. Conviction ── */}
                    {/* The control spans 50 to 95 at every checkpoint. During
                        CP1 to CP4 a governor caps the value at 75; the span
                        itself never moves, so the scale the player learns here
                        is the scale they keep. */}
                    <div className={stance ? '' : 'opacity-40 pointer-events-none'}>
                      <div className="flex items-baseline justify-between mb-2">
                        <span className="text-phosphor-dim text-xs tracking-widest">2 · CONVICTION <span className="text-phosphor-dim/60">· HOW STRONGLY YOU BELIEVE IT</span></span>
                        <span className="text-phosphor text-lg font-bold tabular-nums">{conviction}</span>
                      </div>

                      <div className="flex items-center gap-3">
                        <button
                          onClick={() => adjustConviction(conviction - CONVICTION_KEY_STEP_COARSE)}
                          aria-label="LOWER CONVICTION BY FIVE"
                          className="w-8 h-8 border border-phosphor/25 text-phosphor-dim hover:text-phosphor hover:border-phosphor/50 transition-colors"
                        >
                          −
                        </button>

                        <div className="flex-1 relative">
                          <input
                            type="range"
                            min={span.min}
                            max={span.max}
                            step={CONVICTION_KEY_STEP}
                            value={conviction}
                            onChange={e => adjustConviction(Number(e.target.value))}
                            ref={convictionInputRef}
                            aria-label="CONVICTION"
                            aria-valuemin={governor.min}
                            aria-valuemax={governor.max}
                            aria-valuenow={conviction}
                            className="w-full accent-phosphor relative z-10"
                          />
                          {/* Detent ticks. Landmarks at 70, 85 and 95 are heavier:
                              the same three the hand learns from the pull. */}
                          <div className="flex justify-between px-0.5 mt-0.5" aria-hidden="true">
                            {Array.from(
                              { length: (span.max - span.min) / CONVICTION_KEY_STEP_COARSE + 1 },
                              (_, i) => span.min + i * CONVICTION_KEY_STEP_COARSE,
                            ).map(v => (
                              <span
                                key={v}
                                className={`w-px ${
                                  isLandmark(v) ? 'h-2 bg-phosphor/70'
                                    : isDetent(v) ? 'h-1 bg-phosphor/25'
                                    : 'h-1 bg-transparent'
                                } ${governed && v > governor.max ? 'opacity-25' : ''}`}
                              />
                            ))}
                          </div>
                          {/* The governor: a visible limiter over the part of the
                              span this checkpoint cannot reach. */}
                          {governed && (
                            <div
                              className="absolute top-0 h-1.5 bg-alert-amber/20 border-l border-alert-amber/50 pointer-events-none"
                              style={{
                                left: `${((governor.max - span.min) / (span.max - span.min)) * 100}%`,
                                right: 0,
                              }}
                              aria-hidden="true"
                            />
                          )}
                        </div>

                        <button
                          onClick={() => adjustConviction(conviction + CONVICTION_KEY_STEP_COARSE)}
                          aria-label="RAISE CONVICTION BY FIVE"
                          className="w-8 h-8 border border-phosphor/25 text-phosphor-dim hover:text-phosphor hover:border-phosphor/50 transition-colors"
                        >
                          +
                        </button>
                      </div>

                      <div className="flex justify-between text-phosphor-dim text-xs mt-1">
                        <span>{span.min}</span>
                        <span>{span.max}</span>
                      </div>

                      <div className="text-phosphor-dim text-xs tracking-widest mt-1 mb-1">
                        {governed ? GOVERNOR_CAPTION : 'ARROWS ADJUST BY 1 · SHIFT OR PAGE KEYS BY 5'}
                      </div>
                      <div className="mb-6" />
                    </div>

                    {/* The confirmation reads here; the control that acts on
                        it lives in the screen's action zone with every other
                        primary action. */}
                    {commitConfirm && (
                      <div className="border border-phosphor/40 bg-phosphor/5 p-4 animate-boot-fade">
                        <div className="text-phosphor-dim text-xs tracking-widest mb-2">CONFIRM DECISION</div>
                        <div className="text-phosphor text-sm font-bold mb-1">
                          {selectedBranch ? stanceTitle(selectedBranch) : stance}
                        </div>
                        <div className="text-phosphor-mid text-xs mb-1">
                          CONVICTION {conviction}
                        </div>
                        <div className="text-phosphor-dim text-xs">
                          TURNOVER COST {stance ? (turnoverCostFor(portfolio, stance, cp) * 100).toFixed(1) : 0}%. THIS CANNOT BE UNDONE. THE MARKET WILL RESOLVE.
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}

          {/* ── Thesis quick-pick: after the commit, before the reveal ── */}
          {thesisPrompt && lastDecision && selectedCommittedBranch && (
            <div className="flex-1 flex flex-col items-center justify-center p-6 animate-boot-fade">
              <div className="text-phosphor text-xs tracking-widest mb-1">
                {stanceTitle(selectedCommittedBranch)} · CONVICTION {confidenceToConviction(lastDecision.confidence ?? 0)}
              </div>
              <div className="text-phosphor-dim text-xs tracking-widest mb-5">
                DECISION LOCKED. THE MARKET RESOLVES WHEN YOU ANSWER.
              </div>

              <div className="text-phosphor text-2xl font-bold tracking-widest mb-5">WHY?</div>

              <div className="flex flex-wrap justify-center gap-2 max-w-xl">
                {thesisOptionsFor(selectedCommittedBranch).map((t, i) => (
                  <button
                    key={t.code}
                    onClick={() => pickThesis(t.code)}
                    className="px-4 py-2.5 text-xs tracking-widest border border-phosphor/30 text-phosphor-mid hover:border-phosphor hover:text-phosphor hover:bg-phosphor/10 transition-colors"
                  >
                    <span className="text-phosphor-dim/60 mr-2">[{i + 1}]</span>
                    {t.label}
                  </button>
                ))}
              </div>

              <button
                onClick={() => pickThesis(THESIS_TIMEOUT_CODE)}
                className="mt-5 text-phosphor-dim text-xs tracking-widest hover:text-phosphor-mid transition-colors"
              >
                SKIP · RESOLVE NOW →
              </button>

              {/* The auto-skip is disclosed, never sprung. Text carries the
                  state as well as the bar, so the meter is not the only
                  channel (§62).

                  The bar fills toward the resolution rather than draining
                  toward a deadline: the same fifteen seconds, read as the
                  market arriving instead of a questionnaire expiring. The
                  data model and timeout are untouched; on timeout the
                  decision records THESIS_UNSTATED exactly as before. */}
              <div className="mt-4 w-56" aria-live="polite">
                <div className="text-phosphor-dim/70 text-xs tracking-widest text-center mb-1.5">
                  MARKET RESOLVES IN {thesisSecondsLeft}s · THEN RECORDS AS THESIS UNSTATED
                </div>
                <div
                  className="h-0.5 bg-phosphor/10"
                  role="meter"
                  aria-label="TIME UNTIL THE MARKET RESOLVES WITHOUT A THESIS"
                  aria-valuenow={Math.ceil(THESIS_TIMEOUT_MS / 1000) - thesisSecondsLeft}
                  aria-valuemin={0}
                  aria-valuemax={Math.ceil(THESIS_TIMEOUT_MS / 1000)}
                >
                  <div
                    className="h-full bg-phosphor/40 transition-[width] duration-300 ease-linear"
                    style={{
                      width: `${(1 - thesisSecondsLeft / Math.ceil(THESIS_TIMEOUT_MS / 1000)) * 100}%`,
                    }}
                  />
                </div>
              </div>
            </div>
          )}

          {/* ── Resolve / Compare / Learn ── */}
          {!thesisPrompt && (phase === 'RESOLVING' || phase === 'COMPARING' || phase === 'LEARNING') && lastCheckpointScore && verdict && (
            <div className="flex-1 min-h-0 overflow-y-auto p-6">
              {/* The race. Five beats: lock, resolve, flip, score, verdict.
                  Replaces the instant text result: the payoff of a trading
                  game is watching the market answer the call you locked. */}
              {phase === 'RESOLVING' && revealDelay === 0 ? (
                <div className="mb-5">
                  <ResolutionRace
                    playerReturn={racePlayerReturn}
                    machineReturn={raceMachineReturn}
                    volatilityDelta={cp.portfolioEffect.volatilityDelta}
                    correlationLevel={cp.portfolioEffect.correlationLevel}
                    seed={raceSeed}
                    checkpointSequence={run.currentCheckpoint}
                    playerAction={lastDecision?.actionCode ?? ''}
                    machineAction={lastDecision?.machineActionCode ?? cp.machineDecision.actionCode}
                    machineReason={lastDecision?.machineReason ?? cp.machineDecision.policyReason}
                    wire={(cp.eventFeed ?? []).map(e => e.text)}
                    conviction={
                      lastDecision?.confidence !== undefined
                        ? confidenceToConviction(lastDecision.confidence)
                        : CONVICTION_DEFAULT
                    }
                    score={lastCheckpointScore}
                    verdict={verdict}
                    par={cp.machinePar}
                    reducedMotion={reducedMotion}
                    onComplete={() => setRevealDelay(1)}
                  />
                </div>
              ) : (
                <>
                {/* The resolved field, with the pre-commit allocation ghosted
                    beneath it. The channels are deliberately separate and the
                    copy states them: the engine moves allocation only when
                    the PLAYER acts (simulatePortfolioAdvance changes cash and
                    PnL, it does not mark position weights to market), so
                    area/outline carry the stance and PnL carries the market.
                    Reveal side only, after resolution. */}
                <div
                  className="mb-5 border border-phosphor/10 bg-terminal-deep/40 p-3 transition-opacity duration-500"
                  style={{ opacity: revealDelay, transitionDelay: reducedMotion ? '0ms' : '350ms' }}
                  data-testid="block-field-reveal"
                >
                  <div className="text-phosphor-dim text-xs tracking-widest">BLOCK FIELD</div>
                  <div className="text-phosphor text-xs tracking-widest mb-2">YOUR PORTFOLIO AFTER THIS STANCE</div>
                  <BlockField
                    blocks={blocksFromPortfolio(portfolio.positions, portfolio.cashWeight)}
                    previous={blocksBeforeRef.current.length > 0 ? blocksBeforeRef.current : null}
                    height={150}
                    reducedMotion={reducedMotion}
                    caption="AREA = YOUR ALLOCATION NOW · OUTLINE = BEFORE YOUR STANCE"
                    resolved
                    marketMove={
                      valueBeforeRef.current !== null && valueBeforeRef.current > 0
                        ? portfolio.value / valueBeforeRef.current - 1
                        : null
                    }
                  />
                </div>
                {/* Stacked until there is room for two columns.
                    Found on a real phone: two fixed columns at every width left
                    each panel about 150pt, and a long action code (
                    ROTATE_DEFENSIVE) painted straight across the machine panel
                    beside it. The page never scrolled sideways, so a
                    document-level overflow check could not see it. Android
                    Chrome scales text in ways desktop emulation does not, so
                    the cell cannot assume a font size: it gets the full width
                    on a phone, and the code is allowed to break rather than
                    escape. */}
                <div
                  className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-5 transition-opacity duration-500"
                  style={{ opacity: revealDelay, transitionDelay: reducedMotion ? '0ms' : '350ms' }}
                >
                  <div className="border border-phosphor/20 bg-terminal-deep/40 p-4 min-w-0">
                    <div className="text-phosphor-dim text-xs tracking-widest mb-2">YOUR CALL</div>
                    <div className="text-phosphor text-xl font-bold tracking-wide break-words">
                      {lastDecision?.actionCode}
                    </div>
                    <div className="text-phosphor-dim text-xs mt-1">
                      {thesisLabel(lastDecision?.thesisCode)} · CONVICTION {confidenceToConviction(lastDecision?.confidence ?? 0)}
                    </div>
                  </div>
                  <MachineReveal
                    machineName={opponentLabel}
                    action={lastDecision?.machineActionCode ?? cp.machineDecision.actionCode}
                    reasoning={lastDecision?.machineReason ?? cp.machineDecision.policyReason}
                    reducedMotion={reducedMotion}
                  />
                </div>

                {/* The player's own machine rode along and made its call from
                    the same cutoff (docs/PLAN-endgame.md step 1). Shown under
                    the two calls above so the question the builder exists to
                    answer, "what would my rules have done here", is answered
                    at every reveal rather than only in a stress test. */}
                {run.deployed && lastDecision?.deployedActionCode && (
                  <div
                    className="mb-5 transition-opacity duration-500"
                    style={{ opacity: revealDelay, transitionDelay: reducedMotion ? '0ms' : '350ms' }}
                    data-testid="deployed-reveal"
                  >
                    <MachineReveal
                      machineName={`YOUR MACHINE ${run.deployed.version}`}
                      action={lastDecision.deployedActionCode}
                      reasoning={lastDecision.deployedReason}
                      reducedMotion={reducedMotion}
                    />
                    <div className="text-phosphor-dim text-xs tracking-widest mt-1 tabular-nums">
                      CONVICTION {lastDecision.deployedConviction ?? '--'} · RUNNING SCORE {run.deployedAgent?.score ?? '--'} · BUILD {run.deployed.buildHash}
                    </div>
                  </div>
                )}
                </>
              )}

              {/* Score card */}
              <div
                className="border px-5 py-4 mb-4 transition-opacity duration-700"
                style={{
                  borderColor: getQualityColor(lastCheckpointScore.quality) + '60',
                  opacity: revealDelay,
                }}
              >
                <div className="flex justify-between items-center mb-3">
                  <div>
                    <div className="text-phosphor-dim text-xs tracking-widest">CHECKPOINT SCORE</div>
                    <div className="text-4xl font-bold mt-1" style={{ color: getQualityColor(lastCheckpointScore.quality) }}>
                      {lastCheckpointScore.totalScore}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-phosphor-dim text-xs tracking-widest">MACHINE</div>
                    <div className="text-2xl font-bold text-phosphor-mid mt-1">{lastCheckpointScore.machineScore}</div>
                    <div className="text-phosphor-dim text-xs tracking-widest mt-0.5">PAR {cp.machinePar} <span className="text-phosphor-dim/60">· MACHINE TARGET</span></div>
                  </div>
                </div>

                {/* The verdict. One headline, and a nudge only where the
                    result went the player's way. The sign of what is said
                    always matches the sign of the score. */}
                <div
                  className={`text-sm font-bold tracking-wide mb-1 ${
                    verdict.sign === 'UNDER_PAR' ? 'text-alert-amber'
                      : verdict.sign === 'AT_PAR' ? 'text-phosphor-mid'
                      : 'text-paper-green'
                  }`}
                >
                  {verdictStamp(verdict.sign, verdict.margin)}
                </div>
                <div className="text-phosphor-mid text-xs leading-relaxed">
                  {verdict.headline}
                </div>
                {verdict.nudge && (
                  <div className="text-phosphor-dim text-xs leading-relaxed mt-2 border-l border-phosphor/20 pl-2">
                    {verdict.nudge}
                  </div>
                )}

                {earnedProcessCredit && (
                  <div className="text-paper-green text-xs tracking-wide mt-2">
                    PROCESS: CONSULTED RISK BEFORE A REGIME CALL. +
                  </div>
                )}

                <button
                  onClick={() => setShowBreakdown(v => !v)}
                  aria-expanded={showBreakdown}
                  className="mt-3 text-phosphor-dim text-xs tracking-widest hover:text-phosphor transition-colors"
                >
                  {showBreakdown ? 'HIDE' : 'SEE WHY'}
                </button>

                {showBreakdown && (
                  <div className="mt-3 border-t border-phosphor/15 pt-3 space-y-3">
                    {/* Why first: the one-paragraph cause a player asked for
                        when they pressed SEE WHY. The decomposition follows for
                        anyone who wants to see which component moved the
                        total. Same data as before, in the order a person
                        reads it. */}
                    <div>
                      <div className="text-phosphor-dim text-xs tracking-widest mb-1">WHY</div>
                      <div className="text-phosphor-mid text-xs leading-relaxed">{cp.teachingPoint}</div>
                      {cp.isHoldValid && lastDecision?.actionCode === 'HOLD' && cp.holdTeaching && (
                        <div className="mt-2 text-paper-green text-xs">✓ {cp.holdTeaching}</div>
                      )}
                    </div>

                    <CheckpointAnalysis
                      score={lastCheckpointScore}
                      confidence={lastDecision?.confidence ?? 0.5}
                    />
                  </div>
                )}
              </div>

              {/* Machine reasoning */}
              <div className="mb-4 transition-opacity duration-700" style={{ opacity: revealDelay, transitionDelay: reducedMotion ? '0ms' : '350ms' }}>
                <div className="text-phosphor-dim text-xs tracking-widest mb-2">{opponentLabel} REASONING</div>
                <div className="space-y-1">
                  {opponentReasoning.map((r, i) => (
                    <div key={i} className="text-phosphor-dim text-xs border-l border-phosphor/20 pl-2">{r}</div>
                  ))}
                </div>
              </div>

              {xpJustEarned > 0 && (
                <div className="text-paper-green text-xs tracking-widest mb-4 transition-opacity duration-700" style={{ opacity: revealDelay, transitionDelay: reducedMotion ? '0ms' : '350ms' }}>
                  + {xpJustEarned} ALPHA XP EARNED
                </div>
              )}

              {/* Act break. A phase of the arena has closed: say what it was,
                  what the player did in it, and that this is a place to stop.
                  Plain text with no motion of its own, so there is nothing to
                  replace under reduced motion (§62). */}
              {actBreak && closedAct && (
                <div className="border border-phosphor/25 bg-terminal-deep/60 p-4 mb-4" data-testid="act-break">
                  <div className="text-phosphor text-xs tracking-widest mb-3">
                    ACT {actBreak.closed.index} OF {actBreak.actCount} CLOSED · {phaseLabel(actBreak.closed.phase)}
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs mb-3">
                    <Stat label="CHECKPOINTS" value={String(closedAct.played)} />
                    <Stat label="YOU VS PAR" value={parMargin(closedAct.points, closedAct.par)} />
                    <Stat label="TRADES" value={String(closedAct.trades)} note={`${opponentLabel} ${closedAct.machineTrades}`} />
                  </div>
                  <div className="text-phosphor-mid text-xs leading-relaxed">
                    NEXT: {phaseLabel(actBreak.next.phase)}. YOUR RUN IS SAVED ON THIS
                    DEVICE, SO THIS IS A PLACE TO STOP AND COME BACK.
                  </div>
                </div>
              )}

            </div>
          )}

          {/* ── COMPLETE ── */}
          {phase === 'COMPLETE' && (
            <div className="flex-1 min-h-0 overflow-y-auto p-6">
            <div className="min-h-full flex flex-col items-center justify-center">
              <div className="text-phosphor-dim text-xs tracking-widest mb-2">RUN COMPLETE</div>
              <div className={`text-3xl font-bold mb-2 ${beatTheMachine ? 'text-paper-green' : 'text-phosphor'}`}>
                {beatTheMachine ? 'MACHINE BEATEN' : 'MACHINE WINS'}
              </div>
              <div className="text-phosphor-mid text-sm mb-2 tabular-nums">
                YOU {run.playerScore} · {opponentLabel} {run.machineScore}
              </div>
              {/* The run's shape. The total above cannot tell a steady run
                  from one that collapsed once; the trace and the acts can. */}
              <div className="w-full max-w-md mt-4 mb-4" data-testid="run-shape">
                <ScoreTrace
                  scores={run.decisions.map(d => d.scoreContribution)}
                  pars={run.decisions.map(d => getCheckpoint(run.arenaId, d.checkpointSequence)?.machinePar ?? 0)}
                />
                {playedInActs(run.arenaId) && (
                  <div className="mt-4 border-t border-phosphor/15 pt-3 space-y-1 text-xs">
                    {actLines(run.arenaId, run.decisions).map(l => (
                      <div key={l.index} className="flex justify-between gap-3">
                        <span className="text-phosphor-dim truncate">ACT {l.index} · {phaseLabel(l.phase)}</span>
                        <span className="text-phosphor-mid tabular-nums whitespace-nowrap">{parMargin(l.points, l.par)}</span>
                      </div>
                    ))}
                  </div>
                )}
                <div className="mt-4 text-phosphor-dim text-xs leading-relaxed text-center">
                  THE WINDOW IS CLOSED. NEITHER SIDE KNEW WHAT CAME NEXT.
                </div>
              </div>
              {run.deployed && run.deployedAgent && (
                <div className="text-center mb-4" data-testid="deployed-result">
                  <div className="text-phosphor text-sm tabular-nums">
                    YOUR MACHINE {run.deployed.version} · {run.deployedAgent.score}
                  </div>
                  <div className="text-phosphor-dim text-xs tracking-widest mt-1 max-w-md leading-relaxed">
                    {run.deployedAgent.score > run.playerScore
                      ? 'YOUR MACHINE OUTSCORED YOU. THE RULES HELD WHERE YOU DID NOT.'
                      : run.deployedAgent.score < run.playerScore
                        ? 'YOU OUTSCORED YOUR MACHINE. WRITE DOWN WHAT YOU KNEW THAT IT DID NOT.'
                        : 'YOU AND YOUR MACHINE SCORED THE SAME. THE PROCESS IS YOURS EITHER WAY.'}
                  </div>
                </div>
              )}
              {observationReason && (
                <div className="text-risk-red text-xs tracking-widest text-center max-w-md mb-4 leading-relaxed">
                  {observationReason}
                </div>
              )}
            </div>
            </div>
          )}

          {/* ── Primary action ──
               Below the workspace, centred on the game axis, in every phase of
               the loop, so the control that advances the run is never the thing
               the player has to hunt for. */}
          {!thesisPrompt && (
            <ActionZone
              variant="inline"
              note={primaryNote}
              primary={primaryAction}
              secondaryLeft={
                commitConfirm ? (
                  <SecondaryAction label="Revise decision" onClick={() => setCommitConfirm(false)} />
                ) : undefined
              }
            />
          )}
        </div>

        {/* ── Right: status sidebar ── */}
        {/* ── Right: ambient context ──
             Desktop only, and it stays that way. Rank, decision log and machine
             evolution are context, not inputs to this checkpoint, and Addendum
             B holds the pre-commit surface at two elements. Small screens reach
             all of it through the hub rather than carrying it beside the
             decision. */}
        <div className={`hidden lg:flex w-52 flex-shrink-0 border-l border-phosphor/10 flex-col transition-opacity duration-300 ${railsDimmed ? 'opacity-40' : ''}`}>
          <div className="px-4 py-3 border-b border-phosphor/10 bg-terminal-deep/40">
            <div className="text-phosphor-dim text-xs tracking-widest mb-2">ALPHA PROFILE</div>
            <div className="text-phosphor text-xs font-bold">{state.profile.rankCode.replace(/_/g, ' ')}</div>
            <div className="text-phosphor-dim text-xs mt-0.5">{state.profile.alphaXp} XP</div>
          </div>

          <div className="flex-1 px-3 py-3 overflow-y-auto">
            <div className="text-phosphor-dim text-xs tracking-widest mb-2">DECISION LOG</div>
            <div className="space-y-1.5">
              {run.decisions.map((d, i) => (
                <div key={i} className="flex justify-between items-center text-xs">
                  <span className="text-phosphor-dim">CP{String(d.checkpointSequence).padStart(2, '0')}</span>
                  <span className={`font-bold ${
                    d.quality === 'EXCELLENT' ? 'text-paper-green' :
                    d.quality === 'GOOD' ? 'text-phosphor' :
                    d.quality === 'NEUTRAL' ? 'text-phosphor-mid' :
                    'text-alert-amber'
                  }`}>{d.actionCode}</span>
                  <span className="text-phosphor-dim">{d.scoreContribution}</span>
                </div>
              ))}
              {run.decisions.length === 0 && (
                <div className="text-phosphor-dim text-xs">NO DECISIONS YET</div>
              )}
            </div>
          </div>

          <div className="px-3 py-3 border-t border-phosphor/10">
            <MachineEvolution
              activeModules={run.activeModules}
              justUnlocked={moduleJustUnlocked ?? null}
              compact
            />
          </div>
        </div>
      </div>

      {/* The second Portfolio / Risk / Help bar that sat here is gone. The tab
          strip already opens both panels at every width, and ? HELP lives in
          the top bar. Two rows offering the same doors read as two things to
          do. One forward door per phase (PLAN-guidance-sweep law 1). */}

      {/* §56 spine: one question, the one this phase is answering. */}
      <FiveQuestionSpine
        focus={spineFocus}
        answers={{
          happening: `${getArena(run.arenaId)?.name ?? 'ARENA'} · ${cp.crisisDay} · ${cp.phase.replace(/_/g, ' ')}`,
          info: 'SIGNAL · PORTFOLIO · RISK. THEN DECIDE.',
          canDo: 'STANCE (YOUR MOVE) · CONVICTION · COMMIT',
          onCommit: 'THE MARKET RESOLVES. THEN THE MACHINE SHOWS ITS CALL.',
          vsMachine: `YOU ${run.playerScore} · MACHINE ${run.machineScore}`,
        }}
      />

      {/* First-run guided spotlight on Checkpoint 1 — points at the signal,
          then the moves, so the player is never dropped in without direction. */}
      {/* Module unlock spotlight. One overlay at a time (§11), so it yields
          to the CP1 coach; in practice they never collide, since the earliest
          unlock lands on CP4. It points at the tab the unlock just created,
          says what the module is for, and leaves the panel open behind it. */}
      {(() => {
        const coachActive = !coachDone && run.currentCheckpoint === 1;
        // Only over the decision surface. The tab it points at exists only
        // there, and a notice with no target degrades into a full-screen
        // modal, which must never land over a resolution.
        if (!moduleJustUnlocked || coachActive || !decisionPhase) return null;
        const dest = MODULE_DEST[moduleJustUnlocked];
        const def = getModuleByCode(moduleJustUnlocked);
        const name = def?.label ?? moduleJustUnlocked.replace(/_/g, ' ');
        return (
          <Spotlight
            targetSelector={dest ? `[data-spotlight="tab-${dest.panel}"]` : null}
            watch={[moduleJustUnlocked, activePanel]}
            title={`MODULE UNLOCKED · ${name}`}
            body={
              <>
                {/* The module table's descriptions are phrases, not sentences,
                    so they carry no terminating period of their own. */}
                {def ? `${def.description}.` : 'A new module is available in your terminal.'}
                {dest && (
                  <>
                    {' '}It is open now, on the {dest.label} tab. Press [{dest.key}] to
                    return to it at any checkpoint.
                  </>
                )}
              </>
            }
            hint={def?.unlockRequirement ? `EARNED: ${def.unlockRequirement.toUpperCase()}` : undefined}
            step={{ current: 1, total: 1 }}
            nextLabel="GOT IT ▶"
            onNext={clearModuleUnlock}
            /* No onSkip: this is a one-step notice, and the Spotlight renders
               that affordance as "SKIP TUTORIAL", which this is not. */
            reducedMotion={reducedMotion}
          />
        );
      })()}

      {(() => {
        const coachActive = !coachDone && run.currentCheckpoint === 1 &&
          (run.phase === 'SIGNAL' || run.phase === 'INVESTIGATING');
        if (!coachActive) return null;
        const cs = COACH_STEPS[coachStep];
        return (
          <Spotlight
            targetSelector={cs.sel}
            watch={[coachStep, activePanel]}
            title={cs.title}
            body={cs.body}
            hint={cs.hint}
            step={{ current: coachStep + 1, total: COACH_STEPS.length }}
            nextLabel={coachStep === COACH_STEPS.length - 1 ? 'GOT IT: LET ME PLAY ▶' : 'NEXT →'}
            onNext={() => { if (coachStep < COACH_STEPS.length - 1) setCoachStep(s => s + 1); else finishCoach(); }}
            onBack={coachStep > 0 ? () => setCoachStep(s => Math.max(0, s - 1)) : undefined}
            onSkip={finishCoach}
            reducedMotion={reducedMotion}
          />
        );
      })()}
    </div>
  );
}

/** One figure in the resume card. */
function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div>
      <div className="text-phosphor-dim tracking-widest" style={{ fontSize: '10px' }}>{label}</div>
      <div className="text-phosphor font-bold tabular-nums mt-0.5">{value}</div>
      {note && <div className="text-phosphor-dim mt-0.5" style={{ fontSize: '10px' }}>{note}</div>}
    </div>
  );
}
