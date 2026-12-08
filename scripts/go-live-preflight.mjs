import { readFileSync } from 'node:fs';
import {
  getCheckoutUrl,
  getPilotRequestUrl,
  parsePricingFlag,
  PILOT_REQUEST_HREF,
} from '../lib/billing-env.mjs';

function describeDestination(href) {
  if (!href) return `Waitlist form (${PILOT_REQUEST_HREF})`;
  const url = new URL(href);
  return url.protocol === 'mailto:' ? 'mailto: (address redacted)' : `HTTPS (${url.host})`;
}

const env = process.env;
const errors = [];
const warn = (message) => errors.push(message.replace(/^Ignoring /, ''));
const enabled = parsePricingFlag(env);
if (enabled === undefined) {
  errors.push('A11YGATE_PRICING_ENABLED must be 1, true, 0, false, or unset.');
}
const checkout = getCheckoutUrl(env, warn);
// A11Y-R99: / and /pricing no longer link to A11YGATE_PILOT_REQUEST_URL, so an invalid value is only a note.
const notes = [];
getPilotRequestUrl(env, (message) => notes.push(message.replace(/^Ignoring /, '')));

console.log('Automated testing only. Not a WCAG audit, certification or legal advice.');
for (const note of notes) console.warn(`Note: ${note} It no longer affects / or /pricing.`);
if (errors.length) {
  for (const error of errors) console.error(`Error: ${error}`);
  process.exitCode = 1;
} else {
  // A11Y-R99: with the flag on, / and /pricing show Free plus the paid tiers from config/pricing-tiers.json.
  const tiersConfig = JSON.parse(readFileSync(new URL('../config/pricing-tiers.json', import.meta.url), 'utf8'));
  const tiers = tiersConfig.tiers.map((tier) => {
    const billing = tier.billing === 'monthly' ? 'per month' : 'one-time';
    return `${tier.name} $${tier.priceUsd} ${billing} → ${describeDestination(tier.checkoutUrl)}`;
  });
  const offer = `Free; ${tiers.join('; ')} (${tiersConfig.currency})`;
  const checkoutDestination = checkout ? describeDestination(checkout) : undefined;

  console.table({
    'Home offer': enabled ? offer : 'offer hidden',
    'Home form': 'Waitlist',
    '/pricing': enabled ? offer : '404 (pricing disabled)',
    'Quote payment line': checkoutDestination ? `Checkout link → ${checkoutDestination}` : 'invoice on request',
  });
}
