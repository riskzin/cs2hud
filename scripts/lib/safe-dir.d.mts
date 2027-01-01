export function assertSafeOwnedDirectory(
  dir: string,
  options: { marker: string; protectedPaths?: string[] },
): string;

export function prepareOwnedDirectory(
  dir: string,
  options: {
    marker: string;
    markerContent?: string;
    protectedPaths?: string[];
  },
): string;
