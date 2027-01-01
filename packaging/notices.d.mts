export function stageNotices(
  root: string,
  out: string,
): Promise<
  Array<{
    name: string;
    version: string;
    license: string | null;
    licenseFile: string | null;
  }>
>;
