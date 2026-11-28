// Bot run of every minigame against a fresh server: node scripts/minigames-all.ts [bots=3] [parallel=6] [ids...]
// Starts its own server (PARTY_SERVER_PORT, default 3099), runs scripts/minigame-test.ts per minigame
// (3 rounds, minigames only) in parallel rooms, then reports per game: END / not, and any server errors.
import { spawn } from 'node:child_process';
import { MINIGAMES } from '@party/shared/minigames/index.ts';

const [bots = '3', parallel = '6', ...only] = process.argv.slice(2);
const port = process.env.PARTY_SERVER_PORT ?? '3099';
const ids = only.length ? only : MINIGAMES.map((m) => m.info.id);
const env = { ...process.env, PARTY_SERVER_PORT: port };

let serverLog = '';
const server = spawn('node', ['packages/server/src/main.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
await new Promise((r) => setTimeout(r, 2500));

interface Result { id: string; ok: boolean; line: string; ms: number; errors: string[] }
const results: Result[] = [];
const queue = [...ids];

async function runOne(id: string): Promise<Result> {
  const t0 = Date.now();
  const before = serverLog.length;
  return new Promise((resolve) => {
    let out = '';
    const p = spawn('node', ['scripts/minigame-test.ts', id, bots], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('close', () => {
      const line = out.split('\n').find((l) => /^(END|TIMEOUT|ABORTED)/.test(l)) ?? out.trim().split('\n').slice(-3).join(' | ');
      // server errors that showed up while this game ran (rooms run in parallel, so this is a hint, not proof)
      const errors = serverLog.slice(before).split('\n').filter((l) => /error|exception|failed|TypeError|RangeError/i.test(l) && !/ECONNRESET/.test(l));
      resolve({ id, ok: line.startsWith('END'), line: line.slice(0, 140), ms: Date.now() - t0, errors });
    });
  });
}

await Promise.all(Array.from({ length: Number(parallel) }, async () => {
  while (queue.length) {
    const id = queue.shift()!;
    const r = await runOne(id);
    results.push(r);
    console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${id.padEnd(12)} ${(r.ms / 1000).toFixed(0).padStart(4)} s  ${r.ok ? '' : r.line}${r.errors.length ? `  (${r.errors.length} server error lines)` : ''}`);
  }
}));
server.kill();

const failed = results.filter((r) => !r.ok);
const allErrors = serverLog.split('\n').filter((l) => /error|exception|failed|TypeError|RangeError/i.test(l) && !/ECONNRESET/.test(l));
console.log(`\n${results.length - failed.length}/${results.length} minigames reached END`);
if (allErrors.length) console.log(`server error lines (${allErrors.length}):\n` + [...new Set(allErrors)].slice(0, 20).join('\n'));
process.exit(failed.length || allErrors.length ? 1 : 0);
