/**
 * A Forge runner: plays the app's real-game tables on this computer, for an
 * app that runs somewhere without Forge (the Pi). Keep it running on a
 * computer that stays on, such as a MacBook on the same tailnet.
 *
 *   MTG_URL=https://mtg.<tailnet>.ts.net MTG_FORGE_TOKEN=<the server's token> \
 *     npx jiti scripts/forge-runner.mts [--name "DK's MacBook"]
 *
 * It needs Forge and Java here (lib/forge-run.ts: MTG_FORGE_DIR, MTG_JAVA,
 * MTG_FORGE_MEMORY). It says hello every 30 seconds, asks for a table every
 * 5 when idle, plays one at a time, and reports each game as it ends. Stop it
 * with Ctrl-C; a table it was playing fails on the server after a while.
 */

import { hostname } from 'node:os';

import { localForge, playTable, type TableDeck } from '../lib/forge-run';

const base = (process.env.MTG_URL ?? '').replace(/\/$/, '');
const token = process.env.MTG_FORGE_TOKEN ?? '';
const nameAt = process.argv.indexOf('--name');
const name = nameAt > 0 ? process.argv[nameAt + 1] : hostname().replace(/\.local$/, '');

if (!base || !token) {
  console.error('Set MTG_URL (the app, e.g. https://mtg.<tailnet>.ts.net) and MTG_FORGE_TOKEN (the same as the server\'s).');
  process.exit(1);
}
const here = localForge();
if (!here.ready) {
  console.error(`Forge can't run here: ${here.why}`);
  process.exit(1);
}

async function call<T>(body: object): Promise<T> {
  const r = await fetch(`${base}/api/forge/runner`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ name, ...body }) });
  if (!r.ok) throw new Error(`${r.status} ${(await r.json().catch(() => ({}))).error ?? r.statusText}`);
  return r.json() as Promise<T>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastHello = 0;
let busy = false;

console.log(`Forge runner "${name}" for ${base}, Forge at ${here.jar}`);
for (;;) {
  try {
    if (Date.now() - lastHello > 30_000) { await call({ action: 'hello', info: { forge: here.jar } }); lastHello = Date.now(); }
    if (!busy) {
      const { table } = await call<{ table: { id: string; games: number; decks: TableDeck[] } | null }>({ action: 'claim' });
      if (table) {
        busy = true;
        console.log(`Playing ${table.games} games, ${table.decks.length} decks (${table.id})`);
        try {
          const games = await playTable(table.decks, table.games, (done) => { void call({ action: 'progress', id: table.id, done }).catch(() => {}); });
          await call({ action: 'result', id: table.id, games });
          console.log(`Done: ${games.length} games sent`);
        } catch (e) {
          const error = e instanceof Error ? e.message : String(e);
          console.error(`Failed: ${error}`);
          await call({ action: 'result', id: table.id, error }).catch(() => {});
        } finally { busy = false; }
        continue;
      }
    }
  } catch (e) {
    console.error(`Can't reach the app: ${e instanceof Error ? e.message : e}`);
  }
  await sleep(5000);
}
