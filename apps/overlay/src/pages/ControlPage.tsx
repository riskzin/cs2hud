import { useEffect, useMemo, useState } from 'react';
import type { MatchFormat } from '@chudhud/shared';
import { useHudState } from '@/hooks/useHudState';
import { formatClock } from '@/lib/format';

type TeamId = 'a' | 'b';
type Role = 'player' | 'coach' | 'observer';
type VetoAction = 'pick' | 'ban' | 'decider';

interface TeamOverride {
  name: string;
  shortName: string;
  color: string;
  logo: string;
  seriesScore: string;
}

interface PlayerOverride {
  realName: string;
  country: string;
  photo: string;
  cam: string;
  role: Role | '';
}

interface VetoStep {
  map: string;
  action: VetoAction;
  team: '' | TeamId;
}

interface Draft {
  format: MatchFormat;
  mapNumber: string;
  leftTeamId: TeamId;
  event: string;
  stage: string;
  sponsor: string;
  teams: Record<TeamId, TeamOverride>;
  veto: VetoStep[];
  players: Record<string, PlayerOverride>;
}

interface ObsStatus {
  configured: boolean;
  connected: boolean;
  url: string;
  scenes: string[];
  currentScene: string | null;
  error: string | null;
}

interface AssetsInfo {
  manifestFile: string;
  assetsDir: string;
  summary: { teams: number; players: number };
}

const EMPTY_TEAM: TeamOverride = {
  name: '',
  shortName: '',
  color: '',
  logo: '',
  seriesScore: '',
};

const EMPTY_PLAYER: PlayerOverride = {
  realName: '',
  country: '',
  photo: '',
  cam: '',
  role: '',
};

function emptyDraft(): Draft {
  return {
    format: 'BO1',
    mapNumber: '1',
    leftTeamId: 'a',
    event: '',
    stage: '',
    sponsor: '',
    teams: { a: { ...EMPTY_TEAM }, b: { ...EMPTY_TEAM } },
    veto: [],
    players: {},
  };
}

function asString(value: unknown): string {
  return value === undefined || value === null ? '' : String(value);
}

/** Cheap structural equality for small polled JSON snapshots. */
function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Parse a JSON response and turn non-2xx responses into readable errors. */
async function responseJson(response: Response): Promise<Record<string, any>> {
  let body: Record<string, any> | null = null;
  try {
    body = (await response.json()) as Record<string, any>;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const issues = Array.isArray(body?.issues)
      ? body.issues
          .map((issue: any) => `${issue.path?.join('.')}: ${issue.message}`)
          .join('; ')
      : '';
    throw new Error(
      issues || body?.error || `Request failed (HTTP ${response.status})`,
    );
  }
  return body ?? {};
}

function draftFromOverrides(match: Record<string, any> | undefined): Draft {
  const draft = emptyDraft();
  if (!match) return draft;

  if (match.format) draft.format = match.format;
  if (match.mapNumber) draft.mapNumber = String(match.mapNumber);
  if (match.leftTeamId) draft.leftTeamId = match.leftTeamId;
  draft.event = asString(match.event);
  draft.stage = asString(match.stage);
  draft.sponsor = asString(match.sponsor);

  for (const id of ['a', 'b'] as const) {
    const team = match.teams?.[id] ?? {};
    draft.teams[id] = {
      name: asString(team.name),
      shortName: asString(team.shortName),
      color: asString(team.color),
      logo: asString(team.logo),
      seriesScore: asString(team.seriesScore),
    };
  }

  draft.veto = (match.veto ?? []).map((step: any) => ({
    map: asString(step.map),
    action: step.action ?? 'ban',
    team: step.team ?? '',
  }));

  for (const [steamId, player] of Object.entries(
    (match.players ?? {}) as Record<string, any>,
  )) {
    draft.players[steamId] = {
      realName: asString(player.realName),
      country: asString(player.country),
      photo: asString(player.photo),
      cam: asString(player.cam),
      role: player.role ?? '',
    };
  }

  return draft;
}

function cleanDraft(draft: Draft): Record<string, unknown> {
  const out: Record<string, unknown> = {
    format: draft.format,
    mapNumber: Number(draft.mapNumber) || 1,
    leftTeamId: draft.leftTeamId,
  };
  if (draft.event.trim()) out.event = draft.event.trim();
  if (draft.stage.trim()) out.stage = draft.stage.trim();
  if (draft.sponsor.trim()) out.sponsor = draft.sponsor.trim();

  const teams: Record<string, unknown> = {};
  for (const id of ['a', 'b'] as const) {
    const team = draft.teams[id];
    const fields: Record<string, unknown> = {};
    if (team.name.trim()) fields.name = team.name.trim();
    if (team.shortName.trim()) fields.shortName = team.shortName.trim();
    if (team.color.trim()) fields.color = team.color.trim();
    if (team.logo.trim()) fields.logo = team.logo.trim();
    if (team.seriesScore.trim()) {
      fields.seriesScore = Number(team.seriesScore);
    }
    if (Object.keys(fields).length > 0) teams[id] = fields;
  }
  if (Object.keys(teams).length > 0) out.teams = teams;

  const veto = draft.veto
    .filter((step) => step.map.trim())
    .map((step) => ({
      map: step.map.trim(),
      action: step.action,
      ...(step.team ? { team: step.team } : {}),
    }));
  if (veto.length > 0) out.veto = veto;

  const players: Record<string, unknown> = {};
  for (const [steamId, player] of Object.entries(draft.players)) {
    const fields: Record<string, unknown> = {};
    if (player.realName.trim()) fields.realName = player.realName.trim();
    if (player.country.trim()) fields.country = player.country.trim().toUpperCase();
    if (player.photo.trim()) fields.photo = player.photo.trim();
    if (player.cam.trim()) fields.cam = player.cam.trim();
    if (player.role) fields.role = player.role;
    if (Object.keys(fields).length > 0) players[steamId] = fields;
  }
  if (Object.keys(players).length > 0) out.players = players;

  return out;
}

export function ControlPage() {
  const { state, source, connected } = useHudState();
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [obs, setObs] = useState<ObsStatus | null>(null);
  const [assetsInfo, setAssetsInfo] = useState<AssetsInfo | null>(null);

  useEffect(() => {
    let disposed = false;
    const load = async () => {
      try {
        const body = await responseJson(await fetch('/api/match'));
        if (!disposed) setDraft(draftFromOverrides(body.match));
      } catch (cause) {
        if (!disposed) {
          setError(
            cause instanceof Error
              ? `Could not load match overrides: ${cause.message}`
              : 'Could not load match overrides',
          );
        }
      }
    };
    void load();
    return () => {
      disposed = true;
    };
  }, []);

  // Poll OBS lightly; scene changes usually happen through this page anyway.
  useEffect(() => {
    let disposed = false;
    const load = async () => {
      try {
        const [production, assetsResponse] = await Promise.all([
          fetch('/api/production'),
          fetch('/api/assets'),
        ]);
        if (!production.ok || !assetsResponse.ok) return;
        const productionBody = await production.json();
        const assetsBody = await assetsResponse.json();
        if (disposed) return;
        const nextObs: ObsStatus | null = productionBody.obs ?? null;
        const nextAssets: AssetsInfo = {
          manifestFile: assetsBody.manifestFile,
          assetsDir: assetsBody.assetsDir,
          summary: assetsBody.summary,
        };
        // Only re-render when the polled data actually changed.
        setObs((previous) =>
          sameJson(previous, nextObs) ? previous : nextObs,
        );
        setAssetsInfo((previous) =>
          sameJson(previous, nextAssets) ? previous : nextAssets,
        );
      } catch {
        // Server restarting; the next tick retries.
      }
    };
    void load();
    const timer = window.setInterval(load, 4000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, []);

  const roster = useMemo(
    () =>
      state
        ? [
            ...state.teams.a.players.map((player) => ({ player, team: 'a' as const })),
            ...state.teams.b.players.map((player) => ({ player, team: 'b' as const })),
          ]
        : [],
    [state],
  );

  const rosterKey = roster.map(({ player }) => player.steamId).join('|');

  // Make sure every live player has an editable row without overwriting edits.
  // Keyed by the roster ids so packets that change scores or HP do not re-run it.
  useEffect(() => {
    const ids = rosterKey ? rosterKey.split('|') : [];
    if (ids.length === 0) return;
    setDraft((current) => {
      let players: Record<string, PlayerOverride> | null = null;
      for (const steamId of ids) {
        if (current.players[steamId]) continue;
        players ??= { ...current.players };
        players[steamId] = { ...EMPTY_PLAYER };
      }
      return players ? { ...current, players } : current;
    });
  }, [rosterKey]);

  const updateTeam = (id: TeamId, key: keyof TeamOverride, value: string) =>
    setDraft((current) => ({
      ...current,
      teams: {
        ...current.teams,
        [id]: { ...current.teams[id], [key]: value },
      },
    }));

  const updatePlayer = (
    steamId: string,
    key: keyof PlayerOverride,
    value: string,
  ) =>
    setDraft((current) => ({
      ...current,
      players: {
        ...current.players,
        [steamId]: {
          ...(current.players[steamId] ?? EMPTY_PLAYER),
          [key]: value,
        },
      },
    }));

  const updateVeto = (index: number, patch: Partial<VetoStep>) =>
    setDraft((current) => ({
      ...current,
      veto: current.veto.map((step, i) =>
        i === index ? { ...step, ...patch } : step,
      ),
    }));

  const save = async () => {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const body = await responseJson(
        await fetch('/api/match', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(cleanDraft(draft)),
        }),
      );
      setDraft(draftFromOverrides(body.match));
      setMessage('Saved. The overlay picked up the changes.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const clear = async () => {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const body = await responseJson(
        await fetch('/api/match', { method: 'DELETE' }),
      );
      setDraft(draftFromOverrides(body.match));
      setMessage('Overrides cleared; the overlay renders GSI again.');
    } catch (cause) {
      setError(
        cause instanceof Error
          ? `Could not clear overrides: ${cause.message}`
          : 'Could not clear overrides',
      );
    } finally {
      setSaving(false);
    }
  };

  const refreshOverlays = async () => {
    setError(null);
    try {
      const body = await responseJson(
        await fetch('/api/refresh', { method: 'POST' }),
      );
      setMessage(`Refresh sent to ${body.refreshed ?? 0} overlay(s).`);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? `Could not refresh overlays: ${cause.message}`
          : 'Could not refresh overlays',
      );
    }
  };

  const switchScene = async (scene: string) => {
    setError(null);
    try {
      const body = await responseJson(
        await fetch('/api/production/scene', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scene }),
        }),
      );
      setObs(body.obs ?? null);
      setMessage(`OBS scene: ${scene}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Scene switch failed');
    }
  };

  const focusObserver = async (steamId: string) => {
    setError(null);
    try {
      const body = await responseJson(
        await fetch('/api/observer/focus', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ steamId }),
        }),
      );
      const echo = String(body.output ?? '').split('\n')[0];
      setMessage(`Observer → ${body.player}${echo ? ` · ${echo}` : ''}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Focus failed');
    }
  };

  const stepObserver = async (direction: 'next' | 'prev') => {
    setError(null);
    try {
      await responseJson(
        await fetch('/api/observer/step', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ direction }),
        }),
      );
      setMessage(`Observer ${direction}`);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Observer step failed',
      );
    }
  };

  const reloadAssets = async () => {
    setError(null);
    try {
      const body = await responseJson(
        await fetch('/api/assets/reload', { method: 'POST' }),
      );
      setAssetsInfo({
        manifestFile: body.manifestFile,
        assetsDir: body.assetsDir ?? assetsInfo?.assetsDir ?? '',
        summary: body.summary,
      });
      setMessage(
        `Assets reloaded: ${body.summary.teams} team(s), ${body.summary.players} player(s).`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Reload failed');
    }
  };

  // Shift+R refreshes overlays; 1-9 switch to the matching OBS scene.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName);

      if (event.shiftKey && event.key.toLowerCase() === 'r') {
        if (typing) return;
        event.preventDefault();
        void refreshOverlays();
        return;
      }

      if (typing || event.ctrlKey || event.metaKey || event.altKey) return;

      const index = Number(event.key);
      if (!Number.isInteger(index) || index < 1 || index > 9) return;

      const scene = obs?.scenes[index - 1];
      if (!scene) return;
      event.preventDefault();
      void switchScene(scene);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [obs]);

  return (
    <main className="control-page">
      <header className="control-head">
        <div>
          <div className="eyebrow">ChudHUD · CS2 HUD control room</div>
          <h1>Match control</h1>
          <p>
            Identity, series and roster overrides applied on top of GSI. Empty
            fields fall back to the packet.
          </p>
        </div>
        <div
          className={`status-pill ${
            connected ? 'status-pill--live' : 'status-pill--offline'
          }`}
        >
          <i />
          {connected ? 'Connected' : 'Offline'}
        </div>
      </header>

      <div className="control-actions">
        <button className="btn btn--primary" onClick={save} disabled={saving}>
          {saving ? 'Saving…' : 'Save overrides'}
        </button>
        <button className="btn" onClick={clear} disabled={saving}>
          Clear
        </button>
        <button className="btn" onClick={refreshOverlays}>
          Refresh overlays (Shift+R)
        </button>
        <a className="btn" href="/hud?bg=1" target="_blank" rel="noreferrer">
          Preview HUD
        </a>
        <a
          className="btn"
          href="/hud?photos=manual&cams=1&logos=1&bg=1"
          target="_blank"
          rel="noreferrer"
        >
          Preview with identity
        </a>
        {message && <span className="control-note control-note--ok">{message}</span>}
        {error && <span className="control-note control-note--error">{error}</span>}
      </div>

      <section className="control-columns">
        <div className="control-stack">
          <section className="control-section panel">
            <h2>Match</h2>
            <div className="field-grid">
              <label>
                Format
                <select
                  value={draft.format}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      format: event.target.value as MatchFormat,
                    }))
                  }
                >
                  <option value="BO1">BO1</option>
                  <option value="BO3">BO3</option>
                  <option value="BO5">BO5</option>
                </select>
              </label>
              <label>
                Map number
                <input
                  type="number"
                  min={1}
                  max={9}
                  value={draft.mapNumber}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      mapNumber: event.target.value,
                    }))
                  }
                />
              </label>
              <label>
                Left side
                <select
                  value={draft.leftTeamId}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      leftTeamId: event.target.value as TeamId,
                    }))
                  }
                >
                  <option value="a">Team A</option>
                  <option value="b">Team B</option>
                </select>
              </label>
              <label>
                Event line
                <input
                  value={draft.event}
                  placeholder="IEM Cologne 2023 | Day 10"
                  maxLength={80}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      event: event.target.value,
                    }))
                  }
                />
              </label>
              <label>
                Stage
                <input
                  value={draft.stage}
                  placeholder="Grand Final"
                  maxLength={80}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      stage: event.target.value,
                    }))
                  }
                />
              </label>
              <label>
                Sponsor
                <input
                  value={draft.sponsor}
                  placeholder="Text or /assets URL"
                  maxLength={200}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      sponsor: event.target.value,
                    }))
                  }
                />
              </label>
            </div>
          </section>

          {(['a', 'b'] as const).map((id) => (
            <section key={id} className="control-section panel">
              <h2>Team {id.toUpperCase()}</h2>
              <div className="field-grid">
                <label>
                  Name
                  <input
                    value={draft.teams[id].name}
                    placeholder={state?.teams[id].name ?? ''}
                    onChange={(event) => updateTeam(id, 'name', event.target.value)}
                  />
                </label>
                <label>
                  Short name
                  <input
                    value={draft.teams[id].shortName}
                    placeholder={state?.teams[id].shortName ?? ''}
                    maxLength={5}
                    onChange={(event) =>
                      updateTeam(id, 'shortName', event.target.value)
                    }
                  />
                </label>
                <label>
                  Color
                  <input
                    value={draft.teams[id].color}
                    placeholder={`auto (${state?.teams[id].side ?? 'side'})`}
                    onChange={(event) => updateTeam(id, 'color', event.target.value)}
                  />
                </label>
                <label>
                  Logo URL
                  <input
                    value={draft.teams[id].logo}
                    placeholder="/assets/logo.png"
                    onChange={(event) => updateTeam(id, 'logo', event.target.value)}
                  />
                </label>
                <label>
                  Series wins
                  <input
                    type="number"
                    min={0}
                    max={9}
                    value={draft.teams[id].seriesScore}
                    onChange={(event) =>
                      updateTeam(id, 'seriesScore', event.target.value)
                    }
                  />
                </label>
              </div>
            </section>
          ))}

          <section className="control-section panel">
            <h2>Veto</h2>
            {draft.veto.length === 0 && (
              <p className="control-hint">No veto steps yet.</p>
            )}
            {draft.veto.map((step, index) => (
              <div key={index} className="veto-row">
                <input
                  value={step.map}
                  placeholder="de_mirage"
                  onChange={(event) => updateVeto(index, { map: event.target.value })}
                />
                <select
                  value={step.action}
                  onChange={(event) =>
                    updateVeto(index, { action: event.target.value as VetoAction })
                  }
                >
                  <option value="pick">Pick</option>
                  <option value="ban">Ban</option>
                  <option value="decider">Decider</option>
                </select>
                <select
                  value={step.team}
                  onChange={(event) =>
                    updateVeto(index, { team: event.target.value as '' | TeamId })
                  }
                >
                  <option value="">—</option>
                  <option value="a">A</option>
                  <option value="b">B</option>
                </select>
                <button
                  className="btn btn--small"
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      veto: current.veto.filter((_, i) => i !== index),
                    }))
                  }
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              className="btn btn--small"
              onClick={() =>
                setDraft((current) => ({
                  ...current,
                  veto: [...current.veto, { map: '', action: 'ban', team: '' }],
                }))
              }
            >
              Add veto step
            </button>
          </section>
        </div>

        <div className="control-stack">
          <section className="control-section panel">
            <h2>
              OBS scenes
              <span
                className={`obs-status ${
                  obs?.connected ? 'obs-status--on' : 'obs-status--off'
                }`}
              >
                <i />
                {obs?.connected ? 'connected' : 'offline'}
              </span>
            </h2>

            {obs === null ? (
              <p className="control-hint">Checking OBS…</p>
            ) : !obs.configured ? (
              <p className="control-hint">
                OBS control is disabled (<code>OBS_WS_URL=off</code>).
              </p>
            ) : !obs.connected ? (
              <p className="control-hint">
                No OBS WebSocket at <code>{obs.url}</code>. Enable it in OBS
                under Tools → WebSocket Server Settings, and set{' '}
                <code>OBS_WS_PASSWORD</code> if it requires auth.
                {obs.error ? ` (${obs.error})` : ''}
              </p>
            ) : (
              <>
                <p className="control-hint">
                  Program: <b>{obs.currentScene ?? '—'}</b>. Click a scene or
                  press <kbd>1</kbd>–<kbd>9</kbd>.
                </p>
                <div className="scene-grid">
                  {obs.scenes.map((scene, index) => (
                    <button
                      key={scene}
                      className={`btn btn--small scene-btn${
                        scene === obs.currentScene ? ' scene-btn--active' : ''
                      }`}
                      onClick={() => switchScene(scene)}
                    >
                      <em>{index + 1}</em>
                      {scene}
                    </button>
                  ))}
                </div>
              </>
            )}
          </section>

          <section className="control-section panel">
            <h2>Individual observer</h2>
            <p className="control-hint">
              Focus the game&apos;s observer via netcon. Launch CS2 with{' '}
              <code>-netconport 2020</code> (or set{' '}
              <code>CS2_CONSOLE_PORT</code>).
            </p>
            <div className="observer-controls">
              <button className="btn btn--small" onClick={() => stepObserver('prev')}>
                ◀ Previous
              </button>
              <button className="btn btn--small" onClick={() => stepObserver('next')}>
                Next ▶
              </button>
            </div>
            <div className="observer-list">
              {roster.map(({ player, team }) => (
                <button
                  key={player.steamId}
                  className={`btn btn--small observer-player${
                    state?.focusSteamId === player.steamId ? ' is-focused' : ''
                  }${player.alive ? '' : ' is-dead'}`}
                  onClick={() => focusObserver(player.steamId)}
                  title={`${team === 'a' ? 'Team A' : 'Team B'} · ${player.name}`}
                >
                  <em>{team === 'a' ? 'A' : 'B'}</em>
                  {player.name}
                </button>
              ))}
              {roster.length === 0 && (
                <span className="control-hint">No players in GSI yet.</span>
              )}
            </div>
          </section>

          <section className="control-section panel">
            <h2>Local assets</h2>
            <p className="control-hint">
              Manifest: <code>{assetsInfo?.manifestFile ?? 'loading…'}</code>
              <br />
              {assetsInfo
                ? `${assetsInfo.summary.teams} team(s), ${assetsInfo.summary.players} player(s). `
                : ''}
              Files live under <code>{assetsInfo?.assetsDir ?? 'apps/server/assets'}</code>;
              use paths like <code>players/xfl0ud.png</code> or full URLs.
              Control-plane values still win.
            </p>
            <button className="btn btn--small" onClick={reloadAssets}>
              Reload manifest
            </button>
          </section>

          <section className="control-section panel">
            <h2>Production overlays</h2>
            <div className="overlay-links">
              {[
                ['scoreboard', 'Scoreboard'],
                ['intermission', 'Intermission'],
                ['starting-soon', 'Starting soon'],
                ['lower-third', 'Lower third'],
                ['radar', 'Radar'],
              ].map(([route, label]) => (
                <a
                  key={route}
                  className="btn btn--small"
                  href={`/${route}?bg=1`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {label}
                </a>
              ))}
            </div>
          </section>

          <section className="control-section panel">
            <h2>Live state</h2>
            <dl className="control-dl">
              <dt>Source</dt>
              <dd>{source ?? '—'}</dd>
              <dt>Map</dt>
              <dd>{state?.match.mapDisplayName ?? '—'}</dd>
              <dt>Score</dt>
              <dd>
                {state
                  ? `${state.teams.a.score} — ${state.teams.b.score}`
                  : '—'}
              </dd>
              <dt>Round</dt>
              <dd>{state ? `${state.round}/${state.maxRounds}` : '—'}</dd>
              <dt>Clock</dt>
              <dd>{state ? formatClock(state.phaseEndsIn) : '—'}</dd>
              <dt>Phase</dt>
              <dd>{state?.phase ?? '—'}</dd>
            </dl>
          </section>

          <section className="control-section panel">
            <h2>Roster</h2>
            <p className="control-hint">
              Photos and cams need <code>photos=manual</code> / <code>cams=1</code>{' '}
              in the overlay URL.
            </p>
            {roster.length === 0 && (
              <p className="control-hint">No players in the current packet.</p>
            )}
            {roster.map(({ player, team }) => {
              const override = draft.players[player.steamId] ?? EMPTY_PLAYER;
              return (
                <div key={player.steamId} className="roster-row">
                  <div className="roster-head">
                    <span className={`roster-team roster-team--${team}`}>
                      {team.toUpperCase()}
                    </span>
                    <b>{player.name}</b>
                    <span>{player.steamId}</span>
                  </div>
                  <div className="field-grid">
                    <label>
                      Real name
                      <input
                        value={override.realName}
                        onChange={(event) =>
                          updatePlayer(player.steamId, 'realName', event.target.value)
                        }
                      />
                    </label>
                    <label>
                      Country
                      <input
                        value={override.country}
                        maxLength={2}
                        onChange={(event) =>
                          updatePlayer(player.steamId, 'country', event.target.value)
                        }
                      />
                    </label>
                    <label>
                      Photo URL
                      <input
                        value={override.photo}
                        placeholder="/assets/players/name.png"
                        onChange={(event) =>
                          updatePlayer(player.steamId, 'photo', event.target.value)
                        }
                      />
                    </label>
                    <label>
                      Cam URL
                      <input
                        value={override.cam}
                        placeholder="http://…/cam.jpg"
                        onChange={(event) =>
                          updatePlayer(player.steamId, 'cam', event.target.value)
                        }
                      />
                    </label>
                    <label>
                      Role
                      <select
                        value={override.role}
                        onChange={(event) =>
                          updatePlayer(player.steamId, 'role', event.target.value)
                        }
                      >
                        <option value="">Player</option>
                        <option value="coach">Coach</option>
                        <option value="observer">Observer</option>
                      </select>
                    </label>
                  </div>
                </div>
              );
            })}
          </section>
        </div>
      </section>
    </main>
  );
}
