/**
 * Running Forge on this computer: finding Java and the unpacked Forge
 * release, and playing one table of decks (lib/forge.ts on the server, and
 * scripts/forge-runner.mts on a computer the owner keeps on, both use it).
 * No database here, so the runner can load it on its own.
 *
 * Where it looks: MTG_FORGE_DIR (else data/forge under the app) for Forge,
 * MTG_JAVA (else Homebrew's openjdk, else `java`) for Java 17 or newer, and
 * MTG_FORGE_MEMORY for Java's heap (default 4096m; 2048m suits a Pi with
 * 4-8 GB, for one-on-one and three-player tables).
 *
 * Forge seats the decks in the order given and its first player isn't
 * random enough (a test pod sat the same deck first 16 games in 20), so a
 * table is played as one batch per deck, the order rotated each time.
 */

import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseForgeLog, type ForgeDeckInfo, type ForgeGame } from './forge-log';

export interface LocalForge { ready: boolean; why?: string; java?: string; jar?: string }

export const forgeHome = () => process.env.MTG_FORGE_DIR || join(process.cwd(), 'data', 'forge');
const JAVAS = () => [process.env.MTG_JAVA, '/opt/homebrew/opt/openjdk@21/bin/java', '/opt/homebrew/opt/openjdk@17/bin/java', '/usr/lib/jvm/default-java/bin/java', 'java'].filter((x): x is string => !!x);

let cachedJava: { at: number; java: string | null } | null = null;
function findJava(): string | null {
  if (cachedJava && Date.now() - cachedJava.at < 60_000) return cachedJava.java;
  let found: string | null = null;
  for (const j of JAVAS()) {
    if (j !== 'java' && !existsSync(j)) continue;
    const r = spawnSync(j, ['-version'], { encoding: 'utf8', timeout: 8000 });
    const v = /version "(\d+)/.exec(`${r.stderr}${r.stdout}`);
    if (r.status === 0 && v && Number(v[1]) >= 17) { found = j; break; }
  }
  cachedJava = { at: Date.now(), java: found };
  return found;
}

/** Whether Forge can run on this computer, and if not, why. */
export function localForge(): LocalForge {
  const dir = forgeHome();
  if (!existsSync(dir)) return { ready: false, why: `Forge isn’t on this computer. Unpack a Forge release into ${dir} (or set MTG_FORGE_DIR).` };
  const jar = readdirSync(dir).find((f) => /^forge-gui-desktop-.*-jar-with-dependencies\.jar$/.test(f));
  if (!jar) return { ready: false, why: `No forge-gui-desktop jar in ${dir}.` };
  const java = findJava();
  if (!java) return { ready: false, why: 'Forge needs Java 17 or newer: install it (for example `brew install openjdk@21`, or `apt install openjdk-17-jre-headless` on a Pi) or set MTG_JAVA.' };
  return { ready: true, java, jar: join(dir, jar) };
}

/** One deck of a table, ready for Forge: its key (D0…), its .dck text, and what the log reader needs. */
export interface TableDeck { key: string; dck: string; info: ForgeDeckInfo }

/**
 * Play a table here: each deck goes first in turn (one batch per deck), and
 * every game is read from Forge's log. `progress` hears each game as it ends.
 */
export async function playTable(decks: TableDeck[], games: number, progress: (done: number, total: number) => void = () => {}): Promise<ForgeGame[]> {
  const forge = localForge();
  if (!forge.ready) throw new Error(forge.why ?? 'Forge isn’t set up.');
  const dir = join(tmpdir(), 'mtg-forge', randomUUID());
  mkdirSync(dir, { recursive: true });
  try {
    for (const d of decks) writeFileSync(join(dir, `${d.key}.dck`), d.dck);
    const batches = decks.length > 1 ? decks.length : 1;
    const per = Math.ceil(games / batches);
    let done = 0;
    const all: ForgeGame[] = [];
    progress(0, games);
    for (let b = 0; b < batches && done < games; b++) {
      const n = Math.min(per, games - done);
      const order = [...decks.slice(b), ...decks.slice(0, b)].map((d) => `${d.key}.dck`);
      const text = await runForge(forge, dir, order, n, (k) => progress(done + k, games));
      all.push(...parseForgeLog(text, decks.map((d) => d.info)));
      done += n;
    }
    return all;
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* left for the system's own clean-up */ }
  }
}

function runForge(forge: LocalForge, dir: string, files: string[], games: number, onGame: (k: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const heap = /^\d+[mg]$/i.test(process.env.MTG_FORGE_MEMORY ?? '') ? process.env.MTG_FORGE_MEMORY! : '4096m';
    const args = [`-Xmx${heap}`, '-Dio.netty.tryReflectionSetAccessible=true', '-Dfile.encoding=UTF-8', '-Djava.awt.headless=true', '-jar', forge.jar!,
      'sim', '-D', dir, '-d', ...files, '-f', 'commander', '-n', String(games), '-c', '240'];
    const child = spawn(forge.java!, args, { cwd: forgeHome(), stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: string[] = [];
    let finished = 0;
    let tail = '';
    const limit = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Forge took too long and was stopped.')); }, (games * 90 + 90) * 1000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      chunks.push(d);
      const lines = (tail + d).split('\n');
      tail = lines.pop() ?? '';
      for (const l of lines) if (l.startsWith('Game Result:')) onGame(++finished);
    });
    child.stderr.on('data', () => { /* Forge's warnings; the log is on stdout */ });
    child.on('error', (e) => { clearTimeout(limit); reject(e); });
    child.on('close', (code) => {
      clearTimeout(limit);
      if (!finished && code !== 0) reject(new Error(`Forge stopped (exit ${code}) before finishing a game.`));
      else resolve(chunks.join(''));
    });
  });
}
