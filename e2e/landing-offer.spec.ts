import { expect, test, type Page } from '@playwright/test';
import { AUTOMATED_TESTING_DISCLAIMER, CLI_NPM_SENTENCE } from '../lib/copy';
import { handleWaitlistPost, type WaitlistRow } from '../lib/waitlist/handle';
import { WAITLIST_SUCCESS } from '../lib/waitlist/messages';
import { expectNoSeriousViolations } from './support';
import { blockOtherOrigins, expectFlagOffHome, expectGumroadTierLinks, OLD_WEB_OFFER, withOfferServer } from './offer-support';

// A11Y-R99: with the flag on, the home page shows Free / Full report / Pro from config/pricing-tiers.json
// and the ordinary waitlist form (no pilot variant, no $990/yr offer).
async function stubWaitlist(page: Page, available: boolean, beforePost?: Promise<void>) {
  const state = { posts: 0, inserted: [] as WaitlistRow[] };
  await page.route('**/api/waitlist', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ available }) });
      return;
    }
    state.posts += 1;
    const body = route.request().postDataJSON() as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      'company', 'company_website', 'consent', 'email', 'role',
    ]);
    expect(body).not.toHaveProperty('variant');
    expect(body.consent).toBe(true);
    await beforePost;
    const response = await handleWaitlistPost(new Request(route.request().url(), {
      method: 'POST',
      body: route.request().postData() ?? '',
    }), {
      databaseConfigured: available,
      insert: async (row) => {
        state.inserted.push(row);
        return 'created';
      },
      takeToken: () => ({ allowed: true }),
    });
    await route.fulfill({
      status: response.status,
      contentType: 'application/json',
      body: await response.text(),
    });
  });
  return state;
}

test('flag off: home differs from main only in the npm sentence', async ({ page }) => {
  await stubWaitlist(page, false);
  await page.goto('/');
  await expectFlagOffHome(page);
});

function withFlagOnServer(oldPilotUrl: string, run: Parameters<typeof withOfferServer>[1]) {
  return withOfferServer({ A11YGATE_PRICING_ENABLED: '1', A11YGATE_PILOT_REQUEST_URL: oldPilotUrl }, run);
}

test('flag on: pricing tiers link to Gumroad, are keyboard reachable, and the ordinary waitlist submits', async ({ page }) => {
  await withFlagOnServer('', async (base) => {
    await blockOtherOrigins(page, base);
    let finishPost!: () => void;
    const pendingPost = new Promise<void>((resolve) => { finishPost = resolve; });
    const waitlist = await stubWaitlist(page, true, pendingPost);
    await page.goto(`${base}/`);

    const offer = page.locator('section.offer');
    await expect(offer.getByRole('heading', { level: 2, name: 'Pricing', exact: true })).toBeVisible();
    await expect(offer).toContainText('Free: the A11yGate CLI and the web checker stay free.');
    await expect(offer).toContainText('Full report: $19 one-time.');
    await expect(offer).toContainText('Pro: $9 per month.');
    await expectGumroadTierLinks(offer);
    await expect(offer).toContainText(AUTOMATED_TESTING_DISCLAIMER);
    await expect(page.locator('footer')).toContainText(AUTOMATED_TESTING_DISCLAIMER);
    const more = offer.getByRole('link', { name: 'See what each paid tier covers' });
    expect(await offer.innerText()).not.toMatch(/by email|e-mail|you receive a license|after checkout|\bunlock/i);
    await expect(more).toHaveAttribute('href', '/pricing');
    await expect(page.locator('#ci-setup')).toContainText(CLI_NPM_SENTENCE);
    expect(await page.locator('body').innerText()).not.toMatch(OLD_WEB_OFFER);

    const form = page.locator('.waitlist');
    await expect(form.getByRole('heading', { level: 2, name: 'Join the waitlist' })).toBeVisible();
    await expect(form).toContainText('Product updates only. Scan files stay in this browser.');
    await expect(form.getByLabel('Email')).toBeVisible();
    await expectNoSeriousViolations(page, 'home (flag on, pricing tiers)');

    // Keyboard only: Tab from the top of the page to the first buy link, then on through the tiers into the form.
    const buyFull = offer.getByRole('link', { name: 'Buy Full report ($19 one-time)', exact: true });
    await page.locator('body').focus();
    let reached = false;
    for (let i = 0; i < 40 && !reached; i += 1) {
      await page.keyboard.press('Tab');
      reached = await buyFull.evaluate((el) => el === document.activeElement);
    }
    expect(reached, 'Full report buy link reachable with Tab').toBe(true);
    await page.keyboard.press('Tab');
    await expect(offer.getByRole('link', { name: 'Buy Pro ($9 per month)', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(more).toBeFocused();

    await page.keyboard.press('Tab');
    await expect(form.getByRole('link', { name: 'Run it in CI now' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(form.getByLabel('Email')).toBeFocused();
    await page.keyboard.type('person@example.com');
    await page.keyboard.press('Tab');
    await expect(form.getByLabel('Role (optional)')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(form.getByLabel('Company (optional)')).toBeFocused();
    await page.keyboard.press('Tab');
    const consent = form.getByLabel('I agree to receive product updates about A11yGate.');
    await expect(consent).toBeFocused();
    await page.keyboard.press('Space');
    await expect(consent).toBeChecked();
    await page.keyboard.press('Tab');
    const submit = form.getByRole('button', { name: 'Join the waitlist', exact: true });
    await expect(submit).toBeFocused();
    await page.keyboard.press('Enter');
    try {
      await expect(form.getByRole('button', { name: 'Joining…', exact: true })).toBeDisabled();
    } finally {
      finishPost();
    }
    const success = page.locator('#waitlist-success');
    await expect(success).toHaveText(WAITLIST_SUCCESS);
    await expect(success).toBeFocused();
    expect(waitlist.inserted).toMatchObject([{ email: 'person@example.com', source: 'landing' }]);
    expect(waitlist.posts).toBe(1);
    await expectNoSeriousViolations(page, 'home (flag on, waitlist sent)');
  });
});

for (const oldPilotUrl of ['https://forms.example.test/a11ygate-pilot', 'mailto:pilot@example.test?subject=A11yGate%20pilot', 'javascript:alert(1)']) {
  test(`flag on, old pilot URL (${oldPilotUrl.split(':')[0]}) set: still the tiers and the ordinary waitlist`, async ({ page }) => {
    await withFlagOnServer(oldPilotUrl, async (base) => {
      await blockOtherOrigins(page, base);
      await stubWaitlist(page, true);
      await page.goto(`${base}/`);
      await expectGumroadTierLinks(page.locator('section.offer'));
      await expect(page.locator('.waitlist').getByRole('heading', { name: 'Join the waitlist' })).toBeVisible();
      expect(await page.content()).not.toContain(oldPilotUrl);
      expect(await page.locator('body').innerText()).not.toMatch(OLD_WEB_OFFER);
      await expectNoSeriousViolations(page, `home (flag on, old ${oldPilotUrl.split(':')[0]} pilot URL)`);
    });
  });
}
