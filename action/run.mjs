import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCommentBody, findA11yComment } from './comment.mjs';
import { adaptersForEnv, REPO_CONFIG_FILE } from './dist/modelfix.mjs';
import { loadEffectiveConfig, effectiveModelFixConfig } from './dist/config.mjs';
import { doctorChecks, formatDoctor } from './dist/doctor.mjs';
import { postSuggestions, readWorkspaceFile } from './suggestions.mjs';

const actionDir = path.dirname(fileURLToPath(import.meta.url));

function splitPaths(value) {
  return String(value ?? '')
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function isYes(value) {
  return ['1', 'true', 'yes'].includes(String(value ?? '').trim().toLowerCase());
}

function setOutput(key, value) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  const safe = String(value).replace(/\r?\n/g, ' ');
  appendFileSync(file, `${key}=${safe}\n`);
}

function apiOrigin() {
  const raw = (process.env.A11Y_API_URL || 'https://api.github.com').replace(/\/$/, '');
  if (!/^https:\/\/[^/\s]+$/.test(raw)) {
    throw new Error('The GitHub API URL must be an https origin.');
  }
  return raw;
}

async function github(pathname, { method = 'GET', body, token, api }) {
  const response = await fetch(`${api}${pathname}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'a11ygate-action',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`GitHub request failed (${response.status}). ${text.slice(0, 300)}`);
  }
  if (!text) return null;
  return JSON.parse(text);
}

async function listComments({ api, repo, pr, token }) {
  const comments = [];
  for (let page = 1; page <= 10; page += 1) {
    const batch = await github(
      `/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`,
      { token, api },
    );
    if (!Array.isArray(batch) || batch.length === 0) break;
    comments.push(...batch);
    if (findA11yComment(comments) || batch.length < 100) break;
  }
  return comments;
}

async function upsertComment(markdown) {
  const pr = (process.env.A11Y_PR_NUMBER || '').trim();
  if (!/^\d+$/.test(pr)) {
    process.stderr.write(
      '::warning::A11yGate skipped the pull request comment because this event has no pull request number.\n',
    );
    return;
  }
  const token = process.env.A11Y_TOKEN || '';
  if (!token) {
    throw new Error('A token is required to post the pull request comment. Pass the token input.');
  }
  const repo = process.env.A11Y_REPOSITORY || process.env.GITHUB_REPOSITORY || '';
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error('The repository name is missing or not owner/name.');
  }
  const api = apiOrigin();
  const body = buildCommentBody(markdown);
  const existing = findA11yComment(await listComments({ api, repo, pr, token }));
  if (existing) {
    await github(`/repos/${repo}/issues/comments/${existing.id}`, {
      method: 'PATCH',
      body: { body },
      token,
      api,
    });
    return;
  }
  await github(`/repos/${repo}/issues/${pr}/comments`, {
    method: 'POST',
    body: { body },
    token,
    api,
  });
}

function warning(message) {
  process.stderr.write(`::warning::${String(message).replace(/\r?\n/g, ' ')}\n`);
}

/** Draft PRs target the scanned head branch only for same-repository pull requests (never forks). */
function modelPublishOptions(repo) {
  const mode = (process.env.A11Y_MODEL_PUBLISH || '').trim() === 'review-suggestion' ? 'review-suggestion' : 'draft-pr';
  const headRepo = (process.env.A11Y_HEAD_REPO || '').trim();
  const headRef = (process.env.A11Y_HEAD_REF || '').trim();
  const baseBranch = headRepo === repo && /^[A-Za-z0-9._/-]+$/.test(headRef) ? headRef : null;
  return { mode, baseBranch };
}

/** Resolve an explicit Action input as a flag; omitted inputs use env/YAML/defaults. */
function actionModelConfig(workspace, repoConfig) {
  const input = (process.env.A11Y_MODEL_FIXES || '').trim();
  const config = loadEffectiveConfig('doctor', input ? ['--model-fixes', input] : [], { cwd: workspace, repoConfig });
  return effectiveModelFixConfig(config, process.env);
}

/** Rule-based suggested changes. Failures only warn; they never change the exit code. */
async function suggestFixes(jsonPath) {
  const pr = (process.env.A11Y_PR_NUMBER || '').trim();
  const token = process.env.A11Y_TOKEN || '';
  const repo = process.env.A11Y_REPOSITORY || process.env.GITHUB_REPOSITORY || '';
  if (!/^\d+$/.test(pr) || !token || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return;
  let report;
  try {
    report = JSON.parse(readFileSync(jsonPath, 'utf8'));
  } catch {
    warning('A11yGate skipped suggested changes because the JSON result could not be read.');
    return;
  }
  let api;
  try {
    api = apiOrigin();
  } catch (error) {
    warning(error instanceof Error ? error.message : 'Invalid GitHub API URL.');
    return;
  }
  const workspace = process.env.GITHUB_WORKSPACE || process.cwd();
  // Model-assisted drafts: default off, and the repository must opt in with `modelFixes: true`
  // in .a11ygate.yml. The model-fixes input / A11YGATE_MODEL_FIXES cannot override a repository denial.
  let repoConfig = null;
  try {
    repoConfig = readWorkspaceFile(workspace, REPO_CONFIG_FILE);
  } catch {
    repoConfig = null;
  }
  const modelFixes = actionModelConfig(workspace, repoConfig);
  for (const message of modelFixes.warnings) warning(`A11yGate: ${message}`);
  // The isolated verifier (git worktree + local 127.0.0.1 re-scan) is only loaded when the model path is
  // enabled. With model fixes off or denied, nothing below runs and F1 behaviour is unchanged.
  const verify = modelFixes.enabled ? await modelVerifier(workspace) : null;
  const publish = modelPublishOptions(repo);
  try {
    await postSuggestions({
      report,
      repo,
      pr,
      headSha: (process.env.A11Y_HEAD_SHA || '').trim(),
      workspace,
      modelFixes,
      // Built-in free-tier adapters (inert without credentials). The offline stub is added only when
      // A11YGATE_MODEL_PROVIDERS explicitly lists `stub` (demo/dev only).
      modelAdapters: adaptersForEnv(process.env),
      env: process.env,
      modelVerifier: verify ? verify.verifier : undefined,
      // Verified drafts only: a draft PR (never ready/approved/merged) or a labelled review suggestion.
      modelPublish: { ...publish, routes: verify ? verify.routes : [] },
      lang: (process.env.A11Y_SUGGEST_LANG || '').trim() || 'en',
      github: (pathname, options = {}) => github(pathname, { ...options, token, api }),
      warn: warning,
      info: (message) => process.stdout.write(`${message}\n`),
    });
  } finally {
    if (verify) await verify.close().catch(() => undefined);
  }
}

/** Routes and axe tags for the re-scan, from the current axe JSON inputs. */
function readAxeInputs() {
  const inputs = [];
  for (const file of splitPaths(process.env.A11Y_CURRENT)) {
    try {
      inputs.push(JSON.parse(readFileSync(file, 'utf8')));
    } catch {
      // Unreadable inputs already fail the gate; the verifier just has fewer routes.
    }
  }
  return inputs;
}

/** Isolated verifier for model drafts, or null. Never throws; failures warn and fail closed. */
async function modelVerifier(workspace) {
  try {
    const { createActionVerifier, rescanPlanFromAxeInputs } = await import('./dist/modelfix-verify.mjs');
    const plan = rescanPlanFromAxeInputs(readAxeInputs());
    return await createActionVerifier({
      workspace,
      headSha: (process.env.A11Y_HEAD_SHA || '').trim(),
      routes: plan.routes,
      tags: plan.tags,
      warn: warning,
    });
  } catch {
    warning('A11yGate model verifier could not start. Drafts are discarded; nothing is published.');
    return null;
  }
}

function outputPaths() {
  const temp = process.env.RUNNER_TEMP || tmpdir();
  const markdown = (process.env.A11Y_MARKDOWN || '').trim() || path.join(temp, 'a11ygate-summary.md');
  const json = (process.env.A11Y_JSON || '').trim() || path.join(temp, 'a11ygate-result.json');
  return { markdown, json };
}

function runCli(markdownPath, jsonPath) {
  const cli = path.join(actionDir, 'dist', 'cli.mjs');
  if (!existsSync(cli)) {
    process.stderr.write(`A11yGate CLI bundle is missing at ${cli}.\n`);
    return 2;
  }
  const current = splitPaths(process.env.A11Y_CURRENT);
  if (current.length === 0) {
    process.stderr.write('The current input is empty. Pass one axe JSON path per line.\n');
    return 2;
  }
  const args = [cli];
  for (const file of current) args.push('--current', file);
  for (const file of splitPaths(process.env.A11Y_BASELINE)) args.push('--baseline', file);
  // Explicit Action inputs are flags; empty inputs fall through to env/YAML/defaults.
  if ((process.env.A11Y_THRESHOLD || '').trim()) args.push('--threshold', process.env.A11Y_THRESHOLD.trim());
  args.push('--markdown', markdownPath, '--json', jsonPath);
  const update = (process.env.A11Y_UPDATE_BASELINE || '').trim();
  if (update) args.push('--update-baseline', update);

  const child = spawnSync(process.execPath, args, { encoding: 'utf8', cwd: process.env.GITHUB_WORKSPACE || process.cwd() });
  if (child.stdout) process.stdout.write(child.stdout);
  if (child.stderr) process.stderr.write(child.stderr);
  if (child.error) {
    process.stderr.write(`${child.error.message}\n`);
    return 2;
  }
  return child.status === null ? 2 : child.status;
}

function readSummary(markdownPath, fallback) {
  if (existsSync(markdownPath)) return readFileSync(markdownPath, 'utf8');
  return fallback;
}

function writeSummary(summary) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file || !summary) return;
  appendFileSync(file, summary.endsWith('\n') ? summary : `${summary}\n`);
}

function writeResultOutputs(jsonPath, exitCode) {
  setOutput('exit-code', exitCode);
  if (!existsSync(jsonPath)) return;
  try {
    const report = JSON.parse(readFileSync(jsonPath, 'utf8'));
    setOutput('verdict', report.verdict ?? '');
    setOutput('new', report.counts?.new ?? '');
    setOutput('fixed', report.counts?.fixed ?? '');
    setOutput('still-open', report.counts?.stillOpen ?? '');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'could not read the JSON result';
    process.stderr.write(`A11yGate could not read the JSON result: ${message}\n`);
  }
}

// Advisory only: preflight must never replace the gate's exit code.
try {
  const workspace = process.env.GITHUB_WORKSPACE || process.cwd();
  let repoConfig = null;
  try { repoConfig = readWorkspaceFile(workspace, REPO_CONFIG_FILE); } catch { /* no consent */ }
  const model = actionModelConfig(workspace, repoConfig);
  const findings = await doctorChecks({ browser: model.enabled, modelFixes: (process.env.A11Y_MODEL_FIXES || '').trim() || undefined }, { cwd: workspace, repoConfig });
  process.stdout.write(formatDoctor(findings));
  for (const finding of findings) {
    if (finding.status === 'fail' || finding.status === 'unknown') warning(`A11yGate doctor: ${finding.message} ${finding.link}`);
  }
} catch {
  warning('A11yGate doctor could not complete. Continuing with the gate. https://github.com/DaveEliranAssistant/a11ygate/blob/main/docs/integrations/github-action.md#doctor');
}

const paths = outputPaths();
const exitCode = runCli(paths.markdown, paths.json);
const summary = readSummary(paths.markdown, '');
writeSummary(summary);
writeResultOutputs(paths.json, exitCode);

let code = exitCode;
if (isYes(process.env.A11Y_COMMENT)) {
  if (!summary.trim()) {
    process.stderr.write('A11yGate produced no summary to comment.\n');
    if (code === 0) code = 1;
  } else {
    try {
      await upsertComment(summary);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : 'Could not post the pull request comment.'}\n`);
      if (code === 0) code = 1;
    }
    if (isYes(process.env.A11Y_SUGGEST_FIXES ?? 'true')) {
      await suggestFixes(paths.json);
    }
  }
}

// process.exit drops output still queued for a pipe (the runner reads the log through one), which cut long
// gate summaries at a timing-dependent point. Wait until stdout and stderr have flushed, then exit.
await Promise.all([process.stdout, process.stderr].map((stream) => new Promise((resolve) => {
  try { stream.write('', () => resolve()); } catch { resolve(); }
})));
process.exit(code);
