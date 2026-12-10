export type PhotoMode = 'off' | 'manual' | 'steam';

export interface IdentityOptions {
  photos: PhotoMode;
  /** Team logos auto-show when a team has one; `logos=0` hides them. */
  logos: boolean;
  /** Webcam feeds from `/api/match` (`players[id].cam`); `cams=1` enables. */
  cams: boolean;
  flags: boolean;
  realNames: boolean;
}

/**
 * `photos=manual` uses pictures supplied through the control plane.
 * `photos=steam` uses avatars synced from Steam profiles (cached server-side).
 * `photos=1` is accepted as an alias for manual.
 */
function readPhotoMode(value: string | null): PhotoMode {
  if (value === 'steam') return 'steam';
  if (value === 'manual' || value === '1' || value === 'true') {
    return 'manual';
  }
  return 'off';
}

export function photosEnabled(identity: IdentityOptions): boolean {
  return identity.photos !== 'off';
}

export function readIdentity(search: string): IdentityOptions {
  const params = new URLSearchParams(search);
  return {
    photos: readPhotoMode(params.get('photos')),
    logos: params.get('logos') !== '0',
    cams: params.get('cams') === '1',
    flags: params.get('flags') === '1',
    realNames: params.get('realnames') === '1',
  };
}
