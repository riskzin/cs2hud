import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const LICENSE_FILE = /^(licen[cs]e|copying)(\.|$)/i;

async function findLicenseFile(packageDir) {
  if (!existsSync(packageDir)) return null;
  const entries = await readdir(packageDir, { withFileTypes: true });
  const match = entries.find(
    (entry) => entry.isFile() && LICENSE_FILE.test(entry.name),
  );
  return match ? path.join(packageDir, match.name) : null;
}

/** Stage project notices and a per-package inventory for bundled npm deps. */
export async function stageNotices(root, out) {
  const licensesOut = path.join(out, 'licenses');
  await mkdir(licensesOut, { recursive: true });
  await cp(path.join(root, 'LICENSE'), path.join(out, 'LICENSE'));
  await cp(
    path.join(root, 'THIRD_PARTY_NOTICES.md'),
    path.join(out, 'THIRD_PARTY_NOTICES.md'),
  );

  const lock = JSON.parse(
    await readFile(path.join(root, 'package-lock.json'), 'utf8'),
  );
  const packages = [];
  for (const [key, meta] of Object.entries(lock.packages ?? {})) {
    if (!key.startsWith('node_modules/') || !meta || meta.dev || meta.link) {
      continue;
    }
    if (!meta.version) continue;
    const marker = 'node_modules/';
    const name = key.slice(key.lastIndexOf(marker) + marker.length);
    const packageDir = path.join(root, key);
    const licenseFile = await findLicenseFile(packageDir);
    let stagedLicense = null;
    if (licenseFile) {
      const dirName = `${name.replace(/^@/, '').replace(/\//g, '-')}@${meta.version}`;
      const targetDir = path.join(licensesOut, 'npm', dirName);
      await mkdir(targetDir, { recursive: true });
      stagedLicense = path.join('node_modules', dirName, path.basename(licenseFile));
      await cp(licenseFile, path.join(licensesOut, stagedLicense));
      stagedLicense = `licenses/${stagedLicense.replace(/\\/g, '/')}`;
    }
    packages.push({
      name,
      version: meta.version,
      license: meta.license ?? null,
      licenseFile: stagedLicense,
    });
  }
  packages.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  await writeFile(
    path.join(licensesOut, 'npm-dependencies.json'),
    `${JSON.stringify({ packages }, null, 2)}\n`,
    'utf8',
  );
  return packages;
}
