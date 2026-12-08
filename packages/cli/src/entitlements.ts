import { AUTOMATED_TESTING_DISCLAIMER } from '@/lib/copy';
import { resolveLicense, type LicenseDeps } from './license';
import { TIERS_CONFIG, formatTierPrice, isEnforced, tierById, type TierId } from './license-config';

/**
 * The single choke point for paid features (A11Y-R99). Everything not listed here is free.
 *   report tier (or Pro): `report pdf`, `evidence pack`
 *   pro tier (active subscription): `ci --projects`, `trend`
 * `--help` / `-h` of a gated command is always free.
 */
export type GatedFeature = { feature: string; tier: TierId };

export function gatedFeature(argv: readonly string[]): GatedFeature | undefined {
  if (argv.includes('--help') || argv.includes('-h')) return undefined;
  if (argv[0] === 'report' && argv[1] === 'pdf') return { feature: 'a11ygate report pdf (full PDF report)', tier: 'report' };
  if (argv[0] === 'evidence' && argv[1] === 'pack') return { feature: 'a11ygate evidence pack (evidence pack export)', tier: 'report' };
  if (argv[0] === 'ci' && argv.some(arg => arg === '--projects' || arg.startsWith('--projects='))) return { feature: 'a11ygate ci --projects (multi-project CI runs)', tier: 'pro' };
  if (argv[0] === 'trend') return { feature: 'a11ygate trend (history across evidence packs)', tier: 'pro' };
  return undefined;
}

function satisfies(have: TierId, need: TierId): boolean {
  return need === 'report' ? have === 'report' || have === 'pro' : have === 'pro';
}

/** `skip`: the command asked to be skipped when locked (`evidence pack --if-licensed`); exit 0, not 2. */
export type EntitlementResult = { allowed: true } | { allowed: false; message: string; skip?: boolean };

/**
 * Free commands return immediately without reading any file or touching the network.
 * While config/pricing-tiers.json still holds placeholders, or `enforcementEnabled` is not `true`,
 * enforcement is off and every command is allowed.
 */
export async function checkEntitlement(argv: readonly string[], deps: LicenseDeps = {}): Promise<EntitlementResult> {
  const gated = gatedFeature(argv);
  const config = deps.config ?? TIERS_CONFIG;
  if (!gated || !isEnforced(config)) return { allowed: true };
  const license = await resolveLicense(deps);
  if (license.kind === 'entitled' && satisfies(license.tier, gated.tier)) return { allowed: true };
  const tier = tierById(gated.tier, config);
  if (argv[0] === 'evidence' && argv.includes('--if-licensed')) {
    // CI templates: the paid export is optional; a free scan job must not fail because it is locked.
    const note = `Skipped ${gated.feature} (--if-licensed): it needs the ${tier.name} tier (${formatTierPrice(tier)}). Buy: ${tier.checkoutUrl} then run: a11ygate license activate <key>  (or set A11YGATE_LICENSE_KEY in CI)`;
    return { allowed: false, skip: true, message: `${note}\n${AUTOMATED_TESTING_DISCLAIMER}\n` };
  }
  const why = license.kind === 'none' ? 'No license is active on this machine.'
    : license.kind === 'not-entitled' ? `The license could not be used: ${license.reason}.`
    : `The active license is ${tierById(license.tier, config).name}.`;
  const message = [
    `${gated.feature} needs the ${tier.name} tier (${formatTierPrice(tier)}${gated.tier === 'report' ? '; Pro also includes it' : ''}).`,
    why,
    `Buy: ${tier.checkoutUrl}`,
    'Then run: a11ygate license activate <key>  (or set A11YGATE_LICENSE_KEY in CI)',
    'The free commands (gate, scan, baseline, review, report, export, doctor, init) keep working.',
    AUTOMATED_TESTING_DISCLAIMER,
  ].join('\n');
  return { allowed: false, message: `${message}\n` };
}
