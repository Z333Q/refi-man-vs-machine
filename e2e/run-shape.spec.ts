import { test, expect, type Page } from '@playwright/test';
import { dismissOverlays, playCheckpoint, playToEnd, seedFinishedRun } from './helpers';

// ─── The run has a shape, and there are reasons to come back ─────────────────
//
// docs/PLAN-run-shape.md. Production build, visible controls only. The rules
// themselves (when WHY is asked, where an act closes, which decision is the
// biggest gap) are held by src/lib/runShape.test.ts; these hold that the
// screens carry them and that no path through them stalls.

async function toMap(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('refi_first_decision', '1');
    localStorage.setItem('refi_cp1_coached', '1');
    localStorage.setItem('refi_guidance_mode', 'OFF');
  });
  await page.goto('/');
  await seedFinishedRun(page, 'covid_black_swan');
  await page.getByRole('button', { name: /ENTER THE MARKET/ }).click({ timeout: 30_000 });
}

async function enterArena(page: Page, name: string) {
  await page.getByText(name).first().click();
  await page.getByRole('button', { name: /ENTER ARENA|REPLAY ARENA/ }).click();
  await page.getByRole('button', { name: /START RUN/ }).click();
}

const next = (page: Page) => page.getByRole('button', { name: /NEXT SIGNAL|VIEW RUN RESULTS/ });
const why = (page: Page) => page.getByText('WHY?', { exact: true });

/** Commit HOLD at the open checkpoint and stop at the first thing that follows. */
async function commitHold(page: Page) {
  await dismissOverlays(page);
  await page.getByRole('button', { name: /^DECIDE/ }).first().click();
  await page.locator('div[class*="select-none"]').filter({ hasText: 'HOLD' }).first().click();
  await page.getByRole('button', { name: /REVIEW & COMMIT/ }).click();
  await page.getByRole('button', { name: /^COMMIT/ }).click();
  await why(page).or(next(page)).or(page.getByRole('button', { name: /SKIP TO RESULT/ })).first().waitFor({ state: 'visible' });
}

test('WHY is asked when the answer is news, and the run moves on when it is not', async ({ page }) => {
  await toMap(page);
  // COVID is already finished for this player. A finished arena is replayed
  // from the map, never locked.
  await page.getByText('COVID BLACK SWAN').first().click();
  await expect(page.getByRole('button', { name: /REPLAY ARENA/ })).toBeEnabled();
  await enterArena(page, 'COVID BLACK SWAN');
  await expect(page.getByText('CP 01 / 22')).toBeVisible();

  // First decision of the run: asked.
  await commitHold(page);
  await expect(why(page)).toBeVisible();
  await page.getByRole('button', { name: /^\[1\]/ }).click();
  await next(page).click();

  // Same stance, same phase: not asked, and the market resolves on its own.
  await expect(page.getByText('CP 02 / 22')).toBeVisible();
  await commitHold(page);
  await expect(why(page)).toHaveCount(0);
  await expect(next(page)).toBeVisible();
  await expect(page.getByTestId('act-break')).toHaveCount(0);
  await next(page).click();

  // The third checkpoint closes the first act.
  await expect(page.getByText('CP 03 / 22')).toBeVisible();
  await commitHold(page);
  // While the race runs, the one press available lands on the result rather
  // than carrying the player past the act break.
  await expect(next(page)).toHaveCount(0);
  await page.getByRole('button', { name: /SKIP TO RESULT/ }).click();
  const actBreak = page.getByTestId('act-break');
  await expect(actBreak).toContainText('ACT 1 OF');
  await expect(actBreak).toContainText('CHECKPOINTS');
  await expect(actBreak).toContainText('SAVED ON THIS DEVICE');
  // HOLD three times is no trades, never a score for activity.
  await expect(actBreak).toContainText(/TRADES\s*0/);

  // A new phase: the same stance is a claim again, so it is asked.
  await dismissOverlays(page);
  await next(page).click();
  await expect(page.getByText('CP 04 / 22')).toBeVisible();
  await commitHold(page);
  await expect(why(page)).toBeVisible();
});

test('the run closes on its own screen, and the autopsy offers the rematch', async ({ page }) => {
  await toMap(page);
  await enterArena(page, 'RECOVERY TRAP');
  await playToEnd(page, 10);
  await page.getByRole('button', { name: /VIEW RUN RESULTS/ }).click();

  await expect(page.getByText('RUN COMPLETE')).toBeVisible();
  await expect(page.getByTestId('run-shape')).toContainText('THE WINDOW IS CLOSED');
  // A six checkpoint arena is one sitting: no act table.
  await expect(page.getByTestId('run-shape')).not.toContainText('ACT 1');
  await page.getByRole('button', { name: /VIEW AUTOPSY/ }).click();

  await expect(page.locator('body')).toContainText(/BIGGEST GAP: CP\d\d · .+ UNDER PAR|NO DECISION FELL UNDER PAR/);
  await page.getByRole('button', { name: /Run it again/i }).click();
  await expect(page.getByText('CP 01 / 06')).toBeVisible();
  await expect(page.getByText('RUN COMPLETE')).toHaveCount(0);
});

test('a run left mid-arena is one press from the title screen', async ({ page }) => {
  await toMap(page);
  await enterArena(page, 'RECOVERY TRAP');
  await playCheckpoint(page);
  await expect(page.getByText('CP 02 / 06')).toBeVisible();

  await page.reload();
  const resume = page.getByRole('button', { name: /RESUME RUN/ });
  await resume.waitFor({ state: 'visible', timeout: 30_000 });
  await expect(page.locator('body')).toContainText(/RECOVERY TRAP · CHECKPOINT \d OF 6/);
  await expect(page.getByRole('button', { name: /New run/i })).toBeVisible();
  await resume.click();

  // Straight into the run: no second "resume?" question.
  await expect(page.getByText('CP 02 / 06')).toBeVisible();
  await expect(page.getByText('RUN IN PROGRESS')).toHaveCount(0);
});

test('a returning player reaches the Daily Tape from the title screen, and a first visit does not see it', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /ENTER THE MARKET/ }).waitFor({ state: 'visible', timeout: 30_000 });
  await expect(page.getByRole('button', { name: /Daily tape/i })).toHaveCount(0);

  await page.evaluate(() => localStorage.setItem('refi_first_decision', '1'));
  await page.reload();
  await page.getByRole('button', { name: /Daily tape/i }).click({ timeout: 30_000 });
  await expect(page.locator('body')).toContainText('DAILY PRACTICE TAPE');
});
