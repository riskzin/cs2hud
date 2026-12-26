import { readFile } from 'node:fs/promises';
import { z } from 'zod';

/**
 * Keyed HTTP triggers for Stream Deck / Bitfocus Companion / macros.
 *
 * `POST /api/trigger/:id` runs one of a small allowlist of control-plane
 * actions. Built-in triggers always exist; an optional JSON file
 * (`TRIGGERS_FILE`, default `apps/server/data/triggers.json`) can add or
 * override them:
 *
 *   {
 *     "triggers": {
 *       "scene-live": { "label": "OBS: Live", "action": "scene", "scene": "HUD Live" },
 *       "focus-n0va": { "label": "Focus n0va", "action": "observer-focus", "steamId": "76561198000000001" }
 *     }
 *   }
 */

export const triggerSchema = z
  .object({
    label: z.string().min(1).max(80).optional(),
    action: z.enum([
      'refresh',
      'scene',
      'item',
      'input-refresh',
      'observer-step',
      'observer-focus',
      'assets-reload',
      'gsi-install',
    ]),
    scene: z.string().min(1).max(200).optional(),
    sceneName: z.string().min(1).max(200).optional(),
    sourceName: z.string().min(1).max(200).optional(),
    enabled: z.boolean().optional(),
    inputName: z.string().min(1).max(200).optional(),
    direction: z.enum(['next', 'prev']).optional(),
    steamId: z.string().min(1).max(64).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.action === 'scene' && !value.scene) {
      ctx.addIssue({
        code: 'custom',
        path: ['scene'],
        message: 'scene is required for scene triggers',
      });
    }
    if (
      value.action === 'item' &&
      (!value.sceneName || !value.sourceName)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['sourceName'],
        message: 'sceneName and sourceName are required for item triggers',
      });
    }
    if (value.action === 'input-refresh' && !value.inputName) {
      ctx.addIssue({
        code: 'custom',
        path: ['inputName'],
        message: 'inputName is required for input-refresh triggers',
      });
    }
    if (
      value.action === 'observer-step' &&
      value.direction !== 'next' &&
      value.direction !== 'prev'
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['direction'],
        message: 'direction must be "next" or "prev" for observer-step triggers',
      });
    }
    if (value.action === 'observer-focus' && !value.steamId) {
      ctx.addIssue({
        code: 'custom',
        path: ['steamId'],
        message: 'steamId is required for observer-focus triggers',
      });
    }
  });

export const triggersFileSchema = z
  .object({
    triggers: z.record(
      z.string().regex(/^[A-Za-z0-9._-]{1,64}$/, 'invalid trigger id'),
      triggerSchema,
    ),
  })
  .strict();

export type TriggerDef = z.infer<typeof triggerSchema>;
export interface TriggerEntry extends TriggerDef {
  id: string;
  builtIn?: boolean;
}

export const DEFAULT_TRIGGERS: TriggerEntry[] = [
  { id: 'refresh', label: 'Refresh overlays', action: 'refresh', builtIn: true },
  {
    id: 'observer-next',
    label: 'Observer: next player',
    action: 'observer-step',
    direction: 'next',
    builtIn: true,
  },
  {
    id: 'observer-prev',
    label: 'Observer: previous player',
    action: 'observer-step',
    direction: 'prev',
    builtIn: true,
  },
  {
    id: 'assets-reload',
    label: 'Reload assets manifest',
    action: 'assets-reload',
    builtIn: true,
  },
];

/**
 * Load built-in triggers merged with the optional JSON file. A missing file
 * means "built-ins only"; malformed files throw so the API can report why.
 */
export async function loadTriggers(file: string): Promise<TriggerEntry[]> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return DEFAULT_TRIGGERS.map((trigger) => ({ ...trigger }));
    }
    throw error;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(`Triggers file is not valid JSON: ${file}`);
  }

  const parsed = triggersFileSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `Triggers file does not match the schema (${issue?.path.join('.') || 'root'}: ${issue?.message}): ${file}`,
    );
  }

  const merged = new Map<string, TriggerEntry>();
  for (const trigger of DEFAULT_TRIGGERS) {
    merged.set(trigger.id, { ...trigger });
  }
  for (const [id, definition] of Object.entries(parsed.data.triggers)) {
    merged.set(id, { ...definition, id });
  }
  return [...merged.values()];
}
