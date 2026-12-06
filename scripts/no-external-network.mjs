// A11Y-R99: preload (node --import) for CLI processes spawned by `npm run samples` and by tests.
// Any fetch() to a host other than localhost / 127.0.0.1 / ::1 (for example the Gumroad license verify
// endpoint) is never sent: the process prints a loud marker on stderr and exits with code 97, so the
// calling step or test fails instead of silently reaching the network. Never loaded by the shipped CLI.
export const BLOCKED_MARKER = 'A11YGATE_EXTERNAL_NETWORK_BLOCKED';
export const BLOCKED_EXIT_CODE = 97;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

const realFetch = globalThis.fetch;
if (typeof realFetch === 'function') {
  globalThis.fetch = function guardedFetch(input, init) {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    let host = '';
    try { host = new URL(String(raw)).hostname; } catch { host = '(unparseable URL)'; }
    if (!LOOPBACK.has(host)) {
      process.stderr.write(`${BLOCKED_MARKER}: refused fetch to ${host}; tests and npm run samples must not reach the network\n`);
      process.exit(BLOCKED_EXIT_CODE);
    }
    return realFetch.call(this, input, init);
  };
}
