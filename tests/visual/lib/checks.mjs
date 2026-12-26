/*
 * Assertion recording + DOM inspection helpers for the visual QA harness.
 *
 * Every assertion is recorded (never thrown) so one run reports all problems.
 * Checks tagged with { knownIssue: 'id' } document real bugs that exist at the
 * baseline commit: if they still fail they are reported as known-bug (does not
 * fail the run); if they start passing they show up as "fixed" so the tag can
 * be removed.
 */

export class Recorder {
  constructor() {
    this.checks = [];
    this.shots = [];
    this.notes = [];
  }

  check(scenario, name, ok, { detail, knownIssue } = {}) {
    const status = ok
      ? knownIssue
        ? 'fixed'
        : 'pass'
      : knownIssue
        ? 'known-bug'
        : 'fail';
    this.checks.push({
      scenario,
      name,
      status,
      knownIssue: knownIssue ?? null,
      detail: detail === undefined || detail === null ? null : String(detail).slice(0, 2000),
    });
    return ok;
  }

  note(scenario, text) {
    this.notes.push({ scenario, text: String(text) });
  }

  checkSummary() {
    const counts = { pass: 0, fail: 0, 'known-bug': 0, fixed: 0 };
    for (const check of this.checks) counts[check.status] += 1;
    return counts;
  }

  shotSummary() {
    const counts = { pass: 0, fail: 0, updated: 0, created: 0, artifact: 0, missing: 0 };
    for (const shot of this.shots) counts[shot.status] += 1;
    return counts;
  }

  ok() {
    const checks = this.checkSummary();
    const shots = this.shotSummary();
    return checks.fail === 0 && shots.fail === 0 && shots.missing === 0;
  }
}

/** Scenario-scoped assertion helpers. */
export function createT(scenario, recorder) {
  const record = (name, ok, detail, knownIssue) =>
    recorder.check(scenario, name, ok, { detail, knownIssue });

  const ok = (name, condition, detail, options) =>
    record(name, Boolean(condition), condition ? undefined : detail, options?.knownIssue);
  const t = (name, condition, detail, options) => ok(name, condition, detail, options);
  t.ok = ok;

  t.eq = (name, actual, expected, options) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    return record(
      name,
      ok,
      ok ? undefined : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
      options?.knownIssue,
    );
  };

  t.includes = (name, actual, needle, options) => {
    const ok = typeof actual === 'string' && actual.includes(needle);
    return record(
      name,
      ok,
      ok ? undefined : `expected ${JSON.stringify(actual)} to include ${JSON.stringify(needle)}`,
      options?.knownIssue,
    );
  };

  t.matches = (name, actual, regex, options) => {
    const ok = typeof actual === 'string' && regex.test(actual);
    return record(
      name,
      ok,
      ok ? undefined : `expected ${JSON.stringify(actual)} to match ${String(regex)}`,
      options?.knownIssue,
    );
  };

  t.knownBug = (name, condition, knownIssue, detail) =>
    record(name, Boolean(condition), condition ? undefined : detail, knownIssue);

  t.note = (text) => recorder.note(scenario, text);
  return t;
}

/* ------------------------------------------------------------------ *
 * DOM readers
 * ------------------------------------------------------------------ */

export const normalize = (value) =>
  String(value ?? '').replace(/\s+/g, ' ').trim();

export async function textOf(page, selector) {
  const value = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    return el ? el.textContent : null;
  }, selector);
  return value === null ? null : normalize(value);
}

export async function textsOf(page, selector) {
  const values = await page.evaluate(
    (sel) => [...document.querySelectorAll(sel)].map((el) => el.textContent),
    selector,
  );
  return values.map(normalize);
}

export async function countOf(page, selector) {
  return page.evaluate((sel) => document.querySelectorAll(sel).length, selector);
}

export async function attrOf(page, selector, attr) {
  return page.evaluate(
    ([sel, name]) => document.querySelector(sel)?.getAttribute(name) ?? null,
    [selector, attr],
  );
}

export async function styleOf(page, selector, property, pseudo = null) {
  return page.evaluate(
    ([sel, prop, ps]) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      return getComputedStyle(el, ps).getPropertyValue(prop);
    },
    [selector, property, pseudo],
  );
}

/** Read several computed styles / attributes in one round trip. */
export async function inspect(page, selector, spec) {
  return page.evaluate(
    ([sel, specObj]) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const style = getComputedStyle(el);
      const out = {};
      for (const [key, value] of Object.entries(specObj)) {
        if (value === 'text') out[key] = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
        else if (value === 'count') out[key] = el.querySelectorAll('*').length;
        else if (value.startsWith('attr:')) out[key] = el.getAttribute(value.slice(5));
        else out[key] = style.getPropertyValue(value);
      }
      return out;
    },
    [selector, spec],
  );
}

export async function classListOf(page, selector) {
  return page.evaluate(
    (sel) => [...(document.querySelector(sel)?.classList ?? [])],
    selector,
  );
}

/** All <img> elements: count, broken images, and their sources. */
export async function imageReport(page) {
  return page.evaluate(() => {
    const images = [...document.images];
    return {
      total: images.length,
      broken: images
        .filter((img) => !(img.complete && img.naturalWidth > 0))
        .map((img) => ({
          src: img.getAttribute('src'),
          complete: img.complete,
          naturalWidth: img.naturalWidth,
          className: img.className,
        })),
      loaded: images
        .filter((img) => img.complete && img.naturalWidth > 0)
        .map((img) => img.getAttribute('src')),
    };
  });
}

/** Bounding boxes + basic visibility for selectors, in one evaluate. */
export async function boxesOf(page, selectors) {
  return page.evaluate((sels) => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const boxes = {};
    for (const sel of sels) {
      const el = document.querySelector(sel);
      if (!el) {
        boxes[sel] = null;
        continue;
      }
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      boxes[sel] = {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
        visible:
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0,
      };
    }
    return {
      viewport,
      boxes,
      doc: {
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        clientWidth: document.documentElement.clientWidth,
        clientHeight: document.documentElement.clientHeight,
      },
    };
  }, selectors);
}

/**
 * Text that is clipped by its own box (nowrap + hidden overflow + ellipsis)
 * is intentional for long names, but our fixture names are short, so any
 * truncation means a layout problem.
 */
export async function truncationReport(page, selectors) {
  return page.evaluate((sels) => {
    const issues = [];
    let checked = 0;
    for (const sel of sels) {
      for (const el of document.querySelectorAll(sel)) {
        const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        checked += 1;
        if (el.scrollWidth > el.clientWidth + 1) {
          issues.push({
            selector: sel,
            text,
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
          });
        }
      }
    }
    return { checked, issues };
  }, selectors);
}

/** Generic in-viewport test for one box. Returns { ok, detail }. */
export function boxInViewport(box, viewport, tolerance = 0.5) {
  if (!box) return { ok: false, detail: 'element not found' };
  if (!box.visible) return { ok: false, detail: 'element has no layout box' };
  const over = {
    left: Math.max(0, -box.left),
    top: Math.max(0, -box.top),
    right: Math.max(0, box.right - viewport.width),
    bottom: Math.max(0, box.bottom - viewport.height),
  };
  const worst = Math.max(over.left, over.top, over.right, over.bottom);
  return {
    ok: worst <= tolerance,
    detail:
      `box [${box.left.toFixed(1)}, ${box.top.toFixed(1)} → ${box.right.toFixed(1)}, ${box.bottom.toFixed(1)}] ` +
      `vs viewport ${viewport.width}x${viewport.height}; overflow l=${over.left.toFixed(1)} t=${over.top.toFixed(1)} ` +
      `r=${over.right.toFixed(1)} b=${over.bottom.toFixed(1)}`,
  };
}

/** Generic containment test: is `child` inside `parent` (with tolerance)? */
export function boxInside(child, parent, tolerance = 0.5) {
  if (!child || !parent) return { ok: false, detail: 'missing box' };
  const over = {
    left: Math.max(0, parent.left - child.left),
    top: Math.max(0, parent.top - child.top),
    right: Math.max(0, child.right - parent.right),
    bottom: Math.max(0, child.bottom - parent.bottom),
  };
  const worst = Math.max(over.left, over.top, over.right, over.bottom);
  return {
    ok: worst <= tolerance,
    detail:
      `child [${child.left.toFixed(1)}, ${child.top.toFixed(1)} → ${child.right.toFixed(1)}, ${child.bottom.toFixed(1)}] ` +
      `vs parent [${parent.left.toFixed(1)}, ${parent.top.toFixed(1)} → ${parent.right.toFixed(1)}, ${parent.bottom.toFixed(1)}]; ` +
      `outside l=${over.left.toFixed(1)} t=${over.top.toFixed(1)} r=${over.right.toFixed(1)} b=${over.bottom.toFixed(1)}`,
  };
}

export function boxesOverlap(a, b, tolerance = 0.5) {
  if (!a || !b) return false;
  const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return width > tolerance && height > tolerance;
}

/**
 * Check that each selector's box fits inside the viewport, and (optionally)
 * that each child fits inside its host box. Records one check per selector.
 */
export async function checkInViewport(t, page, selectors, { prefix = '', tolerance = 0.5, knownIssues = {} } = {}) {
  const snapshot = await boxesOf(page, selectors);
  for (const sel of selectors) {
    const box = snapshot.boxes[sel];
    const result = boxInViewport(box, snapshot.viewport, tolerance);
    const name = knownIssues[sel]
      ? `${prefix}${sel} fits inside viewport (${knownIssues[sel]})`
      : `${prefix}${sel} fits inside viewport`;
    if (knownIssues[sel]) t.knownBug(name, result.ok, knownIssues[sel], result.detail);
    else t(name, result.ok, result.detail);
  }
  return snapshot;
}

export async function checkInside(t, page, pairs, { prefix = '', tolerance = 0.5, selectors = null } = {}) {
  const wanted = selectors ?? [...new Set(pairs.flat())];
  const snapshot = await boxesOf(page, wanted);
  for (const [childSel, parentSel] of pairs) {
    const result = boxInside(snapshot.boxes[childSel], snapshot.boxes[parentSel], tolerance);
    t(`${prefix}${childSel} inside ${parentSel}`, result.ok, result.detail);
  }
  return snapshot;
}

/** Frame-level overflow check (html scroll size vs viewport). */
export async function checkNoDocumentOverflow(t, page, name) {
  const result = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
  }));
  const ok =
    result.scrollWidth <= result.innerWidth + 1 &&
    result.scrollHeight <= result.innerHeight + 1;
  t(
    name,
    ok,
    `document scroll ${result.scrollWidth}x${result.scrollHeight} vs viewport ${result.innerWidth}x${result.innerHeight}`,
  );
  return result;
}

/**
 * Attach console / pageerror / failed request / HTTP >= 400 listeners.
 * Returns a diagnostics object that fills in as the page runs.
 */
export function watchPage(page, baseUrl) {
  const diag = {
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    httpErrors: [],
  };
  page.on('console', (message) => {
    if (message.type() === 'error') {
      const location = message.location();
      diag.consoleErrors.push(
        `${message.text()}${location?.url ? ` (${location.url}:${location.lineNumber ?? 0})` : ''}`,
      );
    }
  });
  page.on('pageerror', (error) => {
    diag.pageErrors.push(error?.stack || String(error));
  });
  page.on('requestfailed', (request) => {
    const failure = request.failure()?.errorText ?? 'unknown';
    if (request.url().startsWith(baseUrl) && !failure.includes('ERR_ABORTED')) {
      diag.failedRequests.push(`${request.method()} ${request.url()} — ${failure}`);
    }
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && response.url().startsWith(baseUrl)) {
      diag.httpErrors.push(`${response.status()} ${response.url()}`);
    }
  });
  return diag;
}

export function diagProblems(diag) {
  return [
    ...diag.consoleErrors.map((entry) => `console.error: ${entry}`),
    ...diag.pageErrors.map((entry) => `pageerror: ${entry}`),
    ...diag.failedRequests.map((entry) => `requestfailed: ${entry}`),
    ...diag.httpErrors.map((entry) => `http ${entry}`),
  ];
}

/** Wait until fonts and all <img> elements have finished loading. */
export async function waitForMedia(page) {
  await page.evaluate(async () => {
    if (document.fonts?.ready) await document.fonts.ready;
    const pending = [...document.images].filter((img) => !img.complete);
    await Promise.all(
      pending.map(
        (img) =>
          new Promise((resolve) => {
            img.addEventListener('load', resolve, { once: true });
            img.addEventListener('error', resolve, { once: true });
          }),
      ),
    );
  });
}

export async function waitForFrames(page, count = 2) {
  await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        let left = n;
        const step = () => {
          left -= 1;
          if (left <= 0) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    count,
  );
}

/** Let radar interpolation, effects and images settle before a reading/shot. */
export async function settle(page, ms = 300) {
  await waitForMedia(page);
  await waitForFrames(page, 3);
  await page.waitForTimeout(ms);
  await waitForFrames(page, 2);
}

export async function waitContains(page, selector, needle, timeout = 8000) {
  await page.waitForFunction(
    ([sel, text]) => {
      const el = document.querySelector(sel);
      return Boolean(el && (el.textContent ?? '').includes(text));
    },
    [selector, needle],
    { timeout },
  );
}

export async function waitCount(page, selector, expected, timeout = 8000) {
  await page.waitForFunction(
    ([sel, count]) => document.querySelectorAll(sel).length === count,
    [selector, expected],
    { timeout },
  );
}

export async function waitSelector(page, selector, timeout = 8000) {
  await page.waitForSelector(selector, { state: 'attached', timeout });
}
