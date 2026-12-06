// Child process for tests/license-lock.test.ts (A11Y-R99): one license-cache writer in its own process.
// Usage: node --import <no-external-network preload> cache-writer-child.mjs <license bundle> <refund|503> <XDG_CONFIG_HOME> <barrier dir>
// Gumroad is a mocked fetch (never the network). At the beforeCacheRename seam the child announces itself
// (ready-<mode>) and waits for <barrier dir>/go, so both writers are released at the final check together.
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [bundle, mode, configHome, barrier] = process.argv.slice(2);
const { resolveLicense } = await import(pathToFileURL(bundle).href);

const config = {
  currency: 'USD',
  enforcementEnabled: true,
  tiers: [
    { id: 'report', name: 'Full report', priceUsd: 19, billing: 'one-time', gumroadProductId: 'prod-report', checkoutUrl: 'https://seller.example/l/report', unlocks: [] },
    { id: 'pro', name: 'Pro', priceUsd: 9, billing: 'monthly', gumroadProductId: 'prod-pro', checkoutUrl: 'https://seller.example/l/pro', unlocks: [] },
  ],
};
const fetchMock = async (_url, init) => {
  if (mode === '503') return new Response('unavailable', { status: 503 });
  const product = new URLSearchParams(String(init?.body)).get('product_id');
  return product === 'prod-report'
    ? Response.json({ success: true, purchase: { refunded: true, chargebacked: false } })
    : Response.json({ success: false }, { status: 404 });
};
const beforeCacheRename = async () => {
  writeFileSync(path.join(barrier, `ready-${mode}`), '');
  const deadline = Date.now() + 10_000;
  while (!existsSync(path.join(barrier, 'go'))) {
    if (Date.now() > deadline) throw new Error('barrier timeout');
    await new Promise(resolve => setTimeout(resolve, 1));
  }
};
const result = await resolveLicense({ env: { XDG_CONFIG_HOME: configHome }, config, fetch: fetchMock, beforeCacheRename });
process.stdout.write(`${JSON.stringify(result)}\n`);
