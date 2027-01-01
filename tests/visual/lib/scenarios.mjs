/*
 * Visual QA scenarios for the final v3 ChudHUD layout: a compact Apple-like
 * frosted-glass HUD (event line, 780x76 scoreboard, win-probability bar,
 * 300px bottom-corner strips, 300px radar, focus pill with sponsor chip).
 *
 * Each scenario is independent: it resets the throwaway server (fresh temp
 * state + assets), feeds deterministic GSI payloads, then checks DOM behaviour,
 * layout/clipping at 1080p and 720p, console cleanliness, and screenshots.
 *
 * Selectors target roles (scoreboard, strips, focus bar, radar, bomb timer,
 * round history, production cards, control room). If a redesign changes the
 * DOM, update the selectors here and run `node tests/visual/run.mjs --update`.
 */
import {
  attrOf,
  boxesOf,
  boxesOverlap,
  checkInViewport,
  checkInside,
  checkNoDocumentOverflow,
  classListOf,
  countOf,
  diagProblems,
  imageReport,
  settle,
  styleOf,
  textOf,
  textsOf,
  truncationReport,
  waitContains,
  waitCount,
  waitSelector,
} from './checks.mjs';
import {
  BO3_OVERRIDES,
  CONTROL_OVERRIDES,
  HISTORY_METHODS as API_METHODS,
  HISTORY_WINNERS,
  IDENTITY_OVERRIDES,
  IDENTITY_PEOPLE,
  NUKE_IDS,
  buildAssetBundle,
  buildTimeoutSequence,
  miragePaused,
  nukeClutch,
  nukeDefusing,
  nukeDropped,
  nukeElimination,
  nukeFocusDead,
  nukeFreeze,
  nukeGameOver,
  nukeLowHp,
  nukeOvertime,
  nukePlanted,
  nukeRoundOver,
} from './fixtures.mjs';

/* iOS-style system accent palette (v3): CT blue, T amber, low-HP red. */
const CT_RGB = 'rgb(77, 163, 255)';
const T_RGB = 'rgb(255, 179, 64)';
const LOW_HP_RGB = 'rgb(255, 69, 58)';

/* ------------------------------------------------------------------ *
 * Shared assertion helpers
 * ------------------------------------------------------------------ */

function expectClean(t, label, diag) {
  const problems = diagProblems(diag);
  t.ok(
    `${label}: no console errors, page errors or failed requests`,
    problems.length === 0,
    problems.join(' | '),
  );
}

function expectImagesLoaded(t, label, report, { allowEmpty = false } = {}) {
  t.ok(
    `${label}: all images loaded (${report.total} found)`,
    (allowEmpty || report.total > 0) && report.broken.length === 0,
    report.total === 0
      ? 'no <img> elements rendered'
      : `broken: ${report.broken.map((img) => `${img.className || 'img'} ${img.src}`).join(', ')}`,
  );
}

async function inlineWidths(page, selector) {
  return page.evaluate(
    (sel) => [...document.querySelectorAll(sel)].map((el) => el.style.width),
    selector,
  );
}

async function ariaLabel(page, selector) {
  return attrOf(page, selector, 'aria-label');
}

function hexToRgb(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? '').trim());
  if (!match) return null;
  const value = parseInt(match[1], 16);
  return `rgb(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255})`;
}

/** Expected firepower bar values for the current snapshot (left/right orientation). */
function firepowerExpectation(state) {
  const wp = state?.winProbability;
  if (typeof wp !== 'number' || !Number.isFinite(wp)) return null;
  const left = state.teams[state.match.leftTeamId];
  const right = state.teams[state.match.leftTeamId === 'a' ? 'b' : 'a'];
  const leftProb = left.side === 'CT' ? wp : 1 - wp;
  const leftPct = Math.round(leftProb * 100);
  return {
    wp,
    leftProb,
    leftPct,
    rightPct: 100 - leftPct,
    left,
    right,
    ariaSuffix: `${left.shortName} ${leftPct} percent, ${right.shortName} ${100 - leftPct} percent`,
  };
}

/**
 * Firepower bar (BLAST-inspired win-probability bar under the scoreboard) must
 * match the server-computed winProbability for the current snapshot.
 */
async function assertFirepower(t, page, prefix, state) {
  const expected = firepowerExpectation(state);
  if (!expected) {
    t.ok(`${prefix}firepower: snapshot has winProbability`, false, 'state.winProbability is not a finite number');
    return;
  }
  const { wp, leftProb, leftPct, rightPct, left, right, ariaSuffix } = expected;
  t.eq(`${prefix}firepower bar`, await countOf(page, '.firepower'), 1);
  const barLabel = await ariaLabel(page, '.firepower');
  t.ok(
    `${prefix}win-probability aria-label (${leftPct}% vs ${rightPct}%)`,
    typeof barLabel === 'string' &&
      /^(Firepower|Win probability): /.test(barLabel) &&
      barLabel.endsWith(ariaSuffix),
    `aria-label=${JSON.stringify(barLabel)}; expected prefix "Firepower:" or "Win probability:" + ${JSON.stringify(ariaSuffix)}`,
  );
  t.eq(`${prefix}firepower caption`, await textsOf(page, '.firepower-caption em'), [`${leftPct}%`, `${rightPct}%`]);
  t.eq(`${prefix}win-probability caption label`, await textOf(page, '.firepower-caption b'), 'WIN PROBABILITY');
  const widths = await inlineWidths(page, '.firepower-bar span');
  t.ok(
    `${prefix}firepower bar split follows winProbability ${wp.toFixed(4)}`,
    widths.length === 2 && Math.abs(parseFloat(widths[0]) - leftProb * 100) < 0.05,
    `inline widths=${JSON.stringify(widths)}; expected left ${(leftProb * 100).toFixed(2)}%`,
  );
  t.eq(
    `${prefix}firepower bar uses side colors`,
    [
      await styleOf(page, '.firepower-bar span:nth-child(1)', 'background-color'),
      await styleOf(page, '.firepower-bar span:nth-child(2)', 'background-color'),
    ],
    [hexToRgb(left.color), hexToRgb(right.color)],
  );
}

async function checkTruncation(t, page, selectors, prefix) {
  const report = await truncationReport(page, selectors);
  t.ok(
    `${prefix}text is not truncated (${report.checked} elements checked)`,
    report.issues.length === 0,
    report.issues
      .map((issue) => `${issue.selector} "${issue.text}" ${issue.scrollWidth}>${issue.clientWidth}`)
      .join('; '),
  );
}

/**
 * In-viewport checks + pairwise non-overlap for key HUD panels + stage scale.
 */
async function checkHudLayout(t, page, { prefix, optional = [] }) {
  const base = [
    '.scoreboard',
    '.radar',
    '.team-strip--left',
    '.team-strip--right',
    '.focused',
  ];
  const snapshot = await checkInViewport(t, page, [...base, ...optional], { prefix });
  const viewport = snapshot.viewport;
  const present = [...base, ...optional].filter((sel) => snapshot.boxes[sel]?.visible);

  const overlapPairs = [
    ['.scoreboard', '.radar'],
    ['.scoreboard', '.team-strip--left'],
    ['.scoreboard', '.team-strip--right'],
    ['.scoreboard', '.focused'],
    ['.scoreboard', '.bomb-timer'],
    ['.scoreboard', '.round-history'],
    ['.radar', '.team-strip--left'],
    ['.radar', '.focused'],
    ['.radar', '.bomb-timer'],
    ['.radar', '.round-history'],
    ['.team-strip--left', '.focused'],
    ['.team-strip--right', '.focused'],
    ['.team-strip--left', '.bomb-timer'],
    ['.team-strip--right', '.bomb-timer'],
    ['.team-strip--left', '.round-history'],
    ['.team-strip--right', '.round-history'],
    ['.focused', '.bomb-timer'],
    ['.focused', '.round-history'],
  ];
  const collisions = [];
  for (const [a, b] of overlapPairs) {
    if (!present.includes(a) || !present.includes(b)) continue;
    if (boxesOverlap(snapshot.boxes[a], snapshot.boxes[b], 0.5)) {
      collisions.push(`${a} ↔ ${b}`);
    }
  }
  t.ok(`${prefix}key HUD panels do not overlap`, collisions.length === 0, collisions.join('; '));

  // .stage is 1920x1080 scaled by min(vw/1920, vh/1080).
  const transform = await styleOf(page, '.stage', 'transform');
  const match = /matrix\(([-\d.]+),/.exec(transform ?? '');
  const scale = match ? Number(match[1]) : NaN;
  const expected = Math.min(viewport.width / 1920, viewport.height / 1080);
  t.ok(
    `${prefix}.stage scale is ${expected.toFixed(4)}`,
    Math.abs(scale - expected) < 0.002,
    `transform=${transform}`,
  );
}

/* ------------------------------------------------------------------ *
 * HUD state assertions
 * ------------------------------------------------------------------ */

/**
 * Nuke live, 10 players, no assets/overrides (GSI: BO1, raw round 2 -> 3).
 */
async function assertNukeLive(t, page, { prefix, state }) {
  /* Scoreboard: event line + 900px navy 5-panel bar */
  t.eq(`${prefix}event line (neutral fallback, no tool branding)`, await textOf(page, '.score-event'), 'BO1 · MAP 1');
  t.eq(`${prefix}team names`, await textsOf(page, '.team-name'), ['AURORA', 'VANTA']);
  t.eq(`${prefix}no logos on plain GSI`, await countOf(page, '.team-head .team-logo'), 0);
  t.eq(`${prefix}side pills`, [await textOf(page, '.team-head--left .side-pill'), await textOf(page, '.team-head--right .side-pill')], ['CT', 'T']);
  t.eq(`${prefix}alive counts in team blocks`, await textsOf(page, '.team-alive b'), ['5', '5']);
  t.eq(`${prefix}equipment values`, await textsOf(page, '.team-econ'), ['$26.6k', '$22.2k']);
  t.eq(`${prefix}loss bonus removed from the scoreboard`, await countOf(page, '.team-loss'), 0);
  t.eq(`${prefix}no series dots in BO1`, await countOf(page, '.series-dots'), 0);
  t.eq(`${prefix}score blocks`, await textsOf(page, '.score-block'), ['2', '0']);
  t.eq(`${prefix}round label (raw 2 + 1 = display 3)`, await textOf(page, '.round-label'), 'ROUND 3/24');
  t.eq(`${prefix}clock (96.2s frozen at packet time)`, await textOf(page, '.clock'), '1:37');
  t.eq(`${prefix}phase label`, await textOf(page, '.phase'), 'LIVE');
  t.ok(`${prefix}phase class`, (await classListOf(page, '.phase')).includes('phase--live'));
  t.eq(`${prefix}clock not urgent above 10s`, await countOf(page, '.clock--urgent'), 0);

  /* Firepower bar (winProbability-driven) */
  await assertFirepower(t, page, prefix, state);

  /* Radar (380px, header overlay + footer legend) */
  t.eq(`${prefix}radar series badge (BO1)`, await textOf(page, '.radar-series'), 'BO1');
  t.includes(`${prefix}radar map header`, await textOf(page, '.radar-map'), 'NUKE');
  t.eq(`${prefix}radar map number`, await textOf(page, '.radar-map em'), 'MAP 1');
  t.eq(`${prefix}radar footer legend`, await textsOf(page, '.radar-foot > span'), ['AUR CT', 'VAN T', 'A / B']);
  t.eq(`${prefix}radar schematic fallback`, await countOf(page, '.radar-schematic'), 1);
  t.eq(`${prefix}no radar image without bundled art`, await countOf(page, '.radar-map-image'), 0);
  t.eq(`${prefix}radar markers = alive players with radar`, await countOf(page, '.radar-marker:not(.is-dead):not(.radar-marker--bomb)'), 10);
  t.eq(`${prefix}radar dead markers`, await countOf(page, '.radar-marker.is-dead'), 0);
  t.eq(`${prefix}radar marker numbers (observer slot + 1)`, await textsOf(page, '.radar-marker .marker-dot b'), [
    '1', '2', '3', '4', '5', '6', '7', '8', '9', '10',
  ]);
  t.eq(`${prefix}radar focused ring`, await countOf(page, '.radar-marker.is-focused .marker-ring'), 1);
  t.eq(`${prefix}radar heading arrows (unit forward vector)`, await countOf(page, '.radar-marker .marker-heading'), 10);
  t.eq(`${prefix}no bomb marker (bomb carried)`, await countOf(page, '.radar-marker--bomb'), 0);
  t.eq(`${prefix}no bomb timer (bomb carried)`, await countOf(page, '.bomb-timer'), 0);
  t.eq(`${prefix}no round history while live`, await countOf(page, '.round-history'), 0);
  expectImagesLoaded(t, `${prefix}hud`, await imageReport(page), { allowEmpty: true });

  /* Team strips: 300px bottom-corner cards, 40px header + five 50px rows, no photos */
  t.eq(`${prefix}strip headers`, await countOf(page, '.strip-head'), 2);
  t.eq(`${prefix}strip names`, await textsOf(page, '.strip-name'), ['AURORA', 'VANTA']);
  t.eq(`${prefix}no strip logos without assets`, await countOf(page, '.strip-logo'), 0);
  t.eq(`${prefix}strip header side pills`, await textsOf(page, '.strip-head .side-pill'), ['CT', 'T']);
  t.eq(`${prefix}strip team money`, await textsOf(page, '.strip-money'), ['$12.7k', '$750']);
  t.eq(`${prefix}strip team utility lives in the header (no separate band)`, await countOf(page, '.strip-head .strip-utility'), 2);
  t.eq(`${prefix}strip team-color dots`, await countOf(page, '.strip-head .strip-dot'), 2);
  t.eq(`${prefix}player rows`, await countOf(page, '.player-row'), 10);
  t.eq(`${prefix}left strip rows`, await countOf(page, '.team-strip--left .player-row'), 5);
  t.eq(`${prefix}right strip rows`, await countOf(page, '.team-strip--right .player-row'), 5);
  t.eq(`${prefix}no portrait slots without photos`, await countOf(page, '.player-row.has-portrait, .player-portrait'), 0);
  t.eq(`${prefix}left strip names`, await textsOf(page, '.team-strip--left .player-name'), ['player00', 'player01', 'player02', 'player03', 'player04']);
  t.eq(`${prefix}right strip names`, await textsOf(page, '.team-strip--right .player-name'), ['player05', 'player06', 'player07', 'player08', 'player09']);
  t.eq(`${prefix}inline slot numbers left`, await textsOf(page, '.team-strip--left .player-slot-inline'), ['1', '2', '3', '4', '5']);
  t.eq(`${prefix}inline slot numbers right`, await textsOf(page, '.team-strip--right .player-slot-inline'), ['6', '7', '8', '9', '10']);
  t.eq(`${prefix}HP numbers`, await textsOf(page, '.player-row .player-hp'), ['100', '100', '100', '100', '100', '100', '100', '100', '100', '100']);
  t.eq(`${prefix}HP bars = 100%`, await inlineWidths(page, '.player-row .player-hpbar i'), ['100%', '100%', '100%', '100%', '100%', '100%', '100%', '100%', '100%', '100%']);
  t.eq(`${prefix}left KDA`, await textsOf(page, '.team-strip--left .player-kda'), ['4/1/0', '1/0/0', '2/1/0', '1/0/0', '2/2/0']);
  t.eq(`${prefix}right KDA`, await textsOf(page, '.team-strip--right .player-kda'), ['0/0/2', '0/0/2', '0/0/2', '0/0/2', '0/0/2']);
  t.eq(`${prefix}left money values`, await textsOf(page, '.team-strip--left .player-money'), ['$4900', '$2200', '$2700', '$2700', '$200']);
  t.eq(`${prefix}right money values`, await textsOf(page, '.team-strip--right .player-money'), ['$450', '$100', '$50', '$50', '$100']);
  t.eq(`${prefix}armor glyphs`, await countOf(page, '.player-row .player-armor'), 10);
  t.eq(`${prefix}badge wrappers collapse for players without utility/kit (8 of 10)`, await countOf(page, '.player-row .player-badges'), 8);
  t.eq(`${prefix}focused row`, await textOf(page, '.player-row.is-focused .player-name'), 'player00');
  t.eq(`${prefix}dead rows`, await countOf(page, '.player-row.is-dead'), 0);

  /* Focus bar */
  t.eq(`${prefix}focus bar`, await countOf(page, '.focused'), 1);
  t.eq(`${prefix}focus pill has no reserved min-width (hugs content)`, await styleOf(page, '.focused', 'min-width'), '0px');
  t.eq(`${prefix}focus bar has no media by default`, await countOf(page, '.focused-cam, .focused .avatar'), 0);
  t.eq(`${prefix}focus name`, await textOf(page, '.focused-name-main'), 'player00');
  t.eq(`${prefix}focus sub-line (short name + side)`, await textsOf(page, '.focused-name-sub span'), ['AUR', 'CT']);
  t.eq(`${prefix}focus HP`, await textOf(page, '.focused-hp'), '100');
  t.eq(`${prefix}focus armor`, await textOf(page, '.focused-armor'), '55');
  t.eq(`${prefix}focus weapon`, await textOf(page, '.focused-weapon-name'), 'MP7');
  t.eq(`${prefix}focus ammo`, await textOf(page, '.focused-ammo'), '30 / 3');
  t.eq(`${prefix}focus K/A/D/ADR`, await textsOf(page, '.focused-stats b'), ['4', '1', '0', '—']);
  t.eq(`${prefix}focus HP bar`, await inlineWidths(page, '.focused-hpbar i'), ['100%']);
  t.eq(`${prefix}focus sponsor chip hidden without override`, await countOf(page, '.focused-sponsor'), 0);

  await checkHudLayout(t, page, { prefix });
  await checkNoDocumentOverflow(t, page, `${prefix}no document overflow`);
  await checkTruncation(
    t,
    page,
    ['.score-event', '.team-head .team-name', '.team-head .team-sub', '.strip-name', '.strip-head .side-pill', '.player-row .player-name', '.focused-name-main', '.focused-weapon-name', '.radar-map', '.firepower-caption'],
    prefix,
  );
}

/**
 * Mirage planted bomb, partial roster (2v2: nova + m1st vs zephyr + dead onyx).
 * GSI carries BO3 + series 1-0; raw round 17 -> display 18.
 */
async function assertMiragePlanted(t, page, { prefix, state, mapNumber = 1, eventLine = 'BO3 · MAP 1' }) {
  t.eq(`${prefix}event line (neutral fallback)`, await textOf(page, '.score-event'), eventLine);
  t.eq(`${prefix}team names`, await textsOf(page, '.team-name'), ['AURORA', 'VANTA']);
  t.eq(`${prefix}alive counts (2 vs 1)`, await textsOf(page, '.team-alive b'), ['2', '1']);
  t.eq(`${prefix}score blocks`, await textsOf(page, '.score-block'), ['9', '7']);
  t.eq(`${prefix}round label (raw 17 + 1 = display 18)`, await textOf(page, '.round-label'), 'ROUND 18/24');
  t.eq(`${prefix}clock (42.3s)`, await textOf(page, '.clock'), '0:43');
  t.eq(`${prefix}phase label`, await textOf(page, '.phase'), 'LIVE');
  t.eq(`${prefix}clock not urgent`, await countOf(page, '.clock--urgent'), 0);

  /* BO3 series dots: 2 per team, AURORA has won 1, VANTA 0 */
  t.eq(`${prefix}series dots per team (BO3)`, [await countOf(page, '.team-head--left .series-dots i'), await countOf(page, '.team-head--right .series-dots i')], [2, 2]);
  t.eq(`${prefix}series dots won (AURORA 1, VANTA 0)`, [await countOf(page, '.team-head--left .series-dots i.is-won'), await countOf(page, '.team-head--right .series-dots i.is-won')], [1, 0]);
  t.eq(`${prefix}won series dot uses team color`, await styleOf(page, '.team-head--left .series-dots i.is-won', 'background-color'), CT_RGB);

  await assertFirepower(t, page, prefix, state);

  /* Radar */
  t.eq(`${prefix}radar series badge (BO3)`, await textOf(page, '.radar-series'), 'BO3');
  t.includes(`${prefix}radar map header`, await textOf(page, '.radar-map'), 'MIRAGE');
  t.eq(`${prefix}radar map number`, await textOf(page, '.radar-map em'), `MAP ${mapNumber}`);
  t.eq(`${prefix}radar footer legend`, await textsOf(page, '.radar-foot > span'), ['AUR CT', 'VAN T', 'A / B']);
  t.eq(`${prefix}radar schematic fallback`, await countOf(page, '.radar-schematic'), 1);
  t.eq(`${prefix}no radar image without bundled art`, await countOf(page, '.radar-map-image'), 0);
  t.eq(`${prefix}radar markers = alive players with radar`, await countOf(page, '.radar-marker:not(.is-dead):not(.radar-marker--bomb)'), 3);
  t.eq(`${prefix}radar dead markers`, await countOf(page, '.radar-marker.is-dead'), 1);
  t.eq(`${prefix}radar dead X`, await countOf(page, '.radar-marker.is-dead .marker-x'), 1);
  t.eq(`${prefix}radar bomb marker`, await countOf(page, '.radar-marker--bomb'), 1);
  t.eq(`${prefix}radar focused ring`, await countOf(page, '.radar-marker.is-focused .marker-ring'), 1);
  t.eq(`${prefix}radar heading arrows (legacy forward ignored)`, await countOf(page, '.radar-marker .marker-heading'), 0);
  expectImagesLoaded(t, `${prefix}hud`, await imageReport(page), { allowEmpty: true });

  /* Team strips: partial roster, dead onyx row */
  t.eq(`${prefix}player rows (partial 2v2)`, await countOf(page, '.player-row'), 4);
  t.eq(`${prefix}left strip rows`, await countOf(page, '.team-strip--left .player-row'), 2);
  t.eq(`${prefix}right strip rows`, await countOf(page, '.team-strip--right .player-row'), 2);
  t.eq(`${prefix}dead rows`, await countOf(page, '.player-row.is-dead'), 1);
  t.eq(`${prefix}dead player name`, await textOf(page, '.player-row.is-dead .player-name'), 'onyx');
  t.eq(`${prefix}no duplicate inline dead skull`, await countOf(page, '.player-row.is-dead .player-dead'), 0);
  t.includes(`${prefix}dead skull glyph`, await attrOf(page, '.player-row.is-dead .player-hp .asset-icon', 'style'), 'dead.svg');
  t.eq(`${prefix}dead row HP column shows skull, not a number`, await countOf(page, '.player-row.is-dead .player-hp .asset-icon'), 1);
  t.eq(`${prefix}inline slot numbers`, await textsOf(page, '.player-slot-inline'), ['1', '3', '1', '5']);
  t.eq(`${prefix}focused row`, await textOf(page, '.player-row.is-focused .player-name'), 'n0va');

  /* Focus bar */
  t.eq(`${prefix}focus name`, await textOf(page, '.focused-name-main'), 'n0va');
  t.eq(`${prefix}focus sub-line`, await textsOf(page, '.focused-name-sub span'), ['AUR', 'CT']);
  t.eq(`${prefix}focus HP/armor`, [await textOf(page, '.focused-hp'), await textOf(page, '.focused-armor')], ['100', '100']);
  t.eq(`${prefix}focus weapon/ammo`, [await textOf(page, '.focused-weapon-name'), await textOf(page, '.focused-ammo')], ['M4A1-S', '20 / 40']);
  t.eq(`${prefix}focus K/A/D/ADR`, await textsOf(page, '.focused-stats b'), ['18', '4', '9', '—']);

  /* Bomb timer */
  t.eq(`${prefix}bomb timer planted`, await countOf(page, '.bomb-timer.is-planted'), 1);
  t.eq(`${prefix}bomb label (site inferred B)`, await textOf(page, '.bomb-label'), 'BOMB PLANTED · SITE B');
  t.eq(`${prefix}bomb countdown (28.5s)`, await textOf(page, '.bomb-count'), '0:29');
  t.includes(`${prefix}bomb progress bar (28.5/40 = 71.25%)`, await attrOf(page, '.bomb-bar span', 'style'), '71.25%');

  await checkHudLayout(t, page, { prefix, optional: ['.bomb-timer'] });
  await checkNoDocumentOverflow(t, page, `${prefix}no document overflow`);
  await checkTruncation(
    t,
    page,
    ['.score-event', '.team-head .team-name', '.strip-name', '.player-row .player-name', '.focused-name-main', '.bomb-label', '.bomb-count', '.radar-map'],
    prefix,
  );
}

/* ------------------------------------------------------------------ *
 * Scenarios
 * ------------------------------------------------------------------ */

export const SCENARIOS = [
  /* ---------------------------------------------------------------- */
  {
    id: 'api-smoke',
    title: 'HTTP API + GSI normalization sanity (no browser)',
    browser: false,
    async run(ctx) {
      const { t, server, fixtures } = ctx;
      await ctx.resetServer();

      const health = await server.health();
      t.eq('health ok', health.ok, true);
      t.eq('health source with MOCK=0', health.source, 'gsi');
      t.eq('health clients (no overlay connected)', health.clients, 0);

      const initial = await server.snapshot();
      t.eq('initial snapshot has no state (mock disabled)', initial.state, null);
      t.eq('initial snapshot source', initial.source, 'gsi');

      const removedConfig = await server.request('GET', '/api/config');
      t.eq('removed /api/config -> 404', removedConfig.status, 404);

      const missing = await server.request('GET', '/api/does-not-exist');
      t.eq('unknown /api route -> 404', missing.status, 404);
      t.eq('unknown /api route returns JSON', missing.json?.ok, false);

      const badGsi = await server.request('POST', '/gsi', { map: 'not-an-object' });
      t.eq('invalid GSI payload -> 400', badGsi.status, 400);
      const badMatch = await server.request('PUT', '/api/match', { nope: 1 });
      t.eq('unknown match override key -> 400', badMatch.status, 400);

      t.eq('OBS disabled in harness', (await server.getJson('/api/production')).obs.configured, false);
      t.eq('observer control disabled in harness', (await server.getJson('/api/observer')).observer.configured, false);

      /* ---- Nuke 10-player fixture ---- */
      await server.postGsi(fixtures.nuke);
      const nuke = await server.state();
      t.eq('nuke: map', [nuke.match.mapName, nuke.match.mapDisplayName], ['de_nuke', 'Nuke']);
      t.eq('nuke: round 3 (raw map.round 2 + 1) / maxRounds fallback', [nuke.round, nuke.maxRounds], [3, 24]);
      t.eq('nuke: score a:b', [nuke.teams.a.score, nuke.teams.b.score], [2, 0]);
      t.eq('nuke: team names', [nuke.teams.a.name, nuke.teams.b.name], ['AURORA', 'VANTA']);
      t.eq('nuke: sides', [nuke.teams.a.side, nuke.teams.b.side], ['CT', 'T']);
      t.eq('nuke: roster 5v5', [nuke.teams.a.players.length, nuke.teams.b.players.length], [5, 5]);
      t.eq('nuke: alive 5v5', [nuke.teams.a.alive, nuke.teams.b.alive], [5, 5]);
      t.eq('nuke: phase / clock', [nuke.phase, nuke.phaseEndsIn], ['live', 96.2]);
      t.eq('nuke: bomb carried', nuke.bomb.state, 'carried');
      t.eq('nuke: format from GSI (BO1)', nuke.match.format, 'BO1');
      t.eq('nuke: map number', nuke.match.mapNumber, 1);
      t.eq('nuke: focus on packet player', nuke.focusSteamId, NUKE_IDS[0]);
      t.ok('nuke: winProbability is a finite 0..1 estimate', typeof nuke.winProbability === 'number' && nuke.winProbability >= 0 && nuke.winProbability <= 1, `winProbability=${nuke.winProbability}`);
      t.eq(
        'nuke: all 10 players have radar coordinates',
        [...nuke.teams.a.players, ...nuke.teams.b.players].filter((p) => p.radar && Number.isFinite(p.radar.x)).length,
        10,
      );
      t.eq('nuke: no world grenades in fixture', nuke.grenades, []);

      /* ---- Mirage partial fixture (planted bomb) ---- */
      await server.postGsi(fixtures.mirage);
      const mirage = await server.state();
      t.eq('mirage: map / round 18 (raw 17 + 1)', [mirage.match.mapName, mirage.round], ['de_mirage', 18]);
      t.eq('mirage: score a:b', [mirage.teams.a.score, mirage.teams.b.score], [9, 7]);
      t.eq('mirage: format from GSI (BO3)', mirage.match.format, 'BO3');
      t.eq('mirage: series score from GSI', [mirage.teams.a.seriesScore, mirage.teams.b.seriesScore], [1, 0]);
      t.eq('mirage: partial roster 2v2', [mirage.teams.a.players.length, mirage.teams.b.players.length], [2, 2]);
      t.eq('mirage: alive 2v1', [mirage.teams.a.alive, mirage.teams.b.alive], [2, 1]);
      t.eq('mirage: bomb planted countdown', [mirage.bomb.state, mirage.bomb.countdown], ['planted', 28.5]);
      t.eq('mirage: planted site inferred from position', mirage.bomb.site, 'B');
      t.ok('mirage: bomb has radar coordinates', Boolean(mirage.bomb.radar));
      t.ok('mirage: winProbability is a finite 0..1 estimate', typeof mirage.winProbability === 'number' && mirage.winProbability >= 0 && mirage.winProbability <= 1, `winProbability=${mirage.winProbability}`);
      t.eq(
        'mirage: all 4 players have radar coordinates',
        [...mirage.teams.a.players, ...mirage.teams.b.players].filter((p) => p.radar).length,
        4,
      );

      /* ---- Derived fixtures sanity through the API ---- */
      await server.postGsi(nukePlanted(fixtures.nuke));
      const planted = await server.state();
      t.eq('derived planted: site A + countdown', [planted.bomb.state, planted.bomb.site, planted.bomb.countdown], ['planted', 'A', 31.4]);

      await server.postGsi(nukeDefusing(fixtures.nuke));
      const defusing = await server.state();
      t.eq(
        'derived defusing: normalized to planted + defusing flag',
        [defusing.bomb.state, defusing.bomb.defusing, defusing.bomb.site, defusing.bomb.countdown],
        ['planted', true, 'A', 12.4],
      );

      await server.postGsi(nukeElimination(fixtures.nuke));
      const elim = await server.state();
      t.eq('derived elimination: alive 3v2', [elim.teams.a.alive, elim.teams.b.alive], [3, 2]);

      await server.postGsi(nukeClutch(fixtures.nuke));
      const clutch = await server.state();
      t.eq('derived clutch: alive 1v2', [clutch.teams.a.alive, clutch.teams.b.alive], [1, 2]);

      await server.postGsi(nukeOvertime(fixtures.nuke));
      const overtime = await server.state();
      t.eq('derived overtime: round 25 (raw 24 + 1), maxRounds fallback 24, 13-12', [overtime.round, overtime.maxRounds, overtime.teams.a.score, overtime.teams.b.score], [25, 24, 13, 12]);

      await server.postGsi(nukeFreeze(fixtures.nuke));
      const freeze = await server.state();
      t.eq('derived freeze: phase freezetime, round still 3', [freeze.phase, freeze.round], ['freezetime', 3]);

      await server.postGsi(nukeRoundOver(fixtures.nuke));
      const over = await server.state();
      t.eq('derived round over: phase over, round locked to 3, 3-0', [over.phase, over.round, over.teams.a.score], ['over', 3, 3]);

      await server.postGsi(nukeGameOver(fixtures.nuke));
      const gameover = await server.state();
      t.eq('derived game over: phase gameover, round 21, 13-8', [gameover.phase, gameover.round, gameover.teams.a.score, gameover.teams.b.score], ['gameover', 21, 13, 8]);

      const seq = buildTimeoutSequence(fixtures.nuke);
      for (const packet of seq.packets) await server.postGsi(packet);
      const paused = await server.state();
      t.eq('derived timeout: paused at round 9, 4-4', [paused.round, paused.phase, paused.teams.a.score, paused.teams.b.score], [9, 'paused', 4, 4]);
      t.eq('derived timeout: 8 inferred round results', paused.roundHistory.length, 8);
      t.eq('derived timeout: history round numbers 1..8', paused.roundHistory.map((r) => r.round), [1, 2, 3, 4, 5, 6, 7, 8]);
      t.eq('derived timeout: methods from bomb state', paused.roundHistory.map((r) => r.method), API_METHODS);
      t.eq('derived timeout: winners from score changes', paused.roundHistory.map((r) => r.winner), HISTORY_WINNERS);
      t.eq('derived timeout: accumulated ADR for focus player', paused.teams.a.players[0].adr, seq.expectedAdr);
    },
  },

  /* ---------------------------------------------------------------- */
  {
    id: 'hud-live-update',
    title: 'HUD behaviour over live WebSocket updates + edge states',
    browser: true,
    async run(ctx) {
      const { t, server, fixtures } = ctx;
      await ctx.resetServer();
      const s = await ctx.open('/hud?bg=1', 1920, 1080);
      const { page } = s;

      /* ---- waiting state before any packet ---- */
      await waitSelector(page, '.waiting');
      t.eq('waiting (preview): heading', await textOf(page, '.waiting h1'), 'Waiting for game data');
      t.eq('waiting (preview): connected indicator', await textOf(page, '.waiting-status'), 'Server connected');
      t.ok('waiting (preview): WS connection is live', (await classListOf(page, '.waiting-status')).includes('is-on'));
      t.eq('waiting (preview): no scoreboard before first packet', await countOf(page, '.scoreboard'), 0);
      t.ok('waiting (preview): preview background class', (await classListOf(page, '.stage-root')).includes('stage-root--bg'));
      t.ok(
        'waiting (preview): no tool branding on the waiting card',
        !(await page.evaluate(() => document.body.innerText.includes('ChudHUD'))),
      );
      t.eq('waiting (preview): kicker logo removed', await countOf(page, '.waiting-kicker'), 0);

      /* OBS mode (/hud without bg=1) stays transparent until game data arrives. */
      const opaque = await ctx.open('/hud', 1920, 1080);
      await opaque.page.waitForFunction(() => document.body.childElementCount > 0);
      await opaque.page.waitForTimeout(250);
      t.eq('waiting (OBS, no bg): renders nothing while empty', await countOf(opaque.page, '.stage-root, .waiting, .scoreboard'), 0);
      t.eq('waiting (OBS, no bg): no text on screen', (await opaque.page.evaluate(() => document.body.innerText.trim())), '');

      /* ---- 1: nuke arrives over WebSocket ---- */
      await server.postGsi(fixtures.nuke);
      await waitContains(page, '.radar-map', 'NUKE');
      await waitCount(page, '.radar-marker', 10);
      await settle(page);
      await assertNukeLive(t, page, { prefix: 'ws nuke: ', state: await server.state() });
      await waitContains(opaque.page, '.radar-map', 'NUKE');
      await waitCount(opaque.page, '.radar-marker', 10);
      t.ok('waiting (OBS, no bg): overlay takes over when game data arrives (no preview background)', !(await classListOf(opaque.page, '.stage-root')).includes('stage-root--bg'));
      expectClean(t, 'hud opaque before data', opaque.diag);
      await opaque.close();

      /* ---- 2: mirage arrives (map change, planted bomb, dead player) ---- */
      await server.postGsi(fixtures.mirage);
      await waitContains(page, '.radar-map', 'MIRAGE');
      await waitCount(page, '.radar-marker.is-dead', 1);
      await waitCount(page, '.bomb-timer.is-planted', 1);
      await settle(page);
      await assertMiragePlanted(t, page, { prefix: 'ws mirage: ', state: await server.state(), mapNumber: 2, eventLine: 'BO3 · MAP 2' });

      /* ---- 3: nuke with planted bomb on A ---- */
      await server.postGsi(nukePlanted(fixtures.nuke));
      await waitContains(page, '.radar-map', 'NUKE');
      await waitCount(page, '.bomb-timer.is-planted', 1);
      await settle(page);
      const plantedState = await server.state();
      t.eq('ws nuke planted: event line falls back to neutral BO1 · MAP 1', await textOf(page, '.score-event'), 'BO1 · MAP 1');
      t.eq('ws nuke planted: no series dots in BO1', await countOf(page, '.series-dots'), 0);
      t.eq('ws nuke planted: map number back to MAP 1', await textOf(page, '.radar-map em'), 'MAP 1');
      t.eq('ws nuke planted: score back to 2-0', await textsOf(page, '.score-block'), ['2', '0']);
      t.eq('ws nuke planted: clock 24.6s', await textOf(page, '.clock'), '0:25');
      t.eq('ws nuke planted: alive counts 5 vs 5', await textsOf(page, '.team-alive b'), ['5', '5']);
      t.eq('ws nuke planted: bomb label site A', await textOf(page, '.bomb-label'), 'BOMB PLANTED · SITE A');
      t.eq('ws nuke planted: bomb countdown 31.4s', await textOf(page, '.bomb-count'), '0:32');
      t.includes('ws nuke planted: bomb bar width', await attrOf(page, '.bomb-bar span', 'style'), '78.5%');
      t.eq('ws nuke planted: bomb marker on radar', await countOf(page, '.radar-marker--bomb'), 1);
      t.eq('ws nuke planted: alive markers = 10', await countOf(page, '.radar-marker:not(.is-dead):not(.radar-marker--bomb)'), 10);
      t.eq('ws nuke planted: dead markers cleared on map/round change', await countOf(page, '.radar-marker.is-dead'), 0);
      await assertFirepower(t, page, 'ws nuke planted: ', plantedState);

      /* ---- 4: five players eliminated (3 vs 2 alive) ---- */
      await server.postGsi(nukeElimination(fixtures.nuke));
      await waitCount(page, '.radar-marker.is-dead', 5);
      await settle(page);
      t.eq('ws elimination: alive counts 3-2', await textsOf(page, '.team-alive b'), ['3', '2']);
      t.eq('ws elimination: alive radar markers = 5', await countOf(page, '.radar-marker:not(.is-dead):not(.radar-marker--bomb)'), 5);
      t.eq('ws elimination: dead radar markers = 5', await countOf(page, '.radar-marker.is-dead'), 5);
      t.eq('ws elimination: dead X marks = 5', await countOf(page, '.radar-marker.is-dead .marker-x'), 5);
      t.eq('ws elimination: dead rows = 5', await countOf(page, '.player-row.is-dead'), 5);
      t.eq('ws elimination: no duplicate inline dead skulls', await countOf(page, '.player-row.is-dead .player-dead'), 0);
      t.eq('ws elimination: dead rows show skull instead of HP', await countOf(page, '.player-row.is-dead .player-hp .asset-icon'), 5);
      t.eq('ws elimination: no bomb timer (carried)', await countOf(page, '.bomb-timer'), 0);
      t.eq('ws elimination: focus player still alive at 100 HP', await textOf(page, '.focused-hp'), '100');
      t.eq('ws elimination: dead radar markers frozen at death spots', await styleOf(page, '.radar-marker.is-dead', 'z-index'), '3');
      await assertFirepower(t, page, 'ws elimination: ', await server.state());

      /* ---- 5: 1 vs 2 alive (focused player is the lone CT) ---- */
      await server.postGsi(nukeClutch(fixtures.nuke));
      await waitCount(page, '.radar-marker.is-dead', 7);
      await settle(page);
      t.eq('ws clutch: alive counts 1 vs 2', await textsOf(page, '.team-alive b'), ['1', '2']);
      t.eq('ws clutch: dead rows = 7', await countOf(page, '.player-row.is-dead'), 7);
      t.eq('ws clutch: alive rows = 3', await countOf(page, '.player-row:not(.is-dead)'), 3);
      t.eq('ws clutch: alive markers = 3', await countOf(page, '.radar-marker:not(.is-dead):not(.radar-marker--bomb)'), 3);
      t.eq('ws clutch: focused player still alive', await textOf(page, '.focused-hp'), '100');

      /* ---- 6: focused player dies ---- */
      await server.postGsi(nukeFocusDead(fixtures.nuke));
      await waitCount(page, '.radar-marker.is-dead', 1);
      await settle(page);
      t.eq('ws focus dead: focused row is dead', await countOf(page, '.player-row.is-focused.is-dead'), 1);
      t.eq('ws focus dead: focused dead name', await textOf(page, '.player-row.is-focused .player-name'), 'player00');
      t.eq('ws focus dead: focus bar shows skull icon', await countOf(page, '.focused-hp .asset-icon'), 1);
      t.includes('ws focus dead: focus skull is the dead.svg glyph', await attrOf(page, '.focused-hp .asset-icon', 'style'), 'dead.svg');
      t.eq('ws focus dead: focus bar has no HP number', await textOf(page, '.focused-hp'), '');
      t.includes('ws focus dead: focus HP bar at 0%', await attrOf(page, '.focused-hpbar i', 'style'), 'width: 0%');
      t.eq('ws focus dead: alive counts 4 vs 5', await textsOf(page, '.team-alive b'), ['4', '5']);
      t.eq('ws focus dead: dead markers = 1', await countOf(page, '.radar-marker.is-dead'), 1);
      t.eq('ws focus dead: alive markers = 9', await countOf(page, '.radar-marker:not(.is-dead):not(.radar-marker--bomb)'), 9);
      t.eq('ws focus dead: no focused radar ring on a dead player', await countOf(page, '.radar-marker.is-focused .marker-ring'), 0);

      /* ---- 7: low HP (18) + urgent clock (7.4s) ---- */
      await server.postGsi(nukeLowHp(fixtures.nuke));
      await waitCount(page, '.clock--urgent', 1);
      await settle(page);
      t.eq('ws low hp: clock 7.4s -> 0:08', await textOf(page, '.clock'), '0:08');
      t.eq('ws low hp: focused row HP number', await textOf(page, '.player-row.is-focused .player-hp'), '18');
      t.eq('ws low hp: focused row HP number is white on a red low-HP chip', await styleOf(page, '.player-row.is-focused .player-hp.is-low', 'color'), 'rgb(255, 255, 255)');
      t.eq('ws low hp: focused row HP chip count', await countOf(page, '.player-row.is-focused .player-hp.is-low'), 1);
      t.eq('ws low hp: focused row HP bar fill 18%', await inlineWidths(page, '.player-row.is-focused .player-hpbar i'), ['18%']);
      t.eq('ws low hp: focused row HP bar turns red', await styleOf(page, '.player-row.is-focused .player-hpbar i', 'background-color'), LOW_HP_RGB);
      t.eq('ws low hp: focus bar HP number', await textOf(page, '.focused-hp'), '18');
      t.eq('ws low hp: focus bar HP number is white on a red low-HP chip', await styleOf(page, '.focused-hp.is-low', 'color'), 'rgb(255, 255, 255)');
      t.eq('ws low hp: focus bar HP chip count', await countOf(page, '.focused-hp.is-low'), 1);
      t.eq('ws low hp: focus bar HP fill 18%', await inlineWidths(page, '.focused-hpbar i'), ['18%']);
      t.eq('ws low hp: focus bar HP fill turns red', await styleOf(page, '.focused-hpbar i', 'background-color'), LOW_HP_RGB);
      t.eq('ws low hp: alive counts 5 vs 5', await textsOf(page, '.team-alive b'), ['5', '5']);
      t.eq('ws low hp: dead markers cleared', await countOf(page, '.radar-marker.is-dead'), 0);
      await assertFirepower(t, page, 'ws low hp: ', await server.state());

      /* ---- 8: bomb dropped ---- */
      await server.postGsi(nukeDropped(fixtures.nuke));
      await waitCount(page, '.bomb-timer.is-dropped', 1);
      await settle(page);
      t.eq('ws dropped: bomb label', await textOf(page, '.bomb-label'), 'BOMB DROPPED');
      t.eq('ws dropped: no countdown text', await countOf(page, '.bomb-count'), 0);
      t.eq('ws dropped: no progress bar', await countOf(page, '.bomb-bar'), 0);
      t.eq('ws dropped: no bomb radar marker (only planted)', await countOf(page, '.radar-marker--bomb'), 0);
      t.eq('ws dropped: urgent clock cleared', await countOf(page, '.clock--urgent'), 0);
      t.eq('ws dropped: focus player healthy again', await textOf(page, '.focused-hp'), '100');

      /* ---- 9: bomb defusing (GSI bomb.state = "defusing") ---- */
      await server.postGsi(nukeDefusing(fixtures.nuke));
      await waitCount(page, '.bomb-timer.is-defusing', 1);
      await settle(page);
      t.eq('ws defusing: label', await textOf(page, '.bomb-label'), 'DEFUSING · SITE A');
      t.eq('ws defusing: countdown 12.4s -> 0:13', await textOf(page, '.bomb-count'), '0:13');
      t.includes('ws defusing: bar width 31%', await attrOf(page, '.bomb-bar span', 'style'), '31%');
      t.eq('ws defusing: bomb marker stays on radar', await countOf(page, '.radar-marker--bomb'), 1);
      t.eq('ws defusing: alive markers = 10', await countOf(page, '.radar-marker:not(.is-dead):not(.radar-marker--bomb)'), 10);

      /* ---- 10: overtime (raw map.round 24 -> display 25, 13-12) ---- */
      await server.postGsi(nukeOvertime(fixtures.nuke));
      await waitContains(page, '.round-label', 'ROUND 25');
      await settle(page);
      t.eq('ws overtime: score 13-12', await textsOf(page, '.score-block'), ['13', '12']);
      const overtimeLabel = await textOf(page, '.round-label');
      t.matches('ws overtime: round label shows ROUND 25', overtimeLabel, /^ROUND 25(\/|$)/);
      t.note(
        `overtime round label is "${overtimeLabel}" (maxRounds falls back to 24 when GSI omits num_rounds); ` +
          'consider an OT label/badge in a future pass.',
      );

      /* ---- 11: freeze time, round over, game over ---- */
      await server.postGsi(nukeFreeze(fixtures.nuke));
      await waitContains(page, '.phase', 'FREEZE TIME');
      await settle(page, 150);
      t.eq('ws freeze: round label', await textOf(page, '.round-label'), 'ROUND 3/24');
      t.eq('ws freeze: clock', await textOf(page, '.clock'), '0:15');
      t.ok('ws freeze: phase class', (await classListOf(page, '.phase')).includes('phase--freezetime'));
      t.eq('ws freeze: no bomb timer', await countOf(page, '.bomb-timer'), 0);

      await server.postGsi(nukeRoundOver(fixtures.nuke));
      await waitContains(page, '.phase', 'ROUND OVER');
      await settle(page, 150);
      t.eq('ws round over: round locked to 3', await textOf(page, '.round-label'), 'ROUND 3/24');
      t.eq('ws round over: score 3-0', await textsOf(page, '.score-block'), ['3', '0']);
      t.eq('ws round over: clock', await textOf(page, '.clock'), '0:04');
      t.eq('ws round over: no bomb timer after explosion', await countOf(page, '.bomb-timer'), 0);

      await server.postGsi(nukeGameOver(fixtures.nuke));
      await waitContains(page, '.phase', 'MAP OVER');
      await settle(page, 150);
      t.eq('ws game over: round 21/24', await textOf(page, '.round-label'), 'ROUND 21/24');
      t.eq('ws game over: final score 13-8', await textsOf(page, '.score-block'), ['13', '8']);
      t.eq('ws game over: clock 0:00', await textOf(page, '.clock'), '0:00');

      /* ---- 12: refresh broadcast reloads the overlay ---- */
      await server.postGsi(fixtures.nuke);
      await waitContains(page, '.radar-map', 'NUKE');
      await waitCount(page, '.radar-marker', 10);
      await waitContains(page, '.round-label', 'ROUND 3/24');
      const reloaded = page.waitForEvent('load', { timeout: 8000 });
      const refresh = await server.request('POST', '/api/refresh');
      t.eq('POST /api/refresh ok', refresh.json?.ok, true);
      t.ok('refresh reached at least one overlay', (refresh.json?.refreshed ?? 0) >= 1, `refreshed=${refresh.json?.refreshed}`);
      await reloaded;
      await waitCount(page, '.radar-marker', 10);
      await settle(page, 150);
      t.eq('overlay reloaded after refresh (nuke schematic)', await countOf(page, '.radar-schematic'), 1);
      t.eq('overlay reloaded without legacy radar image', await countOf(page, '.radar-map-image'), 0);
      t.eq('overlay reloaded after refresh (score)', await textsOf(page, '.score-block'), ['2', '0']);
      t.eq('overlay reloaded after refresh (round)', await textOf(page, '.round-label'), 'ROUND 3/24');

      expectClean(t, 'hud-live-update', s.diag);
      await s.close();
    },
  },

  /* ---------------------------------------------------------------- */
  {
    id: 'hud-live',
    title: 'HUD live 10-player Nuke at 1080p + 720p (baselines)',
    browser: true,
    async run(ctx) {
      const { t, server, fixtures } = ctx;
      await ctx.resetServer();
      await server.postGsi(fixtures.nuke);
      const state = await server.state();

      /* 1080p baseline */
      const hd = await ctx.open('/hud?bg=1', 1920, 1080);
      await waitSelector(hd.page, '.scoreboard');
      await waitCount(hd.page, '.radar-marker', 10);
      await settle(hd.page);
      await assertNukeLive(t, hd.page, { prefix: '1080p: ', state });
      await ctx.capture(hd.page, { name: 'hud-nuke-1080', format: 'jpeg', quality: 90 });
      expectClean(t, 'hud 1080p', hd.diag);
      await hd.close();

      /* 720p baseline */
      const sd = await ctx.open('/hud?bg=1', 1280, 720);
      await waitSelector(sd.page, '.scoreboard');
      await waitCount(sd.page, '.radar-marker', 10);
      await settle(sd.page);
      await assertNukeLive(t, sd.page, { prefix: '720p: ', state });
      await ctx.capture(sd.page, { name: 'hud-nuke-720', format: 'png' });
      expectClean(t, 'hud 720p', sd.diag);
      await sd.close();

      /* Transparent OBS mode: no bg flag -> no preview background class. */
      const overlay = await ctx.open('/hud', 1920, 1080);
      await waitSelector(overlay.page, '.scoreboard');
      await waitCount(overlay.page, '.radar-marker', 10);
      await settle(overlay.page);
      t.ok(
        'transparent /hud has no preview background class',
        !(await classListOf(overlay.page, '.stage-root')).includes('stage-root--bg'),
      );
      t.eq(
        'transparent /hud background is transparent',
        await styleOf(overlay.page, '.stage-root', 'background-color'),
        'rgba(0, 0, 0, 0)',
      );
      await ctx.capture(overlay.page, {
        name: 'hud-nuke-1080-transparent',
        baseline: false,
        format: 'png',
      });
      expectClean(t, 'hud transparent', overlay.diag);
      await overlay.close();
    },
  },

  /* ---------------------------------------------------------------- */
  {
    id: 'hud-mirage',
    title: 'HUD Mirage planted bomb + dead player (1080p baseline, 720p checks)',
    browser: true,
    async run(ctx) {
      const { t, server, fixtures } = ctx;
      await ctx.resetServer();
      await server.postGsi(fixtures.mirage);
      const state = await server.state();

      const hd = await ctx.open('/hud?bg=1', 1920, 1080);
      await waitContains(hd.page, '.radar-map', 'MIRAGE');
      await waitCount(hd.page, '.bomb-timer.is-planted', 1);
      await waitCount(hd.page, '.radar-marker.is-dead', 1);
      await settle(hd.page);
      await assertMiragePlanted(t, hd.page, { prefix: '1080p: ', state });
      await ctx.capture(hd.page, { name: 'hud-mirage-planted-1080', format: 'jpeg', quality: 90 });
      expectClean(t, 'mirage 1080p', hd.diag);
      await hd.close();

      const sd = await ctx.open('/hud?bg=1', 1280, 720);
      await waitContains(sd.page, '.radar-map', 'MIRAGE');
      await waitCount(sd.page, '.bomb-timer.is-planted', 1);
      await waitCount(sd.page, '.radar-marker.is-dead', 1);
      await settle(sd.page);
      await assertMiragePlanted(t, sd.page, { prefix: '720p: ', state });
      await ctx.capture(sd.page, { name: 'hud-mirage-planted-720', baseline: false, format: 'png' });
      expectClean(t, 'mirage 720p', sd.diag);
      await sd.close();
    },
  },

  /* ---------------------------------------------------------------- */
  {
    id: 'hud-identity',
    title: 'HUD identity + broadcast extras: event line, sponsor, logos, photos, cam, flags (1080p baseline)',
    browser: true,
    async run(ctx) {
      const { t, server, fixtures } = ctx;
      await ctx.resetServer();
      await server.postGsi(fixtures.nuke);
      await server.putMatch(IDENTITY_OVERRIDES);
      const reload = await server.writeAssets(buildAssetBundle());
      t.eq('assets manifest reloaded', reload.summary, { teams: 2, players: 10 });
      const logoResponse = await server.fetchAsset('teams/aurora.png');
      t.eq('/assets serves generated logo', [logoResponse.status, logoResponse.bytes.length > 0], [200, true]);

      /* Full identity URL: manual photos + cams + logos + flags + realnames */
      const hd = await ctx.open(
        '/hud?photos=manual&cams=1&logos=1&flags=1&realnames=1&bg=1',
        1920,
        1080,
      );
      const { page } = hd;
      await waitSelector(page, '.scoreboard');
      await waitCount(page, '.player-row.has-portrait', 10);
      await waitCount(page, '.focused-cam', 1);
      await settle(page);

      /* Event line + sponsor from /api/match overrides */
      t.eq('identity: event line uses event + stage overrides', await textOf(page, '.score-event'), 'AURORA INVITATIONAL 2026 · GRAND FINAL');

      /* Logos in scoreboard blocks and strip headers */
      t.eq('identity: scoreboard logo tiles (2)', await countOf(page, '.team-head .team-logo img'), 2);
      t.eq('identity: left scoreboard logo', await attrOf(page, '.team-head--left .team-logo img', 'src'), '/assets/teams/aurora.png');
      t.eq('identity: right scoreboard logo', await attrOf(page, '.team-head--right .team-logo img', 'src'), '/assets/teams/vanta.png');
      t.eq('identity: strip header logos (2)', await countOf(page, '.strip-head .strip-logo img'), 2);
      t.eq('identity: strip logo srcs', await page.evaluate(() => [...document.querySelectorAll('.strip-logo img')].map((img) => img.getAttribute('src'))), ['/assets/teams/aurora.png', '/assets/teams/vanta.png']);

      /* Series dots: BO3, AURORA 1 of 2, VANTA 0 of 2 */
      t.eq('identity: series dots (AURORA 1/2, VANTA 0/2)', [
        await countOf(page, '.team-head--left .series-dots i'),
        await countOf(page, '.team-head--left .series-dots i.is-won'),
        await countOf(page, '.team-head--right .series-dots i'),
        await countOf(page, '.team-head--right .series-dots i.is-won'),
      ], [2, 1, 2, 0]);
      t.eq('identity: won series dot uses team color', await styleOf(page, '.team-head--left .series-dots i.is-won', 'background-color'), CT_RGB);

      /* Radar header reflects the override */
      t.eq('identity: radar series + map number overrides', [await textOf(page, '.radar-series'), await textOf(page, '.radar-map em')], ['BO3', 'MAP 2']);
      await assertFirepower(t, page, 'identity: ', await server.state());

      /* Row portraits, slot badges, real names and flags */
      t.eq('identity: all 10 rows have portrait tiles', await countOf(page, '.player-row.has-portrait'), 10);
      t.eq('identity: 10 row portraits', await countOf(page, '.player-portrait .avatar img'), 10);
      t.eq('identity: inline slot badges stay visible with portraits (1-10)', await textsOf(page, '.player-slot-inline'), ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
      t.eq('identity: no separate slot overlay on portraits', await countOf(page, '.player-slot'), 0);
      t.eq('identity: real names on all 10 rows', await countOf(page, '.player-real'), 10);
      t.eq('identity: country flags on all 10 rows', await countOf(page, '.player-country'), 10);
      t.eq('identity: first row real name', await textOf(page, '.team-strip--left .player-row:nth-child(1) .player-real'), IDENTITY_PEOPLE[0][0]);
      t.eq('identity: first row country', await textOf(page, '.team-strip--left .player-row:nth-child(1) .player-country'), IDENTITY_PEOPLE[0][1]);

      /* Focus bar: webcam wins over photo when both are enabled and present */
      t.eq('identity: focus bar shows webcam', [await countOf(page, '.focused-cam'), await attrOf(page, '.focused-cam', 'src')], [1, '/assets/cams/cam-focus.png']);
      t.eq('identity: cam replaces focus photo', await countOf(page, '.focused .avatar'), 0);
      t.eq('identity: focus sub-line (short name, side, real name, country)', await textsOf(page, '.focused-name-sub span'), ['AUR', 'CT', IDENTITY_PEOPLE[0][0], IDENTITY_PEOPLE[0][1]]);
      t.eq('identity: sponsor chip text', await textOf(page, '.focused-sponsor'), 'CHUDHUD');
      t.eq('identity: sponsor chip is integrated inside the focus pill', await countOf(page, '.focused .focused-sponsor'), 1);

      const images = await imageReport(page);
      expectImagesLoaded(t, 'identity hud', images);
      t.eq('identity: 15 images render (4 logos + 10 portraits + cam; schematic radar)', images.total, 15);

      await checkHudLayout(t, page, { prefix: 'identity: ' });
      await checkNoDocumentOverflow(t, page, 'identity: no document overflow');
      await checkTruncation(
        t,
        page,
        ['.score-event', '.team-head .team-name', '.strip-name', '.player-row .player-name', '.player-real', '.focused-name-main', '.focused-name-sub', '.focused-sponsor'],
        'identity: ',
      );

      await ctx.capture(page, { name: 'hud-identity-1080', format: 'jpeg', quality: 90 });
      expectClean(t, 'identity 1080p', hd.diag);
      await hd.close();

      /* realnames/flags off: strip + focus extras disappear, media stays. */
      const plain = await ctx.open('/hud?photos=manual&cams=1&logos=1&bg=1', 1920, 1080);
      await waitSelector(plain.page, '.scoreboard');
      await waitCount(plain.page, '.player-row.has-portrait', 10);
      await settle(plain.page, 200);
      t.eq('flags off: no real names', await countOf(plain.page, '.player-real'), 0);
      t.eq('flags off: no country codes', await countOf(plain.page, '.player-country'), 0);
      t.eq('flags off: focus sub-line has short name + side only', await countOf(plain.page, '.focused-name-sub span'), 2);
      t.eq('flags off: row portraits unchanged', await countOf(plain.page, '.player-row.has-portrait'), 10);
      t.eq('flags off: focus cam unchanged', await attrOf(plain.page, '.focused-cam', 'src'), '/assets/cams/cam-focus.png');
      expectClean(t, 'identity flags off', plain.diag);
      await plain.close();

      /* logos=0 + no cams: logos hidden, focus bar falls back to manual photo. */
      const noLogo = await ctx.open('/hud?photos=manual&logos=0&bg=1', 1920, 1080);
      await waitSelector(noLogo.page, '.scoreboard');
      await waitCount(noLogo.page, '.player-row.has-portrait', 10);
      await settle(noLogo.page, 200);
      t.eq('logos=0: team logos hidden on HUD (scoreboard + strips)', await countOf(noLogo.page, '.team-logo, .strip-logo'), 0);
      t.eq('no cams: focus bar has no webcam', await countOf(noLogo.page, '.focused-cam'), 0);
      t.eq('photos=manual: focus bar falls back to photo', await attrOf(noLogo.page, '.focused .avatar img', 'src'), '/assets/players/p01.png');
      t.eq('logos=0: row portraits unaffected', await countOf(noLogo.page, '.player-row.has-portrait'), 10);
      expectClean(t, 'identity logos off', noLogo.diag);
      await noLogo.close();

      /* photos flag off: no focus media; rows keep portraits; logos auto-show. */
      const noPhotos = await ctx.open('/hud?bg=1', 1920, 1080);
      await waitSelector(noPhotos.page, '.scoreboard');
      await waitCount(noPhotos.page, '.player-row.has-portrait', 10);
      await settle(noPhotos.page, 200);
      t.eq('photos off: no focus media', await countOf(noPhotos.page, '.focused-cam, .focused .avatar'), 0);
      t.eq('photos off: logos still auto-show', await countOf(noPhotos.page, '.team-head .team-logo img'), 2);
      t.eq('photos off: rows still render portraits when a photo exists', await countOf(noPhotos.page, '.player-row.has-portrait'), 10);
      t.eq('photos off: sponsor chip still renders inside the focus pill', await textOf(noPhotos.page, '.focused .focused-sponsor'), 'CHUDHUD');
      expectClean(t, 'identity photos off', noPhotos.diag);
      await noPhotos.close();

      /* cams=1 without photos flag: cam still shows (cams independent). */
      const camOnly = await ctx.open('/hud?cams=1&bg=1', 1920, 1080);
      await waitSelector(camOnly.page, '.scoreboard');
      await waitCount(camOnly.page, '.focused-cam', 1);
      await settle(camOnly.page, 200);
      t.eq('cams=1 without photos flag: webcam shows independently', await attrOf(camOnly.page, '.focused-cam', 'src'), '/assets/cams/cam-focus.png');
      t.eq('cams=1 without photos flag: no photo fallback rendered', await countOf(camOnly.page, '.focused .avatar'), 0);
      expectClean(t, 'identity cam only', camOnly.diag);
      await camOnly.close();
    },
  },

  /* ---------------------------------------------------------------- */
  {
    id: 'hud-timeout',
    title: 'HUD timeout: PAUSED + round history + accumulated ADR (1080p baseline)',
    browser: true,
    async run(ctx) {
      const { t, server, fixtures } = ctx;
      await ctx.resetServer();
      const seq = buildTimeoutSequence(fixtures.nuke);
      for (const packet of seq.packets) await server.postGsi(packet);
      const state = await server.state();
      t.eq('timeout API: paused at round 9, 4-4', [state.round, state.phase, state.teams.a.score, state.teams.b.score], [9, 'paused', 4, 4]);
      t.eq('timeout API: 8 history entries', state.roundHistory.length, 8);
      t.eq('timeout API: history methods', state.roundHistory.map((entry) => entry.method), API_METHODS);
      t.eq('timeout API: ADR', state.teams.a.players[0].adr, seq.expectedAdr);

      const expectedTitles = [];
      {
        let a = 0;
        let b = 0;
        const display = { bomb: 'bomb', defuse: 'defuse', unknown: 'unknown', elimination: 'elimination', time: 'time' };
        HISTORY_WINNERS.forEach((winner, index) => {
          if (winner === 'a') a += 1;
          else b += 1;
          expectedTitles.push(
            `Round ${index + 1}: ${winner === 'a' ? 'AURORA' : 'VANTA'} (${display[API_METHODS[index]]}) — ${a}:${b}`,
          );
        });
      }

      const assertTimeout = async (page, prefix) => {
        t.eq(`${prefix}event line (neutral fallback)`, await textOf(page, '.score-event'), 'BO1 · MAP 1');
        t.eq(`${prefix}round label`, await textOf(page, '.round-label'), 'ROUND 9/24');
        t.eq(`${prefix}clock`, await textOf(page, '.clock'), '0:28');
        t.eq(`${prefix}phase label`, await textOf(page, '.phase'), 'PAUSED');
        t.ok(`${prefix}phase class`, (await classListOf(page, '.phase')).includes('phase--paused'));
        t.eq(`${prefix}score blocks`, await textsOf(page, '.score-block'), ['4', '4']);
        t.eq(`${prefix}alive counts`, await textsOf(page, '.team-alive b'), ['5', '5']);
        t.eq(`${prefix}radar series + map`, [await textOf(page, '.radar-series'), await textOf(page, '.radar-map em')], ['BO1', 'MAP 1']);
        await assertFirepower(t, page, prefix, state);

        t.eq(`${prefix}round history panel`, await countOf(page, '.round-history'), 1);
        t.eq(`${prefix}round history heading`, await textsOf(page, '.rh-head span'), ['ROUND HISTORY', 'LAST 8']);
        t.eq(`${prefix}history chips`, await countOf(page, '.rh-chip'), 8);
        t.eq(`${prefix}history round numbers`, await textsOf(page, '.rh-chip b'), ['1', '2', '3', '4', '5', '6', '7', '8']);
        const chipTitles = await page.evaluate(() => [...document.querySelectorAll('.rh-chip')].map((el) => el.getAttribute('title')));
        t.eq(`${prefix}history chip titles (winner + method + score)`, chipTitles, expectedTitles);
        t.eq(`${prefix}chip 1 (team A) border color`, await styleOf(page, '.rh-chip:nth-child(1)', 'border-bottom-color'), CT_RGB);
        t.eq(`${prefix}chip 2 (team B) border color`, await styleOf(page, '.rh-chip:nth-child(2)', 'border-bottom-color'), T_RGB);
        t.eq(`${prefix}chip method markers`, await countOf(page, '.rh-chip .rh-method .asset-icon'), 6);
        t.eq(`${prefix}unknown methods shown honestly`, await textsOf(page, '.rh-method-unknown'), ['?', '?']);
        t.eq(`${prefix}bomb timer hidden while paused`, await countOf(page, '.bomb-timer'), 0);
        t.eq(`${prefix}bomb marker hidden`, await countOf(page, '.radar-marker--bomb'), 0);
        t.eq(`${prefix}radar markers = 10 alive`, await countOf(page, '.radar-marker:not(.is-dead):not(.radar-marker--bomb)'), 10);
        t.eq(`${prefix}no dead markers`, await countOf(page, '.radar-marker.is-dead'), 0);
        t.eq(`${prefix}focused player`, await textOf(page, '.focused-name-main'), 'player00');
        t.eq(`${prefix}focused K/A/D/ADR (ADR accumulated over 8 rounds)`, await textsOf(page, '.focused-stats b'), ['4', '1', '0', String(seq.expectedAdr)]);
        expectImagesLoaded(t, `${prefix}timeout hud`, await imageReport(page), { allowEmpty: true });
        await checkHudLayout(t, page, { prefix, optional: ['.round-history'] });
        await checkNoDocumentOverflow(t, page, `${prefix}no document overflow`);
        await checkTruncation(
          t,
          page,
          ['.score-event', '.team-head .team-name', '.strip-name', '.player-row .player-name', '.focused-name-main', '.rh-head span', '.firepower-caption'],
          prefix,
        );
      };

      const hd = await ctx.open('/hud?bg=1', 1920, 1080);
      await waitSelector(hd.page, '.scoreboard');
      await waitCount(hd.page, '.rh-chip', 8);
      await settle(hd.page);
      await assertTimeout(hd.page, '1080p: ');
      await ctx.capture(hd.page, { name: 'hud-timeout-1080', format: 'jpeg', quality: 90 });
      expectClean(t, 'timeout 1080p', hd.diag);
      await hd.close();

      const sd = await ctx.open('/hud?bg=1', 1280, 720);
      await waitSelector(sd.page, '.scoreboard');
      await waitCount(sd.page, '.rh-chip', 8);
      await settle(sd.page);
      await assertTimeout(sd.page, '720p: ');
      await ctx.capture(sd.page, { name: 'hud-timeout-720', baseline: false, format: 'png' });
      expectClean(t, 'timeout 720p', sd.diag);
      await sd.close();

      /* Mirage paused via timeout_ct: bomb timer hides, history is empty on a fresh map. */
      const pausedMirage = await ctx.open('/hud?bg=1', 1920, 1080);
      await server.postGsi(miragePaused(fixtures.mirage));
      await waitContains(pausedMirage.page, '.radar-map', 'MIRAGE');
      await waitContains(pausedMirage.page, '.phase', 'PAUSED');
      await settle(pausedMirage.page, 200);
      t.eq('mirage timeout: round 18/24', await textOf(pausedMirage.page, '.round-label'), 'ROUND 18/24');
      t.eq('mirage timeout: phase PAUSED', await textOf(pausedMirage.page, '.phase'), 'PAUSED');
      t.eq('mirage timeout: planted bomb timer hidden during pause', await countOf(pausedMirage.page, '.bomb-timer'), 0);
      // The timer hides while paused, but the radar keeps showing the planted bomb marker.
      t.eq('mirage timeout: radar keeps the planted bomb marker while paused', await countOf(pausedMirage.page, '.radar-marker--bomb'), 1);
      t.note('timeout with a planted bomb: BombTimer hides while paused, but the radar still shows the planted-bomb marker (no timer on radar).');
      t.eq('mirage timeout: no history on a fresh map (history resets on map change)', await countOf(pausedMirage.page, '.round-history'), 0);
      t.eq('mirage timeout: BO3 series dots survive', await countOf(pausedMirage.page, '.team-head .series-dots i'), 4);
      expectClean(t, 'mirage timeout', pausedMirage.diag);
      await pausedMirage.close();
    },
  },

  /* ---------------------------------------------------------------- */
  {
    id: 'production',
    title: 'Production routes (scoreboard, intermission, starting-soon, lower-third, radar) at 1080p + 720p',
    browser: true,
    async run(ctx) {
      const { t, server, fixtures } = ctx;
      await ctx.resetServer();
      await server.postGsi(fixtures.nuke);
      await server.putMatch(BO3_OVERRIDES);
      await server.writeAssets(buildAssetBundle());

      const sizes = [
        [1920, 1080, '1080p'],
        [1280, 720, '720p'],
      ];

      /* ---------------- /scoreboard ---------------- */
      for (const [width, height, label] of sizes) {
        const s = await ctx.open('/scoreboard?bg=1', width, height);
        const { page } = s;
        await waitSelector(page, '.prod-card');
        await settle(page);
        const p = `scoreboard ${label}: `;
        t.ok(`${p}preview frame classes`, (await classListOf(page, '.prod-frame')).includes('prod-frame--center'));
        t.eq(`${p}kicker`, await textOf(page, '.prod-kicker'), 'BO3 · MAP 2');
        t.eq(`${p}team names`, await textsOf(page, '.prod-team-name'), ['AURORA', 'VANTA']);
        t.eq(`${p}map score`, await textsOf(page, '.prod-score b'), ['2', '0']);
        t.eq(`${p}round line (display round 3)`, await textOf(page, '.prod-score small'), 'ROUND 3/24');
        t.eq(`${p}map name`, await textOf(page, '.prod-mapname'), 'NUKE');
        t.eq(`${p}veto chips`, await countOf(page, '.prod-veto-chip'), 4);
        t.eq(`${p}veto actions`, [await countOf(page, '.prod-veto-chip--ban'), await countOf(page, '.prod-veto-chip--pick'), await countOf(page, '.prod-veto-chip--decider')], [1, 2, 1]);
        t.eq(
          `${p}veto chip map + team`,
          await page.evaluate(() =>
            [...document.querySelectorAll('.prod-veto-chip')].map((el) => ({
              map: [...el.childNodes]
                .filter((node) => node.nodeType === Node.TEXT_NODE)
                .map((node) => node.textContent)
                .join('')
                .trim(),
              team: el.querySelector('em')?.textContent.trim() ?? null,
            })),
          ),
          [
            { map: 'ANCIENT', team: 'VAN' },
            { map: 'NUKE', team: 'AUR' },
            { map: 'MIRAGE', team: 'VAN' },
            { map: 'DUST2', team: null },
          ],
        );
        t.eq(`${p}team logos`, await countOf(page, '.prod-team .team-logo img'), 2);
        expectImagesLoaded(t, p, await imageReport(page));
        t.eq(`${p}series dots: 2 per team`, [await countOf(page, '.prod-team--right .prod-dots i'), await countOf(page, '.prod-team--left .prod-dots i')], [2, 2]);
        t.eq(`${p}series dots: 1 won on team A, 0 on team B`, [await countOf(page, '.prod-team--right .prod-dots i.is-won'), await countOf(page, '.prod-team--left .prod-dots i.is-won')], [1, 0]);
        t.eq(`${p}won series dot is visible in team color`, await styleOf(page, '.prod-team--right .prod-dots i.is-won', 'background-color'), CT_RGB);
        t.eq(`${p}unwon series dot is muted`, await styleOf(page, '.prod-team--right .prod-dots i:not(.is-won)', 'background-color'), 'rgba(255, 255, 255, 0.18)');

        await checkInViewport(t, page, ['.prod-card'], { prefix: p });
        await checkInside(
          t,
          page,
          [
            ['.prod-match', '.prod-card'],
            ['.prod-score', '.prod-card'],
            ['.prod-score small', '.prod-card'],
            ['.prod-mapname', '.prod-card'],
            ['.prod-veto', '.prod-card'],
          ],
          { prefix: p },
        );
        await checkNoDocumentOverflow(t, page, `${p}no document overflow`);
        await checkTruncation(t, page, ['.prod-team-name', '.prod-veto-chip', '.prod-kicker'], p);

        if (label === '1080p') {
          await ctx.capture(page, { name: 'scoreboard-1080', format: 'png' });
        } else {
          await ctx.capture(page, { name: 'scoreboard-720', baseline: false, format: 'png' });
        }
        expectClean(t, `scoreboard ${label}`, s.diag);
        await s.close();
      }

      /* ---------------- /intermission ---------------- */
      for (const [width, height, label] of sizes) {
        const s = await ctx.open('/intermission?bg=1', width, height);
        const { page } = s;
        await waitSelector(page, '.prod-card');
        await settle(page);
        const p = `intermission ${label}: `;
        t.eq(`${p}kicker`, await textOf(page, '.prod-kicker'), 'INTERMISSION');
        t.eq(`${p}team names`, await textsOf(page, '.prod-team-name'), ['AURORA', 'VANTA']);
        t.eq(`${p}series score`, await textsOf(page, '.prod-score b'), ['1', '0']);
        t.eq(`${p}format`, await textOf(page, '.prod-score small'), 'BO3');
        t.eq(`${p}veto chips`, await countOf(page, '.prod-veto-chip'), 4);
        t.eq(`${p}no map name row`, await countOf(page, '.prod-mapname'), 0);
        t.eq(`${p}team logos`, await countOf(page, '.prod-team .team-logo img'), 2);
        expectImagesLoaded(t, p, await imageReport(page));
        t.eq(`${p}series dots: 1 won on team A`, await countOf(page, '.prod-team--right .prod-dots i.is-won'), 1);
        t.eq(`${p}won series dot is visible in team color`, await styleOf(page, '.prod-team--right .prod-dots i.is-won', 'background-color'), CT_RGB);
        await checkInViewport(t, page, ['.prod-card'], { prefix: p });
        await checkInside(
          t,
          page,
          [
            ['.prod-match', '.prod-card'],
            ['.prod-score', '.prod-card'],
            ['.prod-score small', '.prod-card'],
            ['.prod-veto', '.prod-card'],
          ],
          { prefix: p },
        );
        await checkNoDocumentOverflow(t, page, `${p}no document overflow`);

        if (label === '1080p') {
          await ctx.capture(page, { name: 'intermission-1080', format: 'png' });
        } else {
          await ctx.capture(page, { name: 'intermission-720', baseline: false, format: 'png' });
        }
        expectClean(t, `intermission ${label}`, s.diag);
        await s.close();
      }

      /* ---------------- /starting-soon ---------------- */
      for (const [width, height, label] of sizes) {
        const s = await ctx.open('/starting-soon?bg=1', width, height);
        const { page } = s;
        await waitSelector(page, '.prod-versus');
        await settle(page);
        const p = `starting-soon ${label}: `;
        t.eq(`${p}kicker`, await textOf(page, '.prod-kicker'), 'STARTING SOON');
        t.eq(`${p}team names`, await textsOf(page, '.prod-versus .prod-team-name'), ['AURORA', 'VANTA']);
        t.eq(`${p}vs label`, await textOf(page, '.prod-versus-vs'), 'VS');
        t.eq(`${p}map + format`, await textOf(page, '.prod-mapname'), 'BO3 · NUKE');
        t.eq(`${p}team logos`, await countOf(page, '.prod-versus .team-logo img'), 2);
        expectImagesLoaded(t, p, await imageReport(page));
        await checkInViewport(t, page, ['.prod-card'], { prefix: p });
        await checkInside(
          t,
          page,
          [
            ['.prod-versus', '.prod-card'],
            ['.prod-versus-team', '.prod-card'],
            ['.prod-mapname', '.prod-card'],
          ],
          { prefix: p },
        );
        await checkNoDocumentOverflow(t, page, `${p}no document overflow`);
        await checkTruncation(t, page, ['.prod-team-name', '.prod-mapname'], p);

        if (label === '720p') {
          await ctx.capture(page, { name: 'starting-soon-720', format: 'png' });
        } else {
          await ctx.capture(page, { name: 'starting-soon-1080', baseline: false, format: 'png' });
        }
        expectClean(t, `starting-soon ${label}`, s.diag);
        await s.close();
      }

      /* ---------------- /lower-third ---------------- */
      for (const [width, height, label] of sizes) {
        const s = await ctx.open('/lower-third?bg=1', width, height);
        const { page } = s;
        await waitSelector(page, '.prod-lower');
        await settle(page);
        const p = `lower-third ${label}: `;
        t.ok(`${p}third frame class`, (await classListOf(page, '.prod-frame')).includes('prod-frame--third'));
        t.eq(`${p}kicker`, await textOf(page, '.prod-lower-kicker'), 'BO3 · NUKE');
        t.eq(`${p}score line: teams`, await textsOf(page, '.prod-lower-line span'), ['AURORA', 'VANTA']);
        t.eq(`${p}score line: score`, await textOf(page, '.prod-lower-line b'), '2 : 0');
        t.eq(`${p}team colors on names`, [await styleOf(page, '.prod-lower-line span:nth-of-type(1)', 'color'), await styleOf(page, '.prod-lower-line span:nth-of-type(2)', 'color')], [CT_RGB, T_RGB]);
        await checkInViewport(t, page, ['.prod-lower'], { prefix: p });
        const box = (await boxesOf(page, ['.prod-lower'])).boxes['.prod-lower'];
        t.ok(
          `${p}anchored bottom-left with 72px margin`,
          box && Math.abs(box.left - 72) <= 2 && Math.abs(height - box.bottom - 72) <= 2,
          box ? `left=${box.left.toFixed(1)} bottomGap=${(height - box.bottom).toFixed(1)}` : 'missing box',
        );
        await checkNoDocumentOverflow(t, page, `${p}no document overflow`);
        await checkTruncation(t, page, ['.prod-lower-line', '.prod-lower-kicker'], p);

        if (label === '1080p') {
          await ctx.capture(page, { name: 'lower-third-1080', format: 'png' });
        } else {
          await ctx.capture(page, { name: 'lower-third-720', format: 'png' });
        }
        expectClean(t, `lower-third ${label}`, s.diag);
        await s.close();
      }

      /* ---------------- /radar ---------------- */
      for (const [width, height, label] of sizes) {
        const s = await ctx.open('/radar?bg=1', width, height);
        const { page } = s;
        await waitSelector(page, '.radar');
        await waitCount(page, '.radar-marker', 10);
        await settle(page);
        const p = `radar ${label}: `;
        t.eq(`${p}radar series badge`, await textOf(page, '.radar-series'), 'BO3');
        t.includes(`${p}radar map header`, await textOf(page, '.radar-map'), 'NUKE');
        t.eq(`${p}radar map number`, await textOf(page, '.radar-map em'), 'MAP 2');
        t.eq(`${p}radar footer legend`, await textsOf(page, '.radar-foot > span'), ['AUR CT', 'VAN T', 'A / B']);
        t.eq(`${p}alive markers = 10`, await countOf(page, '.radar-marker:not(.is-dead):not(.radar-marker--bomb)'), 10);
        t.eq(`${p}marker numbers`, await textsOf(page, '.radar-marker .marker-dot b'), ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
        t.eq(`${p}radar schematic fallback`, await countOf(page, '.radar-schematic'), 1);
        t.eq(`${p}no radar image without bundled art`, await countOf(page, '.radar-map-image'), 0);
        expectImagesLoaded(t, p, await imageReport(page), { allowEmpty: true });
        const snap = await checkInViewport(t, page, ['.prod-radar-wrap'], { prefix: p, tolerance: 0.25 });
        const wrap = snap.boxes['.prod-radar-wrap'];
        const expectedSide = label === '720p' ? 570 : 720;
        t.eq(
          `${p}radar wrap is 300x300 at zoom ${label === '720p' ? '1.9 (<=800px high)' : '2.4'} (${expectedSide}x${expectedSide})`,
          wrap ? [Math.round(wrap.width), Math.round(wrap.height)] : null,
          [expectedSide, expectedSide],
        );
        await checkNoDocumentOverflow(t, page, `${p}no document overflow`);

        if (label === '1080p') {
          await ctx.capture(page, { name: 'radar-1080', format: 'png' });
        } else {
          await ctx.capture(page, { name: 'radar-720', baseline: false, format: 'png' });
        }
        expectClean(t, `radar ${label}`, s.diag);
        await s.close();
      }

      /* Transparent production route (OBS mode, no bg=1). */
      const transparent = await ctx.open('/lower-third', 1280, 720);
      await waitSelector(transparent.page, '.prod-lower');
      await settle(transparent.page, 150);
      t.ok(
        'transparent /lower-third has no preview background class',
        !(await classListOf(transparent.page, '.prod-frame')).includes('prod-frame--bg'),
      );
      t.eq(
        'transparent /lower-third frame background is transparent',
        await styleOf(transparent.page, '.prod-frame', 'background-color'),
        'rgba(0, 0, 0, 0)',
      );
      expectClean(t, 'lower-third transparent', transparent.diag);
      await transparent.close();
    },
  },

  /* ---------------------------------------------------------------- */
  {
    id: 'control',
    title: 'Control room sanity: overrides, roster, OBS offline, live state (1080p baseline)',
    browser: true,
    async run(ctx) {
      const { t, server, fixtures, opts, baseUrl } = ctx;
      await ctx.resetServer();
      await server.postGsi(fixtures.nuke);
      await server.putMatch(CONTROL_OVERRIDES);
      await server.writeAssets(buildAssetBundle());
      const dataDirName = opts.dataDir.split(/[\\/]/).filter(Boolean).pop();

      const ready = async (page, label) => {
        await waitSelector(page, '.control-page');
        await waitContains(page, '.status-pill', 'Connected');
        await page.waitForFunction(
          () => document.body.innerText.includes('OBS control is disabled'),
          null,
          { timeout: 8000 },
        );
        await page.waitForFunction(
          () => document.querySelector('.control-section select')?.value === 'BO3',
          null,
          { timeout: 8000 },
        );
        await waitCount(page, '.observer-player', 10);
        await waitCount(page, '.roster-row', 10);
        await page.waitForFunction(
          () => document.body.innerText.includes('2 team(s), 10 player(s)'),
          null,
          { timeout: 8000 },
        );
        await settle(page, 250);
        t.ok(`${label}: page base URL is the harness server`, baseUrl.includes('127.0.0.1'));
      };

      const assertControl = async (page, label, width) => {
        const p = `${label}: `;
        t.eq(`${p}eyebrow`, await textOf(page, '.eyebrow'), 'ChudHUD · CS2 HUD control room');
        t.eq(`${p}heading`, await textOf(page, '.control-head h1'), 'Match control');
        t.ok(`${p}live connection pill`, (await classListOf(page, '.status-pill')).includes('status-pill--live'));

        t.eq(`${p}action buttons`, await textsOf(page, '.control-actions .btn'), [
          'Save overrides',
          'Clear',
          'Refresh overlays (Shift+R)',
          'Preview HUD',
          'Preview with identity',
        ]);
        t.eq(
          `${p}section headings`,
          await page.evaluate(() =>
            [...document.querySelectorAll('.control-section h2')].map((el) =>
              [...el.childNodes]
                .filter((node) => node.nodeType === Node.TEXT_NODE)
                .map((node) => node.textContent)
                .join('')
                .replace(/\s+/g, ' ')
                .trim(),
            ),
          ),
          [
            'Match',
            'Team A',
            'Team B',
            'Veto',
            'OBS scenes',
            'Individual observer',
            'Local assets',
            'Production overlays',
            'Live state',
            'Roster',
          ],
        );
        t.eq(`${p}OBS offline status`, await textOf(page, '.obs-status'), 'offline');
        t.ok(`${p}OBS offline status class`, (await classListOf(page, '.obs-status')).includes('obs-status--off'));
        const obsHint = await page.evaluate(() => {
          const section = [...document.querySelectorAll('.control-section')].find(
            (el) =>
              [...el.querySelector('h2')?.childNodes ?? []]
                .filter((node) => node.nodeType === Node.TEXT_NODE)
                .map((node) => node.textContent)
                .join('')
                .trim() === 'OBS scenes',
          );
          return section?.querySelector('.control-hint')?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
        });
        t.eq(`${p}OBS offline hint`, obsHint, 'OBS control is disabled (OBS_WS_URL=off).');

        t.eq(`${p}observer buttons = 10`, await countOf(page, '.observer-player'), 10);
        t.eq(`${p}observer focus highlight = 1`, await countOf(page, '.observer-player.is-focused'), 1);
        t.eq(
          `${p}observer focused button`,
          await page.evaluate(() => {
            const button = document.querySelector('.observer-player.is-focused');
            if (!button) return null;
            return {
              team: button.querySelector('em')?.textContent.trim() ?? null,
              name: [...button.childNodes]
                .filter((node) => node.nodeType === Node.TEXT_NODE)
                .map((node) => node.textContent)
                .join('')
                .trim(),
            };
          }),
          { team: 'A', name: 'player00' },
        );
        t.eq(`${p}observer dead markers = 0`, await countOf(page, '.observer-player.is-dead'), 0);
        t.eq(`${p}roster rows = 10`, await countOf(page, '.roster-row'), 10);

        t.eq(`${p}live state values`, await page.evaluate(() => {
          const dl = document.querySelector('.control-dl');
          const out = {};
          const dts = [...dl.querySelectorAll('dt')];
          const dds = [...dl.querySelectorAll('dd')];
          dts.forEach((dt, index) => {
            out[dt.textContent.trim()] = dds[index]?.textContent.trim();
          });
          return out;
        }), {
          Source: 'gsi',
          Map: 'Nuke',
          Score: '2 — 0',
          Round: '3/24',
          Clock: '1:37',
          Phase: 'live',
        });

        t.eq(`${p}overlay links`, await page.evaluate(() => [...document.querySelectorAll('.overlay-links a')].map((a) => a.getAttribute('href'))), [
          '/scoreboard?bg=1',
          '/intermission?bg=1',
          '/starting-soon?bg=1',
          '/lower-third?bg=1',
          '/radar?bg=1',
        ]);

        // Draft loaded from /api/match overrides.
        const fieldValue = (section, labelText) =>
          page.evaluate(
            ([title, label]) => {
              const sectionEl = [...document.querySelectorAll('.control-section')].find(
                (el) =>
                  [...el.querySelector('h2')?.childNodes ?? []]
                    .filter((node) => node.nodeType === Node.TEXT_NODE)
                    .map((node) => node.textContent)
                    .join('')
                    .trim() === title,
              );
              if (!sectionEl) return null;
              const labelEl = [...sectionEl.querySelectorAll('label')].find(
                (el) => el.textContent.trim().startsWith(label),
              );
              const input = labelEl?.querySelector('input, select');
              return input ? input.value : null;
            },
            [section, labelText],
          );
        t.eq(`${p}draft format`, await fieldValue('Match', 'Format'), 'BO3');
        t.eq(`${p}draft map number`, await fieldValue('Match', 'Map number'), '2');
        t.eq(`${p}draft left side`, await fieldValue('Match', 'Left side'), 'a');
        t.eq(`${p}draft event line`, await fieldValue('Match', 'Event line'), 'AURORA INVITATIONAL 2026');
        t.eq(`${p}draft stage`, await fieldValue('Match', 'Stage'), 'GRAND FINAL');
        t.eq(`${p}draft sponsor`, await fieldValue('Match', 'Sponsor'), 'CHUDHUD');
        t.eq(`${p}draft team A series wins`, await fieldValue('Team A', 'Series wins'), '1');
        t.eq(`${p}draft team B series wins`, await fieldValue('Team B', 'Series wins'), '0');
        t.eq(`${p}veto rows`, await countOf(page, '.veto-row'), 4);
        t.eq(`${p}veto maps`, await page.evaluate(() => [...document.querySelectorAll('.veto-row input')].map((input) => input.value)), [
          'de_ancient',
          'de_nuke',
          'de_mirage',
          'de_dust2',
        ]);
        t.eq(`${p}roster names`, await textsOf(page, '.roster-head b'), Array.from({ length: 10 }, (_, i) => `player${String(i).padStart(2, '0')}`));

        // Layout: no horizontal overflow; top-level blocks within viewport width.
        const layout = await page.evaluate(() => {
          const scroller = document.querySelector('.control-page');
          const rect = (sel) => {
            const el = document.querySelector(sel);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
          };
          return {
            innerWidth: window.innerWidth,
            scrollerClientWidth: scroller.clientWidth,
            scrollerScrollWidth: scroller.scrollWidth,
            scrollerScrollHeight: scroller.scrollHeight,
            scrollerClientHeight: scroller.clientHeight,
            head: rect('.control-head'),
            actions: rect('.control-actions'),
            columns: rect('.control-columns'),
            sections: [...document.querySelectorAll('.control-section')].map((el) => {
              const r = el.getBoundingClientRect();
              return {
                title: [...el.querySelector('h2')?.childNodes ?? []]
                  .filter((node) => node.nodeType === Node.TEXT_NODE)
                  .map((node) => node.textContent)
                  .join('')
                  .trim(),
                left: r.left,
                right: r.right,
              };
            }),
            docScrollWidth: document.documentElement.scrollWidth,
          };
        });
        t.ok(
          `${p}no horizontal overflow`,
          layout.scrollerScrollWidth <= layout.scrollerClientWidth + 1 && layout.docScrollWidth <= layout.innerWidth + 1,
          `scroller ${layout.scrollerScrollWidth}/${layout.scrollerClientWidth}, doc ${layout.docScrollWidth}/${layout.innerWidth}`,
        );
        for (const key of ['head', 'actions', 'columns']) {
          const box = layout[key];
          t.ok(
            `${p}.control-${key === 'columns' ? 'columns' : key} fits viewport width`,
            box && box.left >= -0.5 && box.right <= width + 0.5,
            box ? `left=${box.left.toFixed(1)} right=${box.right.toFixed(1)} width=${width}` : 'missing',
          );
        }
        const outside = layout.sections.filter((section) => section.left < -0.5 || section.right > width + 0.5);
        t.ok(`${p}all sections inside viewport width`, outside.length === 0, outside.map((s) => `${s.title}: ${s.left.toFixed(0)}..${s.right.toFixed(0)}`).join('; '));
        t.ok(
          `${p}page scrolls vertically (expected for the control room)`,
          layout.scrollerScrollHeight > layout.scrollerClientHeight,
          `scrollHeight=${layout.scrollerScrollHeight} clientHeight=${layout.scrollerClientHeight}`,
        );
      };

      const hd = await ctx.open('/control', 1920, 1080);
      await ready(hd.page, '1080p');
      await assertControl(hd.page, '1080p', 1920);

      const maskLocators = [hd.page.locator('.control-hint code').filter({ hasText: dataDirName })];
      const maskCount = await maskLocators[0].count();
      t.eq('1080p: temp-path code elements masked in baseline (manifest + assets dir)', maskCount, 2);
      await ctx.capture(hd.page, { name: 'control-1080', format: 'png', mask: maskLocators });

      // Full control room capture (expands the inner scroll container for the artifact).
      await hd.page.evaluate(() => {
        const el = document.querySelector('.control-page');
        if (el) {
          el.style.height = 'auto';
          el.style.overflow = 'visible';
        }
        document.documentElement.style.overflow = 'visible';
        document.body.style.overflow = 'visible';
      });
      await ctx.capture(hd.page, { name: 'control-full-1080', baseline: false, format: 'jpeg', quality: 85, fullPage: true });
      expectClean(t, 'control 1080p', hd.diag);
      await hd.close();

      const sd = await ctx.open('/control', 1280, 720);
      await ready(sd.page, '720p');
      await assertControl(sd.page, '720p', 1280);
      await ctx.capture(sd.page, { name: 'control-720', baseline: false, format: 'png' });
      expectClean(t, 'control 720p', sd.diag);
      await sd.close();
    },
  },
];
