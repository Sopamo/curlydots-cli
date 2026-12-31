import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as os from 'node:os';
import path from 'node:path';

import { PLATFORM_PACKAGE_TARGETS } from '../../../scripts/distribution/targets.mjs';

const CLI_ROOT = path.resolve(import.meta.dir, '../../..');
let moduleNonce = 0;
type StagePlatformMetadata = {
  version: string;
  packages: Array<{
    name: string;
    tarballPath: string;
  }>;
};

async function loadStagePlatformPackagesModule() {
  moduleNonce += 1;
  return import(`../../../scripts/distribution/stage-platform-packages.mjs?test=${moduleNonce}`);
}

async function loadReleaseCheckModule() {
  moduleNonce += 1;
  return import(`../../../scripts/distribution/release-check.mjs?test=${moduleNonce}`);
}

function run(command: string, args: string[]) {
  const result = spawnSync(command, args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(
      `Command failed: ${command} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`,
    );
  }
}

async function createArtifact(
  target: (typeof PLATFORM_PACKAGE_TARGETS)[number],
  artifactPath: string,
  tempDir: string,
) {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const binaryDir = path.join(tempDir, target.targetTriple);
  const binaryPath = path.join(binaryDir, target.binaryName);
  mkdirSync(binaryDir, { recursive: true });
  writeFileSync(binaryPath, `binary-${target.targetTriple}`);

  if (artifactPath.endsWith('.tar.gz')) {
    run('tar', ['-czf', artifactPath, '-C', binaryDir, target.binaryName]);
    return;
  }

  if (artifactPath.endsWith('.zip')) {
    run('zip', ['-j', artifactPath, binaryPath]);
    return;
  }

  throw new Error(`Unexpected artifact extension: ${artifactPath}`);
}

describe('distribution/stage-platform-packages', () => {
  it('builds platform package manifests with os/cpu constraints', async () => {
    const { buildPlatformPackageManifest } = await loadStagePlatformPackagesModule();
    const manifest = buildPlatformPackageManifest(
      {
        description: 'CurlyDots CLI',
        repository: { type: 'git', url: 'https://github.com/curlydotshq/curlydots-cli' },
      },
      PLATFORM_PACKAGE_TARGETS[0],
      '1.2.3',
    );

    expect(manifest.name).toBe('@curlydots/cli-linux-x64');
    expect(manifest.version).toBe('1.2.3');
    expect(manifest.os).toEqual(['linux']);
    expect(manifest.cpu).toEqual(['x64']);
    expect(manifest.publishConfig?.access).toBe('public');
  });

  it('stages five platform tarballs with a single native binary each', async () => {
    const { existsSync, mkdirSync, mkdtempSync, rmSync } = await import('node:fs');
    const { readTgzEntries, readTgzPackageJson } = await loadReleaseCheckModule();
    const { stagePlatformPackages } = await loadStagePlatformPackagesModule();
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'curlydots-stage-platform-test-'));

    try {
      const artifactsDir = path.join(tempDir, 'artifacts');
      const outputDir = path.join(tempDir, 'npm');
      const stagingDir = path.join(tempDir, 'staging');
      mkdirSync(artifactsDir, { recursive: true });

      for (const target of PLATFORM_PACKAGE_TARGETS) {
        await createArtifact(target, path.join(artifactsDir, target.artifact), tempDir);
      }

      const metadata = stagePlatformPackages({
        version: '9.9.9',
        artifactsDir,
        outputDir,
        packageRoot: CLI_ROOT,
        stagingDir,
      }) as StagePlatformMetadata;

      expect(metadata.version).toBe('9.9.9');
      expect(metadata.packages).toHaveLength(5);

      for (const entry of metadata.packages) {
        expect(existsSync(entry.tarballPath)).toBe(true);
      }

      const linuxX64 = metadata.packages.find((entry) => entry.name === '@curlydots/cli-linux-x64');
      expect(linuxX64).toBeDefined();
      if (!linuxX64) {
        throw new Error('Expected linux-x64 package in metadata');
      }

      const linuxManifest = readTgzPackageJson(linuxX64.tarballPath);
      const linuxEntries = readTgzEntries(linuxX64.tarballPath);
      expect(linuxManifest.name).toBe('@curlydots/cli-linux-x64');
      expect(linuxManifest.os).toEqual(['linux']);
      expect(linuxManifest.cpu).toEqual(['x64']);
      expect(linuxEntries).toContain('package/bin/curlydots');
      expect(linuxEntries).toContain('package/LICENSE');
      expect(linuxManifest.license).toBe('MIT');

      const windowsX64 = metadata.packages.find(
        (entry) => entry.name === '@curlydots/cli-win32-x64',
      );
      expect(windowsX64).toBeDefined();
      if (!windowsX64) {
        throw new Error('Expected win32-x64 package in metadata');
      }

      const windowsEntries = readTgzEntries(windowsX64.tarballPath);
      expect(windowsEntries).toContain('package/bin/curlydots.exe');
      const repeated = stagePlatformPackages({
        version: '9.9.9',
        artifactsDir,
        outputDir,
        packageRoot: CLI_ROOT,
        stagingDir,
      }) as StagePlatformMetadata;
      expect(repeated.packages.map((entry) => entry.tarballPath)).toEqual(
        metadata.packages.map((entry) => entry.tarballPath),
      );
      const firstRepeatedPackage = repeated.packages[0];
      if (!firstRepeatedPackage) {
        throw new Error('Expected a staged platform package after rerunning');
      }
      expect(readTgzPackageJson(firstRepeatedPackage.tarballPath).version).toBe('9.9.9');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }, 30_000);
});
