// visual-check.mjs — screenshot each declared page and compare it with its reference image from the locked design.
// A page fails when more than visual.maxDiffRatio of its pixels differ (a pixel differs when a channel moves by more
// than visual.pixelThreshold), when its size changed, or when it has no reference image (fail closed).
// Before each shot the page is scrolled to the bottom and its images waited for, so lazy-loaded images are captured.
// Every screenshot is written to visual.outDir so the check job can attach them for a person to look at.
// --update-references writes the screenshots as the new references instead: run it in the check job (fonts differ
// between machines), download the files, and commit them only as part of a change whose approval names them.

import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pageUrl } from './quality-lib.mjs';
import { decodePng, compareImages } from './png.mjs';

// A full-page screenshot only shows what has loaded. Images marked loading="lazy" (and anything else that loads as it
// scrolls into view) stay blank until the page is scrolled past them, so the screenshot would miss them. Before the
// shot: scroll to the bottom one screen at a time (the page may grow as it loads), wait for every image to finish
// loading or fail, then go back to the top. Runs inside the page; it reads no data from the product.
export async function scrollThroughPage({ stepWaitMs = 100, maxSteps = 200, imageTimeoutMs = 10000 } = {}) {
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const step = Math.max(1, window.innerHeight || 800);
  let y = 0;
  for (let i = 0; i < maxSteps && y < document.documentElement.scrollHeight; i++) {
    y += step;
    window.scrollTo(0, y);
    await pause(stepWaitMs);
  }
  const waits = [...document.images].filter((img) => !img.complete).map((img) => new Promise((done) => {
    img.addEventListener('load', done, { once: true });
    img.addEventListener('error', done, { once: true });
  }));
  await Promise.race([Promise.all(waits), pause(imageTimeoutMs)]);
  window.scrollTo(0, 0);
  await pause(stepWaitMs);
  return { steps: Math.ceil(y / step), images: document.images.length, waitedFor: waits.length };
}

export async function loadWholePage(tab) {
  const r = await tab.evaluate(scrollThroughPage, {});
  await tab.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
  return r;
}

async function screenshot(browser, config, page) {
  const context = await browser.newContext({
    viewport: { width: config.visual.width, height: config.visual.height },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  });
  try {
    const tab = await context.newPage();
    await tab.goto(pageUrl(config, page.path), { waitUntil: 'networkidle', timeout: 60000 });
    await loadWholePage(tab);
    return await tab.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' });
  } finally {
    await context.close();
  }
}

export async function visualCheck({ config, browser, log = () => {}, updateReferences = false }) {
  const { referenceDir, outDir, maxDiffRatio, pixelThreshold } = config.visual;
  const pages = config.pages.filter((p) => p.visual);
  if (pages.length === 0) return ['no page has visual checking on (every page has "visual": false)'];
  mkdirSync(updateReferences ? referenceDir : outDir, { recursive: true });
  const failures = [];
  for (const page of pages) {
    const shot = await screenshot(browser, config, page);
    if (updateReferences) {
      writeFileSync(join(referenceDir, `${page.name}.png`), shot);
      log(`  wrote reference ${page.name}.png`);
      continue;
    }
    writeFileSync(join(outDir, `${page.name}.png`), shot);
    const refPath = join(referenceDir, `${page.name}.png`);
    if (!existsSync(refPath)) { failures.push(`page ${page.name}: no reference image at ${refPath}`); continue; }
    let result;
    try {
      result = compareImages(decodePng(shot), decodePng(readFileSync(refPath)), { pixelThreshold });
    } catch (e) {
      failures.push(`page ${page.name}: cannot compare (${e.message})`);
      continue;
    }
    if (result.sameSize && result.diffRatio <= maxDiffRatio) log(`  ok    page ${page.name}: ${result.detail}`);
    else failures.push(`page ${page.name} drifts from its reference: ${result.detail} (allowed: ${(maxDiffRatio * 100).toFixed(2)}%)`);
  }
  return failures;
}
