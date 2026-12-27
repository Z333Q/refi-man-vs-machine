import { useState, useEffect, useCallback } from 'react';
import { GameProvider } from './context/GameContext';
import type { ArenaId } from './lib/gameTypes';
import { TipProvider } from './context/TipContext';
import TipOverlay from './components/TipOverlay';
import { VisualEventProvider } from './components/game/VisualEventLayer';
import { SoundProvider, SoundToggle, useSound } from './context/SoundContext';
import BootScreen from './screens/BootScreen';
import TitleScreen from './screens/TitleScreen';
import { OnboardingBridge } from './components/onboarding/OnboardingBridge';
import { hasMadeFirstDecision } from './lib/playerEntry';
import ArenaMapScreen from './screens/ArenaMapScreen';
import ArenaBriefingScreen from './screens/ArenaBriefingScreen';
import MachineCardScreen from './screens/MachineCardScreen';
import CoreLoopScreen from './screens/CoreLoopScreen';
import MachineRevealScreen from './screens/MachineRevealScreen';
import CheckpointScoreScreen from './screens/CheckpointScoreScreen';
import AutopsyScreen from './screens/AutopsyScreen';
import AlphaProfileScreen from './screens/AlphaProfileScreen';
import BasketWriterScreen from './screens/BasketWriterScreen';
import TacoUnlockScreen from './screens/TacoUnlockScreen';
import DailyTapeScreen from './screens/DailyTapeScreen';
import MachineLadderScreen from './screens/MachineLadderScreen';
import MachineBuilderScreen from './screens/MachineBuilderScreen';
import ProgressionHubScreen from './screens/ProgressionHubScreen';
import TutorialScreen from './screens/TutorialScreen';
import HelpScreen from './screens/HelpScreen';

type Screen =
  | 'boot'
  | 'landing'
  | 'tutorial'
  | 'arena-map'
  | 'arena-briefing'
  | 'machine-card'
  | 'core-loop'
  | 'machine-reveal'
  | 'checkpoint-score'
  | 'autopsy'
  | 'alpha-profile'
  | 'basket-writer'
  | 'taco-unlock'
  | 'daily-tape'
  | 'machine-ladder'
  | 'machine-builder'
  | 'progression-hub';

const NAV_LABELS: Partial<Record<Screen, string>> = {
  landing: 'LANDING',
  tutorial: 'TUTORIAL',
  'arena-map': 'ARENA MAP',
  'arena-briefing': 'BRIEFING',
  'machine-card': 'MACHINE CARD',
  'core-loop': 'CORE LOOP',
  'machine-reveal': 'REVEAL',
  'checkpoint-score': 'SCORE',
  autopsy: 'AUTOPSY',
  'alpha-profile': 'PROFILE',
  'basket-writer': 'BASKET',
  'taco-unlock': 'TACO UNLOCK',
  'daily-tape': 'DAILY TAPE',
  'machine-ladder': 'LADDER',
  'machine-builder': 'BUILDER',
  'progression-hub': 'HUB',
};

const DEMO_FLOW: Screen[] = [
  'landing',
  'tutorial',
  'progression-hub',
  'arena-map',
  'arena-briefing',
  'machine-card',
  'core-loop',
  'machine-reveal',
  'checkpoint-score',
  'autopsy',
  'alpha-profile',
  'basket-writer',
  'taco-unlock',
  'daily-tape',
  'machine-ladder',
  'machine-builder',
];

// Screens that take the full viewport with no nav overlay
const FULLSCREEN_SCREENS: Screen[] = ['core-loop', 'tutorial'];

function AppInner() {
  const [screen, setScreen] = useState<Screen>('boot');
  const [bootDone, setBootDone] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  // The arena the player picked on the map, carried into the run they start.
  const [pendingArena, setPendingArena] = useState<ArenaId>('covid_black_swan');
  // The opponent the player challenged on the ladder, carried the same way.
  // Entering through the map (not the ladder) faces the house rules machine.
  const [pendingMachine, setPendingMachine] = useState<string>('refi_rules');
  // Set only by the title screen's RESUME RUN, and dropped when the run screen
  // is left, so no other way into a run inherits it.
  const [resumeOnEnter, setResumeOnEnter] = useState(false);

  const go = useCallback((s: Screen) => setScreen(s), []);

  // The sound system follows the screen; it never names a cue itself
  // (src/lib/audioPolicy.ts decides what a screen sounds like).
  const { setScreen: reportScreenToSound } = useSound();
  useEffect(() => { reportScreenToSound(screen); }, [screen, reportScreenToSound]);

  const toggleHelp = useCallback(() => setShowHelp(h => !h), []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Help toggle: ? or F10
      if (e.key === '?' || e.key === 'F10') {
        e.preventDefault();
        toggleHelp();
        return;
      }
      // ESC closes help or navigates back
      if (e.key === 'Escape') {
        if (showHelp) {
          setShowHelp(false);
          return;
        }
        const backMap: Partial<Record<Screen, Screen>> = {
          tutorial: 'landing',
          'machine-card': 'arena-briefing',
          'arena-briefing': 'arena-map',
          'arena-map': 'landing',
          'machine-reveal': 'core-loop',
          autopsy: 'arena-map',
          'alpha-profile': 'autopsy',
          'basket-writer': 'alpha-profile',
          'taco-unlock': 'arena-map',
          'daily-tape': 'progression-hub',
          'machine-ladder': 'progression-hub',
          'machine-builder': 'progression-hub',
          'progression-hub': 'landing',
        };
        const back = backMap[screen];
        if (back) go(back);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [screen, go, showHelp, toggleHelp]);

  // The tutorial is a HELP reference now, not a gate: finishing it records
  // nothing. Whether a player is new is read from their decisions
  // (src/lib/playerEntry.ts), never from which screens they have seen.
  const handleTutorialComplete = () => go('arena-map');

  if (!bootDone) {
    return <BootScreen onComplete={() => {
      setBootDone(true);
      // Boot only flips the gate; advance the screen state machine to the
      // landing screen too, otherwise `screen` stays 'boot' — which has no
      // render case, leaving the content area blank below the nav bar.
      go('landing');
      // The TitleScreen now serves as the welcome/orientation surface, so we
      // no longer fire the FIRST_RUN_01_OBJECTIVE tip here — it duplicated the
      // title card as a blocking modal on top of it.
    }} />;
  }

  const isFullscreen = FULLSCREEN_SCREENS.includes(screen);
  const bridgeVisible = !isFullscreen && screen !== 'landing' && !showHelp;

  // What the fixed chrome occupies, declared once. The screens inside shrink by
  // exactly this, so a screen's own footer CTA can never land under the nav bar
  // or the onboarding bridge. NAV_BAR_H matches the nav's h-8; BRIDGE_H clears
  // the bridge's collapsed row plus its bottom-4 offset.
  const NAV_BAR_H = '2rem';
  const BRIDGE_H = '3.5rem';
  const chromeStyle = {
    '--chrome-top': isFullscreen ? '0px' : NAV_BAR_H,
    '--chrome-bottom': bridgeVisible ? BRIDGE_H : '0px',
  } as React.CSSProperties;

  return (
    <div className="min-h-screen bg-terminal-black">
      {/* Tip overlay — rendered above everything except help */}
      {!showHelp && <TipOverlay />}

      {/* Help overlay */}
      {showHelp && <HelpScreen onClose={() => setShowHelp(false)} />}

      {/* Never-trap onboarding bridge (§4.1): save-progress + optional exits
          into formal ReFi onboarding. Hidden on the attract screen and during
          fullscreen decision views. */}
      {bridgeVisible && <OnboardingBridge />}

      {/* Top chrome bar.
          In development it carries the DEMO jump strip so any screen can be
          opened directly. In production the strip does not exist: navigation
          is the product's own flow, and a player who can jump anywhere would
          mask every reachability defect the flow has (the e2e real-flow suite
          runs against the production build for exactly this reason). The bar
          itself remains in both modes because it is the permanent home of
          [?] HELP (Sec 13) on non-fullscreen screens. */}
      {!isFullscreen && (
        <div className="fixed top-0 left-0 right-0 z-50 border-b border-phosphor/15 bg-terminal-black/95">
          <div className="flex items-center h-8 px-4 gap-0 overflow-x-auto scrollbar-hide">
            {import.meta.env.DEV ? (
              <>
                <span className="font-mono text-xs text-phosphor-dim flex-shrink-0 mr-3 tracking-widest border-r border-phosphor/20 pr-3">
                  DEMO
                </span>
                {DEMO_FLOW.map((s, i) => (
                  <button
                    key={s}
                    onClick={() => go(s)}
                    className={`font-mono text-xs px-2.5 h-full border-r border-phosphor/10 flex-shrink-0 transition-colors whitespace-nowrap ${
                      screen === s
                        ? 'text-phosphor bg-phosphor/10'
                        : 'text-phosphor-dim hover:text-phosphor-mid hover:bg-phosphor/5'
                    }`}
                  >
                    {String(i + 1).padStart(2, '0')} {NAV_LABELS[s]}
                  </button>
                ))}
              </>
            ) : (
              <span className="font-mono text-xs text-phosphor-dim flex-shrink-0 tracking-widest">
                REFI ALPHA
              </span>
            )}
            <div className="ml-auto flex items-center h-full">
              <SoundToggle />
            </div>
            <button
              onClick={toggleHelp}
              className="font-mono text-xs px-2.5 h-full text-phosphor-dim hover:text-phosphor-mid transition-colors whitespace-nowrap"
            >
              ? HELP
            </button>
          </div>
        </div>
      )}

      <div className="app-chrome" style={chromeStyle}>
        {screen === 'landing' && (
          <TitleScreen
            onEnter={() => {
              // Straight into the arena. The tutorial used to gate this, which
              // put nine screens of reading and one explicitly unscored
              // practice commit between a visitor and their first real
              // decision: five to eight minutes to reach the thing the game is
              // actually about. CP1 is already a guided checkpoint with its own
              // coach, so it teaches by being played. The tutorial survives in
              // full as a HELP reference for anyone who wants it.
              //
              // A player who has made a decision before goes to the map. The
              // question is "have you played", never "have you read".
              go(hasMadeFirstDecision() ? 'arena-map' : 'core-loop');
            }}
            onResume={(record) => {
              setPendingArena(record.arenaId);
              setPendingMachine(record.machineId);
              setResumeOnEnter(true);
              go('core-loop');
            }}
            onDailyTape={() => go('daily-tape')}
          />
        )}
        {screen === 'tutorial' && (
          <TutorialScreen onComplete={handleTutorialComplete} />
        )}
        {screen === 'progression-hub' && (
          <ProgressionHubScreen
            onStartRun={() => go('arena-map')}
            onDailyTape={() => go('daily-tape')}
            onMachineLadder={() => go('machine-ladder')}
            onMachineBuilder={() => go('machine-builder')}
            onBack={() => go('landing')}
          />
        )}
        {screen === 'arena-map' && (
          <ArenaMapScreen
            onSelectArena={(arenaId) => {
              setPendingArena(arenaId);
              // Entering through the map faces the house machine; a ladder
              // challenge that was never started must not leak into it.
              setPendingMachine('refi_rules');
              // The final boss is briefed by its own unlock screen, which also
              // holds the gate (docs/PLAN-endgame.md step 3).
              go(arenaId === 'taco_protocol' ? 'taco-unlock' : 'arena-briefing');
            }}
            onBack={() => go('progression-hub')}
          />
        )}
        {screen === 'arena-briefing' && (
          <ArenaBriefingScreen
            arenaId={pendingArena}
            machineId={pendingMachine}
            onStart={() => go('core-loop')}
            onViewMachineCard={() => go('machine-card')}
            onBack={() => go('arena-map')}
          />
        )}
        {screen === 'machine-card' && (
          <MachineCardScreen onReturn={() => go('arena-briefing')} />
        )}
        {screen === 'core-loop' && (
          <CoreLoopScreen
            arenaId={pendingArena}
            machineId={pendingMachine}
            autoResume={resumeOnEnter}
            onComplete={() => { setResumeOnEnter(false); go('autopsy'); }}
            onBack={() => { setResumeOnEnter(false); go('arena-briefing'); }}
            onHelp={toggleHelp}
          />
        )}
        {screen === 'machine-reveal' && (
          <MachineRevealScreen onContinue={() => go('checkpoint-score')} />
        )}
        {screen === 'checkpoint-score' && (
          <CheckpointScoreScreen
            result="active"
            onContinue={() => go('arena-map')}
            onViewAutopsy={() => go('autopsy')}
          />
        )}
        {screen === 'autopsy' && (
          <AutopsyScreen
            onContinue={() => go('alpha-profile')}
            onRematch={(arenaId, machineId) => {
              setPendingArena(arenaId);
              setPendingMachine(machineId);
              // The final boss keeps its gate: a rematch goes back through it.
              go(arenaId === 'taco_protocol' ? 'taco-unlock' : 'core-loop');
            }}
          />
        )}
        {screen === 'alpha-profile' && (
          <AlphaProfileScreen
            onBasketWriter={() => go('basket-writer')}
            onArenaMap={() => go('arena-map')}
            onBack={() => go('autopsy')}
          />
        )}
        {screen === 'basket-writer' && (
          <BasketWriterScreen
            onBack={() => go('alpha-profile')}
            // Locking a basket is a record, not a door to the final boss. The
            // boss is reached from the map once its gate is met.
            onComplete={() => go('alpha-profile')}
          />
        )}
        {screen === 'taco-unlock' && (
          <TacoUnlockScreen
            onBack={() => go('arena-map')}
            onEnter={() => {
              // TACO is an arena like any other. It used to open a bespoke
              // screen with five hardcoded rounds and invented market numbers,
              // which meant the final boss produced no run record, no score
              // and no autopsy — it was not actually part of the game. It now
              // runs its five real checkpoints through the run engine.
              setPendingArena('taco_protocol');
              go('core-loop');
            }}
          />
        )}
        {screen === 'daily-tape' && (
          <DailyTapeScreen onBack={() => go('progression-hub')} />
        )}
        {screen === 'machine-ladder' && (
          <MachineLadderScreen
            onChallenge={(machineId) => {
              // The chosen opponent is part of run identity from here on
              // (2026-08-25 audit P0: this callback used to discard it).
              setPendingMachine(machineId);
              go('arena-briefing');
            }}
            onBack={() => go('progression-hub')}
          />
        )}
        {screen === 'machine-builder' && (
          <MachineBuilderScreen
            onBack={() => go('progression-hub')}
            onCompiled={() => go('arena-map')}
          />
        )}
      </div>
    </div>
  );
}

export default function App() {
  return (
    <GameProvider>
      <TipProvider>
        <SoundProvider>
          <VisualEventProvider>
            <AppInner />
          </VisualEventProvider>
        </SoundProvider>
      </TipProvider>
    </GameProvider>
  );
}
