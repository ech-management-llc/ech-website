// node --test tools/fl-publish.test.js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SRC = path.resolve(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ech-site-'));
fs.cpSync(SRC, dir, { recursive: true, filter: (f) => !/[\\/](\.git|assets)([\\/]|$)/.test(f) });
process.env.SITE_ROOT = dir;
const { site, applyAll, pieces } = require('./fl-publish.js');
const at = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const wording = (page, old_text, new_text) => [{ id: 'x', kind: 'wording', change: { page, old_text, new_text } }];

test('the legal pages, code and listing cards are never offered', () => {
  const s = site();
  assert.ok(!s.pages.some((p) => ['privacy.html', 'terms.html'].includes(p.page)));
  const all = JSON.stringify(s.pages);
  assert.ok(!all.includes('LISTINGS:') && !all.includes('function'));
  assert.ok(!s.pages.find((p) => p.page.startsWith('single')).texts.includes('124 Pierce Dr'));
  assert.ok(s.listings.length >= 10);
});

test('one piece of wording changes and nothing else does', () => {
  const before = at('index.html');
  const old = 'Rental Properties + Property Management';
  const [r] = applyAll(wording('index.html', old, 'Homes & <b>Care</b>'));
  assert.equal(r.status, 'published');
  assert.equal(at('index.html'), before.replace(`<h1>${old}</h1>`, '<h1>Homes &amp; &lt;b&gt;Care&lt;/b&gt;</h1>'));
  assert.equal(applyAll(wording('index.html', old, 'Homes & <b>Care</b>'))[0].status, 'published'); // already up
});

test('wording that is gone, repeated or on a closed page is refused and the page is untouched', () => {
  const before = at('index.html');
  const twice = site().pages.find((p) => p.page === 'index.html').texts
    .find((t, i, a) => a.indexOf(t) !== i);
  for (const c of [wording('index.html', 'Not here', 'New'), wording('index.html', twice, 'New'),
    wording('privacy.html', 'Privacy Policy', 'New'), wording('../x.html', 'a', 'b')]) {
    assert.equal(applyAll(c)[0].status, 'failed');
  }
  assert.equal(at('index.html'), before);
});

test('a home changes through the listing tool, and a bad one leaves no trace', () => {
  const go = (change) => applyAll([{ id: 'y', kind: 'listing', change }])[0];
  assert.equal(go({ listing_id: '124-pierce-dr', rent: 1455 }).status, 'published');
  assert.ok(at('single-family-home-rental-cedar-creek-lake.html').includes('$1,455/mo'));
  const before = at('data/listings.json');
  assert.equal(go({ listing_id: '124-pierce-dr', rent: 1455 }).status, 'published');   // already so
  assert.equal(go({ listing_id: '124-pierce-dr', rent: 1500, status: 'sold' }).status, 'failed');
  assert.equal(at('data/listings.json'), before);
});

test('every page comes back together exactly', () => {
  for (const f of fs.readdirSync(SRC).filter((x) => x.endsWith('.html'))) {
    const html = at(f);
    for (const p of pieces(html)) assert.equal(html.substr(p.start, p.raw.length), p.raw);
  }
});
