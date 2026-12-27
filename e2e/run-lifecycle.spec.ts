import { test, expect, type Page } from '@playwright/test';
import { playToEnd, seedFinishedRun } from './helpers';

// ─── One arena ends, the next one begins ─────────────────────────────────────
//
// Runs on the production build with visible controls only: no demo strip, no
// ESC, and no reload between arenas. A reload clears the in-memory run and ESC
// does not exist on a phone, so either would hide the defects held here: a
// post-run loop with no door to the map, and a finished run that stayed in
// memory and was shown in place of the next arena.

async function mapWithRecoveryOpen(page: Page) {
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
  await page.getByRole('button', { name: /ENTER ARENA/ }).click();
  await page.getByRole('button', { name: /START RUN/ }).click();
}

test('finishing an arena leads to the next one, freshly started', async ({ page }) => {
  await mapWithRecoveryOpen(page);
  await enterArena(page, 'RECOVERY TRAP');
  await expect(page.getByText('CP 01 / 06')).toBeVisible();
  await playToEnd(page, 10);
  await page.getByRole('button', { name: /VIEW RUN RESULTS/ }).click();
  await page.getByRole('button', { name: /VIEW AUTOPSY/ }).click();

  await page.getByRole('button', { name: /CONTINUE/ }).last().click();
  await page.getByRole('button', { name: /NEXT ARENA/ }).click();
  await expect(page.getByText('HISTORICAL REGIME NETWORK')).toBeVisible();

  await enterArena(page, 'INFLATION SHIFT');
  await expect(page.getByText('CP 01 / 05')).toBeVisible();
  await expect(page.getByText('RUN COMPLETE')).toHaveCount(0);
});

test('a run finished in memory never stands in for a new one', async ({ page }) => {
  // Leaves by ESC, so this covers the stale run independently of the button
  // route above.
  await mapWithRecoveryOpen(page);
  await enterArena(page, 'RECOVERY TRAP');
  await playToEnd(page, 10);
  await page.getByRole('button', { name: /VIEW RUN RESULTS/ }).click();
  await page.getByRole('button', { name: /VIEW AUTOPSY/ }).click();
  await page.keyboard.press('Escape');
  await enterArena(page, 'INFLATION SHIFT');
  await expect(page.getByText('CP 01 / 05')).toBeVisible();
});

test('aborting and re-entering the same arena keeps the run', async ({ page }) => {
  await mapWithRecoveryOpen(page);
  await enterArena(page, 'RECOVERY TRAP');
  await expect(page.getByText('CP 01 / 06')).toBeVisible();
  await playToEnd(page, 1).catch(() => { /* one checkpoint is all this needs */ });
  await expect(page.getByText('CP 02 / 06')).toBeVisible();
  await page.getByRole('button', { name: /ABORT/ }).click();
  await page.getByRole('button', { name: /START RUN/ }).click();
  await expect(page.getByText('CP 02 / 06')).toBeVisible();
});
