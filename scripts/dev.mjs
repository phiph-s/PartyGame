// Starts the game server (watch mode) and the Vite dev server together.
import { spawn } from 'node:child_process';

const procs = [
  ['server', 'npm', ['run', 'dev', '-w', '@party/server']],
  ['client', 'npm', ['run', 'dev', '-w', '@party/client']],
].map(([name, cmd, args]) => {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const tag = name === 'server' ? '\x1b[36m[server]\x1b[0m ' : '\x1b[35m[client]\x1b[0m ';
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => process.stdout.write(d.toString().replace(/^(?=.)/gm, tag)));
  p.on('exit', (code) => { console.log(`${tag}exited (${code})`); shutdown(); });
  return p;
});
function shutdown() { for (const p of procs) p.kill(); process.exit(); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
