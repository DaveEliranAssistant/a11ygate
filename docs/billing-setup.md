# Billing setup

The web offer is the two Gumroad products in [the tiers config](../config/pricing-tiers.json), the single source of truth for names, prices and checkout links. The CLI and the web checker stay free.

| Tier | Price | Gumroad product id | Checkout URL | Covers |
| --- | --- | --- | --- | --- |
| Full report | $19 one-time | `L6clEPfSDNShq_aniVUD-w==` | <https://eliranbardavid.gumroad.com/l/fxxzo> | `a11ygate report pdf`, `a11ygate evidence pack` |
| Pro | $9 per month | `njEC1JGbe5gAo8tW52tilA==` | <https://eliranbardavid.gumroad.com/l/sgxicw> | everything in Full report, `a11ygate ci --projects`, `a11ygate trend` |

1. **Owner action** — Keep the two Gumroad products above published. If a price or URL changes, change it in `config/pricing-tiers.json` only; `/`, `/pricing` and the CLI read it from there.
2. **Owner action** — Before turning pricing on, confirm that "License key" is added on **both** products (Gumroad: Edit → Content → Insert → License key). The public product page JSON then reports `is_licensed: true`. On 2026-12-08 both public product pages reported `is_licensed: true`. A real purchase test is optional. See [licensing](licensing.md).
3. **Owner action** — Only then set `A11YGATE_PRICING_ENABLED` to `1` in the Vercel **production** environment to show the tiers. The flag is off in code and is read at request time.
4. **Owner action** — Redeploy and check: `/` shows a Pricing section with Free, Full report ($19 one-time) and Pro ($9 per month) and buy links to the two checkout URLs; `/pricing` shows the same three tiers, the commands each paid tier covers, the note "A paid command needs a license key from Gumroad." (license checks are on, since `enforcementEnabled` is true), and the same buy links.
5. Run `npm run go-live:preflight` with the intended env in your shell to see what `/` and `/pricing` will show before changing Vercel.

With `A11YGATE_PRICING_ENABLED` off, `/` shows no price or pilot offer. Vercel applies env changes on the next deployment; statically rendered pages (`/privacy`, `/report`) take the footer disclaimer line from the build-time flag.

With the flag off, `/pricing` returns 404.

`A11YGATE_CHECKOUT_URL` and `A11YGATE_PILOT_REQUEST_URL` no longer change `/` or `/pricing`. The preflight still validates `A11YGATE_CHECKOUT_URL` because the CLI pilot and quote tooling reads it (see `docs/pilot/`); an invalid `A11YGATE_PILOT_REQUEST_URL` only prints a note.

License keys and enforcement are a separate switch: CLI license enforcement is on as of 2026-12-08 (`"enforcementEnabled": true` in `config/pricing-tiers.json`), so the paid commands need a license key whatever `A11YGATE_PRICING_ENABLED` is set to. `A11YGATE_PRICING_ENABLED` only controls whether the pricing section on `/` and the `/pricing` page are visible. See [licensing](licensing.md).

Automated testing only. Not a WCAG audit, certification or legal advice.
