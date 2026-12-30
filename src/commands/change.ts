import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import {
  BUILD_SETTING,
  SAVED_BUILDS,
  activeVersion,
  findBuild,
  normalizeVersion,
  savedBuildList,
} from '../shell/builds';

function buildLines(current: string): string {
  return SAVED_BUILDS.map((b) => {
    const mark = b.version === current ? '*' : ' ';
    const commit = b.commit ? ` (${b.commit})` : '';
    return ` ${mark} ${b.label.padEnd(7)} ${b.date}${commit}  ${b.notes}`;
  }).join('\n');
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const [what, rawVersion, ...extra] = ctx.args.rest;
    const current = activeVersion(ctx.vfs);

    if (what === undefined) {
      ctx.out(`Active build: v${current}\nSaved builds:\n${buildLines(current)}\nUse: change version vx.x.x\n`);
      return 0;
    }
    if (what.toLowerCase() !== 'version') {
      throw new CliError(`Unknown change setting '${what}'. Use: change version vx.x.x`);
    }
    if (rawVersion === undefined) {
      ctx.out(`Active build: v${current}\nSaved builds:\n${buildLines(current)}\nUse: change version vx.x.x\n`);
      return 0;
    }
    if (extra.length) throw new CliError('Use: change version vx.x.x');

    const version = normalizeVersion(rawVersion);
    if (!version) {
      throw new CliError(`'${rawVersion}' is not a version. Use vX.Y.Z, like v${current}.`);
    }
    const build = findBuild(version);
    if (!build) {
      throw new CliError(`v${version} is not a saved build. Saved builds: ${savedBuildList()}.`);
    }
    if (version === current) {
      ctx.out(`Version is already ${build.label} (saved build).\n`);
      return 0;
    }
    await ctx.vfs.setSetting(BUILD_SETTING, version);
    ctx.out(`Version changed to ${build.label} (saved build).\n`);
    return 0;
  },
};
