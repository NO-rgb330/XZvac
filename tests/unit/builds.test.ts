import { describe, expect, it } from 'vitest';
import {
  BUILD_SETTING,
  SAVED_BUILDS,
  activeVersion,
  bundledVersion,
  findBuild,
  normalizeVersion,
  resolveActiveVersion,
  savedBuildList,
} from '../../src/shell/builds';

describe('saved builds', () => {
  it('includes the saved v1.0.2, v1.0.6, v1.0.8, v1.0.15, v1.0.16 and v1.1.0 builds', () => {
    const versions = SAVED_BUILDS.map((b) => b.version);
    expect(versions).toContain('1.0.2');
    expect(versions).toContain('1.0.6');
    expect(versions).toContain('1.0.8');
    expect(versions).toContain('1.0.15');
    expect(versions).toContain('1.0.16');
    expect(versions).toContain('1.1.0');
    expect(versions).toContain(bundledVersion());
    expect(bundledVersion()).toBe('1.1.0');
    expect(findBuild('v1.0.2')?.commit).toBe('75518bd');
    expect(findBuild('1.0.6')?.label).toBe('v1.0.6');
    expect(findBuild('1.0.8')?.label).toBe('v1.0.8');
    expect(findBuild('1.0.15')?.label).toBe('v1.0.15');
    expect(findBuild('1.0.16')?.label).toBe('v1.0.16');
    expect(findBuild('1.1.0')?.label).toBe('v1.1.0');
    expect(savedBuildList()).toContain('v1.0.2');
    expect(savedBuildList()).toContain('v1.0.6');
    expect(savedBuildList()).toContain('v1.0.8');
    expect(savedBuildList()).toContain('v1.0.15');
    expect(savedBuildList()).toContain('v1.0.16');
    expect(savedBuildList()).toContain('v1.1.0');
  });

  it('normalises versions and rejects malformed input', () => {
    expect(normalizeVersion('v1.0.2')).toBe('1.0.2');
    expect(normalizeVersion(' 1.0.6 ')).toBe('1.0.6');
    expect(normalizeVersion('V02.3.04')).toBe('2.3.4');
    expect(normalizeVersion('v1.0')).toBeNull();
    expect(normalizeVersion('1.0.2.3')).toBeNull();
    expect(normalizeVersion('latest')).toBeNull();
    expect(normalizeVersion('')).toBeNull();
    expect(findBuild('v9.9.9')).toBeUndefined();
  });

  it('resolves the active build from settings and falls back to the bundled version', () => {
    expect(resolveActiveVersion('1.0.2', '1.0.15')).toBe('1.0.2');
    expect(resolveActiveVersion('v1.0.15', '1.0.15')).toBe('1.0.15');
    expect(resolveActiveVersion('9.9.9', '1.0.15')).toBe('1.0.15');
    expect(resolveActiveVersion(undefined, '1.0.15')).toBe('1.0.15');
    const vfs = {
      settings: { [BUILD_SETTING]: '1.0.2' } as Record<string, unknown>,
      getSetting<T>(key: string, fallback: T): T {
        return (this.settings[key] as T | undefined) ?? fallback;
      },
    };
    expect(activeVersion(vfs)).toBe('1.0.2');
    vfs.settings[BUILD_SETTING] = '0.0.0';
    expect(activeVersion(vfs)).toBe(bundledVersion());
  });
});
