import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, test } from '@playwright/test';
import tiersConfig from '../config/pricing-tiers.json';
import { AUTOMATED_TESTING_DISCLAIMER, SAMPLE_DELIVERABLES_URL, SITE_URL } from '../lib/copy';
import { expectNoSeriousViolations } from './support';

// A11Y-R99: the old A11YGATE_CHECKOUT_URL (yearly plan) must not bring back a subscribe link on /pricing.
const testCheckout = 'https://checkout.example.test/subscribe?plan=yearly';
const FULL_REPORT_URL = 'https://eliranbardavid.gumroad.com/l/fxxzo';
const PRO_URL = 'https://eliranbardavid.gumroad.com/l/sgxicw';
const OLD_OFFER = /990|per year|\/year|yearly|21-day|pilot|invoice/i;

test('pricing flag off returns HTTP 404 and omits pricing from the sitemap', async ({ request }) => {
  expect((await request.get('/pricing')).status()).toBe(404);

  const sitemap = await request.get('/sitemap.xml');
  expect(sitemap.ok()).toBe(true);
  expect(await sitemap.text()).not.toContain('/pricing');
});

for (const mode of ['no-checkout-env', 'old-checkout-env'] as const) {
  test(`pricing flag on shows Free, Full report and Pro with the Gumroad links in production (${mode})`, async ({ page }) => {
    const server = spawn(process.execPath, [
      'node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', '0',
    ], {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        NEXT_TELEMETRY_DISABLED: '1',
        A11YGATE_PRICING_ENABLED: mode === 'no-checkout-env' ? '1' : 'true',
        A11YGATE_CHECKOUT_URL: mode === 'old-checkout-env' ? testCheckout : '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let output = '';
    server.stderr.on('data', (chunk) => { output += chunk.toString(); });
    const exited = once(server, 'close');
    // Reuse the main webServer's production build and let the OS allocate the port.
    let origin: string | undefined;
    server.stdout.on('data', (chunk) => {
      output += chunk.toString();
      origin ??= output.match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    });

    try {
      await expect.poll(() => origin, { timeout: 10_000, message: 'Next.js loopback server startup' }).toBeDefined();
      const base = origin!;
      await page.route('**/*', (route) =>
        new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
      );
      const response = await page.goto(`${base}/pricing`);
      expect(response?.status()).toBe(200);
      const main = page.getByRole('main');
      await expect(main.getByRole('heading', { level: 1, name: 'A11yGate pricing' })).toBeVisible();
      await expect(main.getByText('The CLI and the web checker stay free.', { exact: false })).toBeVisible();
      for (const name of ['Free', 'Full report', 'Pro']) {
        await expect(main.getByRole('heading', { level: 3, name, exact: true })).toBeVisible();
      }
      await expect(main.getByText('$19 one-time', { exact: true })).toBeVisible();
      await expect(main.getByText('$9 per month', { exact: true })).toBeVisible();
      await expect(main.getByText('Covers: a11ygate report pdf, a11ygate evidence pack.', { exact: true })).toBeVisible();
      await expect(main.getByText('Covers: everything in Full report, a11ygate ci --projects, a11ygate trend.', { exact: true })).toBeVisible();
      // The wording follows enforcementEnabled in the real config; neither state promises key delivery (judge RERUN).
      await expect(main).toContainText('Each paid tier lists the CLI commands it covers.');
      if (tiersConfig.enforcementEnabled === true) {
        await expect(main).toContainText('A paid command needs a license key from Gumroad.');
        await expect(main).not.toContainText('not switched on yet');
      } else {
        await expect(main).toContainText('License checks are not switched on yet, so these commands currently run without a key.');
        await expect(main).toContainText('Once they are, a paid command needs a license key from Gumroad.');
      }
      expect(await main.innerText()).not.toMatch(/by email|e-mail|you receive a license|you will receive|after checkout|\bunlock/i);
      const full = main.getByRole('link', { name: 'Buy Full report ($19 one-time)', exact: true });
      const pro = main.getByRole('link', { name: 'Buy Pro ($9 per month)', exact: true });
      await expect(full).toHaveAttribute('href', FULL_REPORT_URL);
      await expect(pro).toHaveAttribute('href', PRO_URL);
      for (const link of [full, pro]) await expect(link).toHaveAttribute('rel', 'noopener');
      expect(tiersConfig.tiers.map((tier) => tier.checkoutUrl)).toEqual([FULL_REPORT_URL, PRO_URL]);
      await expect(main.getByText(AUTOMATED_TESTING_DISCLAIMER, { exact: false })).toBeVisible();
      const html = await response!.text();
      expect(html).not.toContain('[[OWNER: tax/invoice wording]]');
      expect(html).not.toContain(testCheckout);
      expect(await main.innerText()).not.toMatch(OLD_OFFER);
      await expect(main.getByRole('link', { name: /^Subscribe|invoice on request|Request a pilot/ })).toHaveCount(0);
      // A11Y-R79: link to the sample deliverables pack (docs/samples on GitHub main).
      await expect(main.getByRole('link', { name: 'See sample deliverables', exact: true })).toHaveAttribute('href', SAMPLE_DELIVERABLES_URL);

      const sitemap = await page.request.get(`${base}/sitemap.xml`);
      expect(sitemap.ok()).toBe(true);
      expect(await sitemap.text()).toContain(`<loc>${SITE_URL}/pricing</loc>`);
      await expectNoSeriousViolations(page, `pricing (${mode})`);
    } finally {
      server.kill();
      await exited;
      await test.info().attach('pricing-server.log', { body: output, contentType: 'text/plain' });
    }
  });
}
