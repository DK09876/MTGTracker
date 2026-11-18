/**
 * Reading a Forge simulation log (Forge's `sim` mode, see lib/forge.ts) into
 * games and numbers: who won, in which round, who knocked out whom and how,
 * when each commander landed and how often it died, damage dealt, lands
 * played, what each deck cast, and life totals round by round. Pure, so
 * tests can hand it a log.
 *
 * What the log says and doesn't (tested on Forge 2.0.16): every turn, land,
 * cast and ability with its targets, combat, damage, life change, a card
 * leaving the battlefield, discards, mulligans and the end. It never says
 * which cards were drawn. A permanent resolves without its id
 * ("Resolve Stack: Fire Lord Azula - Creature 4 / 4"), so a card's owner is
 * learned the first time its id shows up after it was cast. Forge's own
 * "Game Outcome: Turn N" counts half the real turns: rounds here come from
 * the turn lines.
 */

export interface ForgeDeckInfo {
  /** The deck's key in the log: the Name the .dck file gave it (D0, D1…). */
  key: string;
  commander: string;
  /** Front-face name -> type line, for telling permanents apart. */
  types: Record<string, string>;
}

export interface Knockout { deck: string; round: number; cause: 'life' | 'commander damage' | 'poison' | 'other'; by: string | null }

export interface ForgeTurn {
  /** Whose turn, and the round (the most turns any player has taken). */
  who: string;
  round: number;
  land: string | null;
  cast: string[];
  /** Damage to players this turn: from whom (deck key), to whom, how much. */
  hits: Array<{ from: string | null; to: string; n: number; card: string }>;
  /** Commanders that left the battlefield. */
  died: string[];
  out: string[];
}

export interface ForgeGame {
  first: string | null;
  winner: string | null;
  rounds: number;
  ms: number | null;
  draw: boolean;
  ko: Knockout[];
  /** Per deck: the round its commander first came down, times cast, times it died. */
  commander: Record<string, { first: number | null; casts: number; died: number }>;
  dmg: Record<string, number>;
  cmdDmg: Record<string, number>;
  /** Lands played by the end of round 4. */
  landsBy4: Record<string, number>;
  casts: Record<string, Record<string, number>>;
  /** Life at the start of each round, per deck. */
  life: Record<string, number[]>;
  turns: ForgeTurn[];
}

const PLAYER = /Ai\((\d+)\)-([A-Za-z0-9_]+)/;
const PERM = /\b(Artifact|Creature|Enchantment|Planeswalker|Battle|Land)\b/;

export function parseForgeLog(text: string, decks: ForgeDeckInfo[]): ForgeGame[] {
  const typeOf = (name: string) => { for (const d of decks) if (d.types[name]) return d.types[name]; return ''; };
  const cmdOf = new Map(decks.map((d) => [d.key, d.commander]));
  type Live = ForgeGame & { owner: Map<string, string>; pending: Map<string, string[]>; permPending: Map<string, string[]>; taken: Map<string, number>; lastHit: Map<string, string>; lifeNow: Map<string, number>; cur: ForgeTurn | null; started: boolean };
  const games: Live[] = [];
  let g: Live | null = null;
  const newGame = (): Live => {
    const fresh: Live = {
      first: null, winner: null, rounds: 0, ms: null, draw: false, ko: [], commander: {}, dmg: {}, cmdDmg: {}, landsBy4: {}, casts: {}, life: {}, turns: [],
      owner: new Map(), pending: new Map(), permPending: new Map(), taken: new Map(), lastHit: new Map(), lifeNow: new Map(), cur: null, started: false,
    };
    for (const d of decks) { fresh.commander[d.key] = { first: null, casts: 0, died: 0 }; fresh.dmg[d.key] = 0; fresh.cmdDmg[d.key] = 0; fresh.landsBy4[d.key] = 0; fresh.casts[d.key] = {}; fresh.life[d.key] = []; }
    games.push(fresh);
    return fresh;
  };
  const push = (m: Map<string, string[]>, k: string, v: string) => m.set(k, [...(m.get(k) ?? []), v]);
  const shift = (m: Map<string, string[]>, k: string) => { const a = m.get(k); if (!a?.length) return null; const v = a.shift()!; if (!a.length) m.delete(k); return v; };

  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    if (line.startsWith('Mulligan:')) {
      if (!g || g.started) g = newGame();
      const m = PLAYER.exec(line);
      if (m) g.lifeNow.set(m[2], g.lifeNow.get(m[2]) ?? 40);
      continue;
    }
    if (!g) continue;
    const G: Live = g;
    const round = () => Math.max(0, ...G.taken.values());
    if (line.startsWith('Turn: Turn')) {
      const who = PLAYER.exec(line)?.[2] ?? '';
      G.started = true;
      if (!G.first) G.first = who;
      G.taken.set(who, (G.taken.get(who) ?? 0) + 1);
      if (who === G.first) for (const d of decks) G.life[d.key].push(G.lifeNow.get(d.key) ?? 40);
      G.cur = { who, round: round(), land: null, cast: [], hits: [], died: [], out: [] };
      G.turns.push(G.cur);
      continue;
    }
    // Ids seen for the first time belong to the permanent cast last by that name.
    for (const [, nm, id] of line.matchAll(/([A-Z][^()[\]]*?) \((\d+)\)/g)) {
      const name = nm.split(': ').pop()!.trim();
      if (!G.owner.has(id) && G.permPending.has(name)) G.owner.set(id, shift(G.permPending, name)!);
    }
    const r = round();
    if (line.startsWith('Land:')) {
      const m = PLAYER.exec(line); const nm = /played (.+) \((\d+)\)/.exec(line);
      if (m && nm) {
        G.owner.set(nm[2], m[2]);
        if (r <= 4) G.landsBy4[m[2]] = (G.landsBy4[m[2]] ?? 0) + 1;
        if (G.cur) G.cur.land = nm[1];
      }
    } else if (line.startsWith('Add To Stack:') && line.includes(' cast ')) {
      const m = PLAYER.exec(line); const nm = / cast (.+?)(?: targeting \[.+\])?$/.exec(line);
      if (m && nm) {
        const deck = m[2], card = nm[1].trim();
        push(G.pending, card, deck);
        G.casts[deck] ??= {};
        G.casts[deck][card] = (G.casts[deck][card] ?? 0) + 1;
        if (card === cmdOf.get(deck) && G.commander[deck]) { G.commander[deck].casts += 1; G.commander[deck].first ??= r; }
        if (G.cur && G.cur.who === deck) G.cur.cast.push(card);
      }
    } else if (line.startsWith('Resolve Stack:')) {
      const m = /^Resolve Stack: (.+?) \((\d+)\)/.exec(line) ?? /^Resolve Stack: (.+)$/.exec(line);
      if (m) {
        const card = m[1].replace(/ - (Creature|Artifact|Enchantment|Planeswalker|Legendary|Battle).*$/, '').trim();
        const deck = shift(G.pending, card);
        if (deck) {
          if (m[2]) G.owner.set(m[2], deck);
          else if (PERM.test(typeOf(card)) || card === cmdOf.get(deck)) push(G.permPending, card, deck);
        }
      }
    } else if (line.startsWith('Zone Change:')) {
      const m = /: (.+) \((\d+)\) was put into (\w+) from Battlefield/.exec(line);
      if (m) {
        const deck = G.owner.get(m[2]);
        if (deck && m[1] === cmdOf.get(deck)) { G.commander[deck].died += 1; G.cur?.died.push(m[1]); }
      }
    } else if (line.startsWith('Damage:')) {
      const m = /^Damage: (.+?) \((\d+)\) deals (\d+) (combat |non-combat )?damage to Ai\(\d+\)-([A-Za-z0-9_]+)/.exec(line);
      if (m) {
        const from = G.owner.get(m[2]) ?? null, n = Number(m[3]), to = m[5];
        if (from && from !== to) {
          G.dmg[from] = (G.dmg[from] ?? 0) + n;
          G.lastHit.set(to, from);
          if (m[1] === cmdOf.get(from) && m[4] === 'combat ') G.cmdDmg[from] = (G.cmdDmg[from] ?? 0) + n;
        }
        G.cur?.hits.push({ from, to, n, card: m[1] });
      }
    } else if (line.startsWith('Life: Life:')) {
      const m = /Ai\(\d+\)-([A-Za-z0-9_]+) (-?\d+) > (-?\d+)/.exec(line);
      if (m) G.lifeNow.set(m[1], Number(m[3]));
    } else if (line.startsWith('Game Outcome:') && line.includes('has lost')) {
      const deck = PLAYER.exec(line)?.[2];
      if (deck) {
        const cause = /generals/.test(line) ? 'commander damage' : /life total/.test(line) ? 'life' : /poison/i.test(line) ? 'poison' : 'other';
        G.ko.push({ deck, round: r, cause, by: G.lastHit.get(deck) ?? null });
        G.cur?.out.push(deck);
      }
    } else if (line.startsWith('Game Outcome:') && line.includes('has won')) {
      G.winner = PLAYER.exec(line)?.[2] ?? null;
    } else if (line.startsWith('Game Result:')) {
      const ms = /in (\d+) ms/.exec(line);
      G.ms = ms ? Number(ms[1]) : null;
      G.draw = /Draw/i.test(line) && !/has won/.test(line);
      G.rounds = round();
    }
  }
  return games.filter((x) => x.started).map((x) => {
    const { owner: _o, pending: _p, permPending: _pp, taken: _t, lastHit: _l, lifeNow: _ln, cur: _c, started: _s, ...game } = x;
    void _o; void _p; void _pp; void _t; void _l; void _ln; void _c; void _s;
    return { ...game, rounds: game.rounds || Math.max(0, ...game.turns.map((t) => t.round)) };
  });
}

// --- the numbers ---------------------------------------------------------------------------

/** A 95% range for a share of n (Wilson). */
export function wilson(k: number, n: number): [number, number] {
  if (!n) return [0, 0];
  const z = 1.96, p = k / n, d = 1 + (z * z) / n, c = p + (z * z) / (2 * n);
  const s = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (c - s) / d), Math.min(1, (c + s) / d)];
}

export interface ForgeDeckStats {
  key: string;
  games: number;
  wins: number;
  range: [number, number];
  wentFirst: number;
  /** Round the commander first came down, on average, in games it did; and in how many. */
  commanderRound: number | null;
  commanderGames: number;
  commanderCasts: number;
  commanderDied: number;
  damage: number;
  commanderDamage: number;
  knockouts: number;
  /** Round it was knocked out, on average, in games it was. */
  outRound: number | null;
  /** Share of games with fewer than four lands played by round 4. */
  shortLands: number;
  topCast: Array<[string, number]>;
}

export function forgeStats(games: ForgeGame[], keys: string[]): { decks: ForgeDeckStats[]; kills: Array<{ out: string; by: string; n: number }> } {
  const n = games.length || 1;
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const decks = keys.map((key) => {
    const wins = games.filter((x) => x.winner === key).length;
    const firsts = games.map((x) => x.commander[key]?.first).filter((t): t is number => t !== null && t !== undefined);
    const outs = games.flatMap((x) => x.ko.filter((k) => k.deck === key).map((k) => k.round));
    const casts: Record<string, number> = {};
    for (const x of games) for (const [c, k] of Object.entries(x.casts[key] ?? {})) casts[c] = (casts[c] ?? 0) + k;
    return {
      key, games: games.length, wins, range: wilson(wins, games.length), wentFirst: games.filter((x) => x.first === key).length,
      commanderRound: avg(firsts), commanderGames: firsts.length,
      commanderCasts: games.reduce((s, x) => s + (x.commander[key]?.casts ?? 0), 0) / n,
      commanderDied: games.reduce((s, x) => s + (x.commander[key]?.died ?? 0), 0) / n,
      damage: games.reduce((s, x) => s + (x.dmg[key] ?? 0), 0) / n,
      commanderDamage: games.reduce((s, x) => s + (x.cmdDmg[key] ?? 0), 0) / n,
      knockouts: games.reduce((s, x) => s + x.ko.filter((k) => k.by === key).length, 0),
      outRound: avg(outs),
      shortLands: games.filter((x) => (x.landsBy4[key] ?? 0) < 4).length / n,
      topCast: Object.entries(casts).sort((a, b) => b[1] - a[1]).slice(0, 10),
    };
  });
  const kills = new Map<string, number>();
  for (const x of games) for (const k of x.ko) if (k.by) kills.set(`${k.deck}>${k.by}`, (kills.get(`${k.deck}>${k.by}`) ?? 0) + 1);
  return { decks, kills: [...kills.entries()].map(([k, v]) => { const [out, by] = k.split('>'); return { out, by, n: v }; }) };
}
