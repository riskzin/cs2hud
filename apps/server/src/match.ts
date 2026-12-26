import { z } from 'zod';
import type { HudState } from '@chudhud/shared';
import { isSafeAssetUrl } from './assets';

/*
 * Control-plane overrides.
 *
 * GSI stays the live source for scores, rounds, and players; these values are
 * the operator's authoritative identity and series metadata and win over the
 * packet where present. Overrides are keyed by team a/b (the sticky sides) and
 * by SteamID for roster details.
 */

const assetUrlSchema = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => isSafeAssetUrl(value), {
    message:
      'expected an http(s) URL, data:image base64 URI or safe local asset path',
  });

export const teamOverrideSchema = z
  .object({
    name: z.string().min(1).max(40).optional(),
    shortName: z.string().min(1).max(5).optional(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, 'expected #rrggbb')
      .optional(),
    logo: assetUrlSchema.optional(),
    seriesScore: z.number().int().min(0).max(9).optional(),
  })
  .strict();

export const playerOverrideSchema = z
  .object({
    realName: z.string().min(1).max(64).optional(),
    country: z.string().length(2).optional(),
    photo: assetUrlSchema.optional(),
    cam: assetUrlSchema.optional(),
    role: z.enum(['player', 'coach', 'observer']).optional(),
  })
  .strict();

const playerOverridesSchema = z
  .record(z.string(), playerOverrideSchema)
  .refine((players) => Object.keys(players).length <= 64, {
    message: 'too many player overrides (max 64)',
  });

export const vetoStepSchema = z
  .object({
    map: z.string().min(1),
    action: z.enum(['pick', 'ban', 'decider']),
    team: z.enum(['a', 'b']).optional(),
  })
  .strict();

export const matchOverridesSchema = z
  .object({
    format: z.enum(['BO1', 'BO3', 'BO5']).optional(),
    mapNumber: z.number().int().min(1).max(9).optional(),
    leftTeamId: z.enum(['a', 'b']).optional(),
    event: z.string().min(1).max(80).optional(),
    stage: z.string().min(1).max(80).optional(),
    sponsor: z.string().min(1).max(200).optional(),
    veto: z.array(vetoStepSchema).max(9).optional(),
    teams: z
      .object({
        a: teamOverrideSchema.optional(),
        b: teamOverrideSchema.optional(),
      })
      .strict()
      .optional(),
    players: playerOverridesSchema.optional(),
  })
  .strict();

export type MatchOverrides = z.infer<typeof matchOverridesSchema>;
export type PlayerOverride = z.infer<typeof playerOverrideSchema>;
export type TeamOverride = z.infer<typeof teamOverrideSchema>;

function isHiddenRole(role: string | undefined): boolean {
  return role === 'coach' || role === 'observer';
}

/** Apply control-plane values on top of a normalized snapshot. */
export function applyMatchOverrides(
  state: HudState,
  overrides: MatchOverrides,
): HudState {
  if (Object.keys(overrides).length === 0) return state;

  const next = structuredClone(state);

  for (const id of ['a', 'b'] as const) {
    const override = overrides.teams?.[id];
    if (!override) continue;

    const team = next.teams[id];
    if (override.name !== undefined) team.name = override.name;
    if (override.shortName !== undefined) team.shortName = override.shortName;
    if (override.color !== undefined) team.color = override.color;
    if (override.logo !== undefined) team.logo = override.logo;
    if (override.seriesScore !== undefined) {
      team.seriesScore = override.seriesScore;
    }
  }

  if (overrides.format !== undefined) next.match.format = overrides.format;
  if (overrides.mapNumber !== undefined) {
    next.match.mapNumber = overrides.mapNumber;
  }
  if (overrides.leftTeamId !== undefined) {
    next.match.leftTeamId = overrides.leftTeamId;
  }
  if (overrides.event !== undefined) next.match.event = overrides.event;
  if (overrides.stage !== undefined) next.match.stage = overrides.stage;
  if (overrides.sponsor !== undefined) next.match.sponsor = overrides.sponsor;
  if (overrides.veto !== undefined) next.match.veto = overrides.veto;

  if (overrides.players) {
    for (const team of [next.teams.a, next.teams.b]) {
      for (const player of team.players) {
        const override = overrides.players[player.steamId];
        if (!override) continue;
        if (override.realName !== undefined) {
          player.realName = override.realName;
        }
        if (override.country !== undefined) player.country = override.country;
        if (override.photo !== undefined) player.photo = override.photo;
        if (override.cam !== undefined) player.cam = override.cam;
      }

      team.players = team.players.filter(
        (player) => !isHiddenRole(overrides.players?.[player.steamId]?.role),
      );
      team.money = team.players.reduce((sum, p) => sum + (p.money ?? 0), 0);
      team.equipValue = team.players.reduce(
        (sum, p) => sum + (p.equipValue ?? 0),
        0,
      );
      team.alive = team.players.filter((p) => p.alive).length;
    }
  }

  return next;
}

/** Shallow merge with deeper treatment for teams and the roster map. */
export function mergeMatchOverrides(
  current: MatchOverrides,
  patch: MatchOverrides,
): MatchOverrides {
  const teamsA = { ...current.teams?.a, ...patch.teams?.a };
  const teamsB = { ...current.teams?.b, ...patch.teams?.b };
  const players: Record<string, PlayerOverride> = {};
  const ids = new Set([
    ...Object.keys(current.players ?? {}),
    ...Object.keys(patch.players ?? {}),
  ]);
  for (const id of ids) {
    players[id] = { ...current.players?.[id], ...patch.players?.[id] };
  }

  const merged: MatchOverrides = { ...current, ...patch };

  const teams: NonNullable<MatchOverrides['teams']> = {};
  if (Object.keys(teamsA).length > 0) teams.a = teamsA;
  if (Object.keys(teamsB).length > 0) teams.b = teamsB;
  if (teams.a || teams.b) merged.teams = teams;
  else delete merged.teams;

  if (ids.size > 0) merged.players = players;
  else delete merged.players;

  return merged;
}
