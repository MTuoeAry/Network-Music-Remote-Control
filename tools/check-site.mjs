/**
 * Full local website regression for the current four-scene homepage.
 * Structure, build parity, canonical, links and axe checks live here;
 * interactive homepage, workflow, responsive layouts and inner pages run
 * through check-site-hero.mjs. Never visits the real PWA.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:4321');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'Use the isolated local website preview');
const output = resolve(process.argv[3] ?? '.temp/site-check');
const expectedSiteOrigin = process.env.SITE_URL ? new URL(process.env.SITE_URL).origin : null;
const axePath = resolve(process.env.SITE_AXE_PATH ?? '.temp/site-audit/node_modules/axe-core/axe.min.js');
await access(axePath);
await mkdir(output, { recursive: true });

const summary = { base: base.href, structure: null, pages: [], violations: 0, heroSuite: null };
const browser = await puppeteer.launch({
  executablePath: process.env.NMRC_BROWSER ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  headless: true,
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });

  for (const path of ['/', '/download', '/guide', '/privacy', '/changelog']) {
    await page.goto(new URL(path, base).href, { waitUntil: 'load' });
    await page.addScriptTag({ path: axePath });
    assert.equal(await page.$$eval('h1', nodes => nodes.length), 1, `${path}: exactly one h1`);
    assert.equal(await page.$('header a[href="/changelog"]'), null, 'release notes do not belong in main navigation');
    assert.ok(await page.$('footer a[href="/changelog"]'), 'version information stays available');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${path}: horizontal overflow`);
    if (expectedSiteOrigin) {
      assert.equal(await page.$eval('link[rel=canonical]', n => n.href), new URL(path, expectedSiteOrigin).href);
      assert.equal(await page.$('meta[name=robots][content*="noindex"]'), null);
    } else {
      assert.equal(await page.$('link[rel=canonical]'), null);
      assert.equal(await page.$eval('meta[name=robots]', n => n.content), 'noindex, follow');
    }
    const axe = await page.evaluate(() => window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
    }));
    summary.violations += axe.violations.length;
    assert.deepEqual(axe.violations.map(v => `${v.id}:${v.nodes.length}`), [], `${path}: axe violations`);
    const broken = await page.evaluate(async () => {
      const links = [...document.querySelectorAll('a[href]')].map(a => new URL(a.href))
        .filter(u => u.origin === location.origin);
      const bad = [];
      for (const href of [...new Set(links.map(u => u.href))]) {
        const url = new URL(href);
        const response = await fetch(url.pathname);
        if (!response.ok) { bad.push(href); continue; }
        if (url.hash && !new DOMParser().parseFromString(await response.text(), 'text/html')
          .getElementById(decodeURIComponent(url.hash.slice(1)))) bad.push(href);
      }
      return bad;
    });
    assert.deepEqual(broken, [], `${path}: broken internal links or fragments`);
    summary.pages.push({ path, violations: axe.violations.length, brokenLinks: broken.length });
    if (path === '/') {
      const built = await readFile(resolve('site/dist/index.html'), 'utf8');
      assert.equal(await (await fetch(new URL('/', base))).text(), built, 'preview entry must equal the latest local build');
      summary.structure = await page.evaluate(() => {
        const main = document.querySelector('main');
        return {
          sections: [...main.children].filter(n => n.tagName === 'SECTION').map(n => n.id),
          steps: main.querySelectorAll('#workflow ol li').length,
          footerOutsideMain: !!document.querySelector('footer') && !main.querySelector('footer'),
          removedDemos: main.querySelectorAll('[data-timer-console],[data-scenarios]').length,
        };
      });
      assert.deepEqual(summary.structure.sections, ['intro', 'workflow'], 'home main has hero and workflow sections');
      assert.equal(summary.structure.steps, 3);
      assert.equal(summary.structure.footerOutsideMain, true);
      assert.equal(summary.structure.removedDemos, 0);
    }
  }
  console.log('PASS structure, build parity, canonical, links and axe for 5 pages:', JSON.stringify(summary.structure));
} finally {
  await browser.close();
}

const suite = spawnSync(process.execPath, ['tools/check-site-hero.mjs', base.href], {
  stdio: 'inherit',
  env: { ...process.env, SITE_AXE_PATH: axePath },
});
summary.heroSuite = suite.status;
await writeFile(resolve(output, 'checks.json'), JSON.stringify(summary, null, 2));
assert.equal(suite.status, 0, 'check-site-hero.mjs full interactive suite failed');
console.log('PASS: full local website regression (structure + hero + responsive + inner pages + axe)');
