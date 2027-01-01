#!/usr/bin/env node
/**
 * fl-publish.js — puts up the website changes the owner approved in Foundation Layer.
 *
 * Foundation Layer holds no key to this site. This runs here (.github/workflows/iris-publish.yml),
 * asks FL what was approved, makes those changes, and reports back what went live.
 *
 *   node tools/fl-publish.js apply  <results.json>   collect and make the approved changes
 *   node tools/fl-publish.js report <results.json>   tell FL what happened, and send the new wording
 *   node tools/fl-publish.js show   [page]           print the wording FL is sent (no network)
 *
 * Needs FL_BASE_URL and FL_WEBSITE_KEY for apply and report.
 *
 * Wording: a change replaces ONE whole piece of text that appears exactly once on the page, as
 * plain words. It can never add markup. Listing cards are never edited here: a home's change goes
 * through iris-execute.js like every other source (IRIS_CONTRACT.md).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = process.env.SITE_ROOT || path.resolve(__dirname, '..');
// Left to a person: the legal and text-sign-up wording, and pages nobody reads for content.
const NOT_IRIS = new Set(['privacy.html', 'terms.html', 'employee-contractor-support.html',
  '404.html', 'thank-you.html', 'tour-demo.html']);
const SKIP = /<!-- LISTINGS:START[\s\S]*?<!-- LISTINGS:END -->|<!--[\s\S]*?-->|<(script|style|svg)\b[\s\S]*?<\/\1>/gi;
const DESCRIPTION = /(<meta name="description" content=")([^"]*)(")/i;

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®',
  trade: '™', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…',
  bull: '•', middot: '·', rarr: '→', larr: '←', times: '×', frac12: '½' };
const decode = (s) => s.replace(/&(#x?[0-9a-f]+|[a-z0-9]+);/gi, (all, e) => {
  if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? all;
  const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
});
const flat = (s) => decode(s).replace(/\s+/g, ' ').trim();
const escapeText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

/** Every piece of text on a page: where it is, and its words. */
function pieces(html) {
  const hidden = html.replace(SKIP, (m) => `<${' '.repeat(Math.max(0, m.length - 2))}>`);
  const out = [];
  const d = DESCRIPTION.exec(hidden);
  if (d && flat(d[2])) out.push({ start: d.index + d[1].length, raw: d[2], text: flat(d[2]) });
  const re = /(^|>)([^<>]+)(?=<|$)/g;
  for (let m; (m = re.exec(hidden));) {
    const text = flat(m[2]);
    if (text) out.push({ start: m.index + m[1].length, raw: m[2], text });
  }
  return out;
}

function pages() {
  return fs.readdirSync(ROOT).filter((f) => /^[a-z0-9][a-z0-9-]*\.html$/.test(f) && !NOT_IRIS.has(f))
    .sort();
}
const read = (page) => fs.readFileSync(path.join(ROOT, page), 'utf8');

function site() {
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'listings.json'), 'utf8'));
  const keep = ['id', 'kind', 'address', 'city', 'status', 'rent', 'beds', 'baths', 'sqft', 'note'];
  return {
    pages: pages().map((page) => ({ page, texts: pieces(read(page)).map((p) => p.text) })),
    listings: data.listings.map((l) => Object.fromEntries(
      keep.filter((k) => l[k] !== null && l[k] !== undefined).map((k) => [k, l[k]]))),
  };
}

function applyWording({ page, old_text: oldText, new_text: newText }) {
  if (!pages().includes(page)) throw new Error('that page cannot be changed from here');
  const html = read(page);
  const all = pieces(html);
  const hits = all.filter((p) => p.text === flat(oldText));
  if (!hits.length && all.filter((p) => p.text === flat(newText)).length === 1) return;  // already up
  if (hits.length !== 1) throw new Error('the page no longer has that exact wording once');
  const [lead] = hits[0].raw.match(/^\s*/);
  const [tail] = hits[0].raw.match(/\s*$/);
  const end = hits[0].start + hits[0].raw.length;
  fs.writeFileSync(path.join(ROOT, page),
    html.slice(0, hits[0].start) + lead + escapeText(newText.trim()) + tail + html.slice(end));
}

function applyListing(id, { listing_id: listing, status, rent, note }) {
  const steps = [['set_status', { status }], ['set_price', { rent }], ['set_copy', { note }]]
    .filter(([, c]) => Object.values(c)[0] !== undefined);
  for (const [intent, changes] of steps) {
    // a run that stopped after publishing is repeated: what is already so is not a failure
    const now = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'listings.json'), 'utf8'))
      .listings.find((l) => l.id === listing);
    const [[field, value]] = Object.entries(changes);
    if (now && now[field] === value) continue;
    const envelope = { envelope_version: '1.0', issued_by: 'foundation_layer',
      issued_at: new Date().toISOString(), operator: 'account owner (Foundation Layer approval)',
      trace: `fl:${id}`, intent, target: { listing_id: listing }, changes,
      authorization: { method: 'session', verified: true, detail: 'approved by the owner in FL' },
      publish: 'auto' };
    try {
      execFileSync('node', [path.join(ROOT, 'tools', 'iris-execute.js'), '--envelope', '-'],
        { cwd: ROOT, input: JSON.stringify(envelope), encoding: 'utf8' });
    } catch (e) {
      let why = '';
      try { why = JSON.parse(e.stdout).refused.join('; '); } catch { /* keep the plain reason */ }
      throw new Error(why || 'the listing tool refused the change');
    }
  }
}

const LISTING_FILES = ['data/listings.json',
  'single-family-home-rental-cedar-creek-lake.html', 'apartment-rental-cedar-creek-lake.html'];

/** Make each change whole or not at all. */
function applyAll(changes) {
  return changes.map(({ id, kind, change }) => {
    const files = kind === 'listing' ? LISTING_FILES : pages().filter((p) => p === change.page);
    const before = files.map((f) => [f, fs.readFileSync(path.join(ROOT, f))]);
    try {
      if (kind === 'wording') applyWording(change);
      else if (kind === 'listing') applyListing(id, change);
      else throw new Error('unknown kind of change');
      return { id, status: 'published' };
    } catch (e) {
      for (const [f, bytes] of before) fs.writeFileSync(path.join(ROOT, f), bytes);
      return { id, status: 'failed', error: String(e.message).slice(0, 300) };
    }
  });
}

async function fl(method, route, body) {
  const base = process.env.FL_BASE_URL, key = process.env.FL_WEBSITE_KEY;
  if (!base || !key) throw new Error('FL_BASE_URL and FL_WEBSITE_KEY must be set');
  const res = await fetch(`${base.replace(/\/$/, '')}/api/public/website${route}`, {
    method, signal: AbortSignal.timeout(30000),
    headers: { 'X-Website-Key': key, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(`Foundation Layer answered ${res.status} to ${method} ${route}`);
  return res.status === 204 ? null : res.json();
}

async function main([command, file]) {
  if (command === 'show') {
    const s = site();
    console.log(JSON.stringify(file ? s.pages.find((p) => p.page === file) : s, null, 2));
  } else if (command === 'apply' && file) {
    const results = applyAll((await fl('GET', '/changes')).changes);
    fs.writeFileSync(file, JSON.stringify(results));
    for (const r of results) console.log(r.status, r.id, r.error || '');
    console.log(`${results.length} approved change(s) collected`);
  } else if (command === 'report' && file) {
    const ref = process.env.COMMIT_REF || undefined;
    const results = JSON.parse(fs.readFileSync(file, 'utf8'))
      .map((r) => (r.status === 'published' && ref ? { ...r, commit_ref: ref } : r));
    if (results.length) await fl('POST', '/results', { results });
    await fl('PUT', '/site', site());
    console.log(`reported ${results.length}; sent the site's current wording`);
  } else {
    console.error('usage: fl-publish.js apply <file> | report <file> | show [page]');
    process.exitCode = 2;
  }
}

module.exports = { pieces, site, applyAll, flat };
if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exitCode = 1; });
