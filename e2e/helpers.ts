import type { Page } from '@playwright/test';

/**
 * Shared drivers for the game's screens.
 *
 * Written as conditions rather than sleeps. The manual sessions that preceded
 * these tests failed mostly on timing guesses, and a helper that waits for the
 * thing it needs cannot make that mistake.
 */

/**
 * Land on a known screen via the demo nav.
 *
 * Deliberately does not reload when the app is already up. Reloading resets
 * App-level state, and the arena a player chose on the map lives there: a
 * helper that navigated by reloading silently sent every run back to the
 * default regime, which is how the first playthrough spec "failed" against
 * correct code.
 */
export async function gotoScreen(page: Page, label: string) {
  // Match the nav item by NAME only, never by its position in the strip.
  // These used to be addressed as '17 BUILDER'; removing one screen from the
  // demo flow renumbered everything after it and broke specs that had nothing
  // to do with the change.
  const nav = page.getByRole('button', { name: new RegExp(`\\d+\\s+${label}$`) });
  if (await nav.count() === 0) {
    await page.goto('/');
  }
  await nav.waitFor({ state: 'attached', timeout: 30_000 });
  // The nav is a horizontally scrolling strip. On a phone the later items sit
  // off-screen and are not "visible" until scrolled — which is correct
  // behaviour, not a defect, so the helper scrolls rather than the app
  // reflowing a 20-item strip onto a 393pt viewport.
  await nav.scrollIntoViewIfNeeded();
  await nav.click();
}

/** Enter the currently selected arena through the map and its briefing. */
export async function enterSelectedArena(page: Page) {
  await page.getByRole('button', { name: /ENTER ARENA/ }).click();
  const start = page.getByRole('button', { name: /START RUN/ });
  await start.waitFor({ state: 'visible', timeout: 20_000 });
  await start.click();
}

/**
 * Clear all game storage, so a spec never inherits another spec's progress.
 *
 * Preserves the onboarding flags a spec may have set through addInitScript:
 * clearing them here would reinstate the coaching spotlight that
 * skipFirstRunCoaching exists to suppress, and the spec would hang rather than
 * fail.
 */
export async function resetProgress(page: Page) {
  await page.goto('/');
  await page.evaluate(() => {
    const keep = ['refi_cp1_coached', 'refi_first_decision', 'refi_guidance_mode'];
    const saved = keep.map(k => [k, localStorage.getItem(k)] as const);
    localStorage.clear();
    for (const [k, v] of saved) if (v !== null) localStorage.setItem(k, v);
  });
}

/** Seed a finished run for an arena, which is how the map unlocks the next one. */
export async function seedFinishedRun(page: Page, arenaId: string) {
  await page.evaluate((id) => {
    const existing = JSON.parse(localStorage.getItem('refi_run_records') || '[]');
    existing.push({
      recordVersion: 1, runId: `seed_${id}`, seed: 1, arenaId: id, machineId: "refi_rules",
      state: 'COMPLETE', result: 'PASSED', currentCheckpoint: 1, totalCheckpoints: 1,
      playerScore: 70, machineScore: 68, criticalFailure: false, criticalFailureCheckpoint: null,
      portfolioValue: 101000, cashWeight: 0.2, drawdown: -0.05, volatility: 0.16, turnoverUsed: 0.3,
      decisions: [], startedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
      completedAt: '2026-01-02T00:00:00.000Z',
    });
    localStorage.setItem('refi_run_records', JSON.stringify(existing));
  }, arenaId);
}

/**
 * Close whatever tip, coaching spotlight or visual event is covering the
 * screen.
 *
 * Tips are modal: the card sits at z-70 over a scrim and swallows clicks meant
 * for the loop underneath. They also fire mid-decision (selecting a stance
 * triggers the risk tip), so dismissing once at the start of a checkpoint is
 * not enough — the card appears between choosing and committing.
 *
 * ESC is used rather than hunting for each tip's action label, because §13
 * makes it the documented dismissal for every non-blocking tip and the labels
 * differ per tip. That also means these specs exercise the keyboard path §9
 * requires rather than a bespoke test-only route.
 */
export async function dismissOverlays(page: Page) {
  for (let pass = 0; pass < 6; pass++) {
    // One DOM read per pass rather than a locator scan per candidate label.
    // The scan version cost roughly seven round trips each time and this runs
    // four times per checkpoint, which turned a legitimate playthrough into a
    // timeout.
    const state = await page.evaluate(() => {
      const text = document.body.innerText;
      const tipOpen = text.includes('GUIDANCE: FULL');
      const escDismissible = text.includes('ESC TO DISMISS');
      // Visible by geometry, not by offsetParent.
      //
      // offsetParent is null for anything inside a position:fixed ancestor,
      // which is every overlay in this app: the blocking visual events, the
      // spotlights, the tip cards. The filter therefore hid exactly the
      // buttons this helper exists to press, and a run that raised a blocking
      // DRAWDOWN WARNING sat in front of an [ACKNOWLEDGE] the helper could not
      // see until the test timed out (2026-09-12).
      const labels = [...document.querySelectorAll('button')]
        .filter(b => {
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .map(b => b.textContent?.trim() ?? '');
      return { tipOpen, escDismissible, labels };
    });

    if (state.tipOpen) {
      if (state.escDismissible) {
        await page.keyboard.press('Escape');
      } else {
        // A blocking tip has to be answered through one of its own actions.
        const card = page.locator('div').filter({ hasText: 'GUIDANCE: FULL' }).last();
        await card.getByRole('button').last().click({ timeout: 3_000 }).catch(() => {});
      }
      await page.waitForTimeout(150);
      continue;
    }

    // The coaching spotlight, the module-unlock spotlight and blocking visual
    // events carry real buttons. A player dismisses these to get on with the
    // checkpoint, so the helper does too.
    const blocking = ['SKIP TUTORIAL →', 'GOT IT — LET ME PLAY ▶', 'GOT IT ▶', '[CONTINUE]', '[ACKNOWLEDGE]', 'ENTER COVID', 'UNDERSTOOD'];
    const hit = state.labels.find(l => blocking.some(b => l.startsWith(b)));
    if (!hit) break;
    await page.getByRole('button', { name: hit, exact: true }).first()
      .click({ timeout: 3_000 }).catch(() => {});
    await page.waitForTimeout(150);
  }
}

/**
 * Mark the first-run coaching as seen.
 *
 * Specs that are not about onboarding should not have to walk through it, and
 * a spec that clicked past it would be asserting the coaching rather than the
 * thing under test. The dedicated onboarding spec clears this flag instead.
 */
export async function skipFirstRunCoaching(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('refi_cp1_coached', '1');
    localStorage.setItem('refi_first_decision', '1');
    // Guidance OFF (§13 lists it as a real player mode).
    //
    // Tips are a queue: dismissing one lets the next open, and they fire
    // mid-decision, so a spec about the loop spends its time racing the tip
    // system instead of testing the loop. Turning guidance off is what a player
    // who wants that does, and the tip system keeps its own spec.
    localStorage.setItem('refi_guidance_mode', 'OFF');
  });
}

/** Read the checkpoint the run is on, for progress detection. */
async function currentCheckpoint(page: Page): Promise<number | null> {
  const t = await page.locator('body').innerText().catch(() => '');
  const m = t.match(/CP (\d+) \/ (\d+)/);
  return m ? Number(m[1]) : null;
}

/**
 * Drive a run to its end, returning how many checkpoints were committed.
 *
 * Stops and throws the moment the checkpoint number stops advancing, rather
 * than looping until the test times out. A timeout says only that something is
 * wrong; this says which checkpoint stopped moving, which is the difference
 * between a diagnosis and a restart.
 */
export async function playToEnd(page: Page, maxCheckpoints = 30): Promise<number> {
  let committed = 0;
  let lastSeen = await currentCheckpoint(page);

  for (let i = 0; i < maxCheckpoints; i++) {
    const more = await playCheckpoint(page);
    committed += 1;
    if (!more) return committed;

    const now = await currentCheckpoint(page);
    if (now !== null && lastSeen !== null && now <= lastSeen) {
      throw new Error(
        `run stopped advancing at checkpoint ${now} after ${committed} commits`,
      );
    }
    lastSeen = now;
  }
  throw new Error(`run did not finish within ${maxCheckpoints} checkpoints`);
}

/**
 * Commit one checkpoint in the core loop.
 *
 * Returns false when the run has finished, so a caller can drive to the end
 * without knowing the arena's length.
 */
export async function playCheckpoint(page: Page): Promise<boolean> {
  await dismissOverlays(page);

  // Finished?
  if (await page.getByRole('button', { name: /VIEW RUN RESULTS/ }).count() > 0) return false;

  // Open the decide panel.
  //
  // A blocking visual event (REGIME_SHIFT on a regime-change checkpoint) can
  // land after the sweep above: the event queue promotes it only once the
  // previous checkpoint's advantage flash has finished, up to about two
  // seconds after the new signal is on screen. An unbounded click behind that
  // dialog retried until the test timed out (seen on CP 04, 2026-09-05). Bound
  // the click and sweep again on interception, the way a player would read the
  // dialog and press its button.
  const decide = page.getByRole('button', { name: /^DECIDE/ }).first();
  for (let attempt = 0; attempt < 5 && await decide.count() > 0; attempt++) {
    const clicked = await decide.click({ timeout: 2_000 }).then(() => true, () => false);
    if (clicked) break;
    await dismissOverlays(page);
  }

  // Pick a stance the run can still afford.
  //
  // The keyboard is the documented alternative to the pull gesture (§9 requires
  // parity, and every key has a visible equivalent). A real key press rather
  // than a synthesised KeyboardEvent: the synthetic one is untrusted and
  // reaches the window listener only by accident of bubbling, so it proves
  // nothing about what a player can do.
  //
  // Trying each slot in turn matters. A stance that would move nothing on the
  // book (cash already at its ceiling, say) is refused by its card, so a
  // helper that always pressed 1 could stall on a correctly-behaving screen
  // and report it as a hang, which is exactly what it once did.
  // Move focus to the page before pressing a stance key. Bounded: an
  // unbounded click retries against whatever is covering the body, and a
  // blocking visual event landing here turned the whole run into a hang rather
  // than a failure — the drawdown warning raised by the previous checkpoint's
  // resolved portfolio does exactly that (2026-09-12).
  await page.locator('body').click({ position: { x: 5, y: 5 }, timeout: 2_000 }).catch(() => {});

  let selected = false;
  for (const key of ['1', '2', '3', '4']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(150);
    if (await page.getByRole('button', { name: /REVIEW & COMMIT/ }).count() > 0) {
      selected = true;
      break;
    }
  }

  if (!selected) {
    // HOLD is always authored and always free, so it is the floor. If even it
    // cannot be selected, the screen is genuinely stuck and the wait below
    // will say so.
    const holdCard = page.locator('div[class*="select-none"]').filter({ hasText: 'HOLD' }).first();
    if (await holdCard.count() > 0) await holdCard.click({ timeout: 3_000 }).catch(() => {});
  }

  /**
   * Click a control that an overlay may be covering.
   *
   * Playwright refuses to click an element another element intercepts, and an
   * unbounded click retries against that forever. Every blocking visual event
   * in this app draws a full-viewport scrim, so any of them landing between
   * the sweep and the click turns the click into a hang rather than a failure
   * — which is exactly what it did once real allocation started raising CASH
   * RAISED and the drawdown warning mid-run (2026-09-12).
   *
   * So: sweep, try, sweep again. A player does the same thing.
   */
  const clickThrough = async (locator: ReturnType<typeof page.getByRole>, what: string) => {
    for (let attempt = 0; attempt < 6; attempt++) {
      await dismissOverlays(page);
      const ok = await locator.click({ timeout: 3_000 }).then(() => true, () => false);
      if (ok) return;
    }
    throw new Error(`${what} stayed unreachable behind an overlay after six sweeps`);
  };

  const review = page.getByRole('button', { name: /REVIEW & COMMIT/ });
  await review.waitFor({ state: 'visible', timeout: 10_000 });
  await clickThrough(review, 'REVIEW & COMMIT');

  const commit = page.getByRole('button', { name: /^COMMIT/ });
  await commit.waitFor({ state: 'visible', timeout: 10_000 });
  await clickThrough(commit, 'COMMIT');

  // The thesis prompt: answer it rather than let it time out, so the record
  // carries a stated thesis.
  //
  // WHY is asked only when the answer can be news (src/lib/runShape.ts), so
  // most commits go straight to the market. Wait for whichever arrives: the
  // question, or the control that follows the resolution.
  const thesis = page.getByRole('button', { name: /^\[1\]/ });
  await thesis.or(page.getByRole('button', { name: /NEXT SIGNAL|VIEW RUN RESULTS/ })).first()
    .waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
  // Bounded, and swept first: the drawdown warning is raised by the same
  // resolved portfolio that opens this prompt, so it can be covering the
  // answer at the moment the helper reaches for it.
  if (await thesis.count() > 0) {
    for (let attempt = 0; attempt < 4; attempt++) {
      await dismissOverlays(page);
      const ok = await thesis.first().click({ timeout: 2_000 }).then(() => true, () => false);
      if (ok) break;
    }
  }

  // Wait for the resolution to settle into either the next-signal control or
  // the end-of-run control.
  // Sweep first. A blocking visual event (CASH RAISED, the drawdown warning)
  // is raised by the resolved portfolio, so it lands during this wait; a player
  // dismisses it and then looks for the button, and so does this.
  const next = page.getByRole('button', { name: /NEXT SIGNAL|VIEW RUN RESULTS/ });
  for (let attempt = 0; attempt < 6; attempt++) {
    await dismissOverlays(page);
    const seen = await next.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false);
    if (seen) break;
  }

  if (await page.getByRole('button', { name: /VIEW RUN RESULTS/ }).count() > 0) {
    return false;
  }
  // Advance, bounded, sweeping again on interception.
  //
  // A blocking visual event can land between the sweep and the click: the
  // drawdown warning is emitted when the resolved portfolio arrives, which is
  // after the score is on screen. Its scrim then intercepts this click, and an
  // unbounded click retries against it until the test times out — the same
  // failure the DECIDE click above is bounded for. Now that returns are
  // computed from the book rather than a per-stance multiplier, drawdowns are
  // deeper and this fires in the middle of COVID rather than never.
  await clickThrough(page.getByRole('button', { name: /NEXT SIGNAL/ }), 'NEXT SIGNAL');
  return true;
}

/**
 * Seed a resumable run whose turnover spend is past its allowance.
 *
 * Built through the engine, not forged: resume replays the recorded decisions
 * and refuses a record whose numbers it cannot reproduce, so the only honest
 * way to put an overspent meter on screen is to commit the stances that
 * overspend it. Defensive stances every checkpoint do that inside COVID.
 */
export async function seedOverspentRun(page: Page): Promise<void> {
  const [{ createInitialRun, commitDecisionCommand, advanceRunCheckpoint, attachThesis }, { projectRun }] =
    await Promise.all([import('../src/lib/runEngine'), import('../src/lib/runRecord')]);
  await import('../src/lib/arenaIndex');
  const { getCheckpoint } = await import('../src/lib/arenas');

  let run = { ...createInitialRun(3, 'covid_black_swan'), id: 'seed_overspent' };
  for (let guard = 0; guard < 30 && run.portfolio.turnoverUsed <= run.turnoverBudget; guard++) {
    const cp = getCheckpoint(run.arenaId, run.currentCheckpoint);
    if (!cp) break;
    const offered = cp.availableActions.map(a => a.actionCode);
    const action = offered.find(a => a === 'ROTATE_DEFENSIVE' || a === 'RAISE_CASH')
      ?? offered.find(a => a !== 'HOLD') ?? 'HOLD';
    const out = commitDecisionCommand(run, { action, conviction: 60 });
    if (!out) throw new Error(`seedOverspentRun: ${action} refused at CP${run.currentCheckpoint}`);
    run = attachThesis(out.run, 'THESIS_UNCHANGED');
    if (run.portfolio.turnoverUsed > run.turnoverBudget) break;
    run = advanceRunCheckpoint(run);
  }
  if (run.portfolio.turnoverUsed <= run.turnoverBudget) throw new Error('seedOverspentRun: never overspent');
  // Leave the run mid-resolution on its last commit so the resume gate offers it.
  const record = projectRun(run, '2026-01-02T00:00:00.000Z');
  await page.evaluate((rec) => {
    localStorage.setItem('refi_run_records', JSON.stringify([rec]));
  }, record);
}
