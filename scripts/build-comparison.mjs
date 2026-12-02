import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync, mkdtempSync, rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';

const [compiler, vm, tovek, revision] = process.argv.slice(2);
if (!compiler || !vm || !tovek || !/^[0-9a-f]{40}$/.test(revision ?? '')) {
  throw Error('Usage: node scripts/build-comparison.mjs <luau-compile> <luau> <tovek> <Tovek commit SHA>');
}
const base = fileURLToPath(new URL('../', import.meta.url));
const dir = join(base, 'web/assets/comparison');
const flags = ['-O1', '-g2'];
const compilerRevision = '9d7748a4f324213a18cb8283fa2a77c330225fa0';
const engineRevision = '87def7ccc9340faa9e94a0e1998e3906ea616d3c';
const sha = b => createHash('sha256').update(b).digest('hex');
const run = (program, argv) => {
  const result = spawnSync(program, argv, {cwd: base, timeout: 15000});
  if (result.status !== 0) throw Error(`${program}: ${result.error ?? result.stderr.toString()}`);
  return result.stdout;
};
const samples = {};
for (const id of ['player-labels', 'optional-return']) {
  const input = 'web/assets/comparison/'+id+'.luau';
  const output = 'web/assets/comparison/'+id+'.luauc';
  const original = readFileSync(join(base, input), 'utf8');
  const bytes = run(resolve(compiler), ['--binary', ...flags, input]);
  writeFileSync(join(base, output), bytes);
  const luvex = run(process.execPath, ['dist/cli.js', 'decompile', output]).toString()
    .replace(/^-- \[\[ annonya\.github\.io \]\].*\r?\n/, '');
  const alternative = run(resolve(tovek), [output]).toString();
  const execute = source => {
    const temp = mkdtempSync(join(tmpdir(), 'luvex-page-sample-'));
    try {
      const path = join(temp, 'sample.luau');
      writeFileSync(path, source);
      return run(resolve(vm), [...flags, path]).toString();
    } finally { rmSync(temp, {recursive: true, force: true}); }
  };
  const expected = execute(original);
  const observations = { luvex: execute(luvex), tovek: execute(alternative) };
  const match = Object.values(observations).every(stdout => stdout === expected);
  samples[id] = {sha256: sha(bytes), original, luvex, tovek: alternative, expectedStdout: expected,
    observedStdout: observations, observation: match ? 'Both outputs match the original stdout' : 'An output differs from the original stdout'};
}
const report = {profile: 'O1 / g2', compilerRevision, engineRevision, tovekRevision: revision,
  compilerSha256: sha(readFileSync(compiler)), nativeVmSha256: sha(readFileSync(vm)), tovekBinarySha256: sha(readFileSync(tovek)),
  note: 'The same official bytecode was sent to both CLIs. Only the LUVEX timestamp header was removed. This is a demonstration, not a ranking or a performance benchmark.',
  samples};
writeFileSync(join(dir, 'samples.json'), JSON.stringify(report, null, 2)+'\n');
