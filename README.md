# MTG Tracker

Search Magic cards and keep them in lists. Runs on a Raspberry Pi on your own
network, alongside [LifeOS](https://github.com/DK09876/LifeOS).

Card data comes from [Scryfall](https://scryfall.com) and combos from
[Commander Spellbook](https://commanderspellbook.com). The text of a
plain-English search goes to Gemini to be planned — only if you give it an
API key — as does a deck's card list and brief when you ask the model to tag
it. There is no account.

## What it does

**Search** takes whatever you type. Card names are suggested as you type, and
picking one goes straight to that card. Scryfall's own syntax — `t:goblin c:r`,
`set:mh3 r:mythic`, `o:"draw a card" cmc<=2` — runs as written. Anything else
is plain English:

- *green ramp spells for Omnath*
- *cheap green ramp that isn't a land*
- *enchantments that work well for Fire Lord Azula*
- *a card under 5 cmc for azula that helps me draw cards*
- *combo cards for vivi*, *what goes infinite with Doubling Season*,
  *two card infinite mana combos in izzet*
- *best commanders for a goblin deck*, *new red cards from this year*
- a card name spelled wrong

A model reads the request and plans the search; the server runs it. The
model only ever plans: every card and combo you see came back from Scryfall
or Commander Spellbook, so a model that misremembers a card can give
you a bad search but never a card that doesn't exist.

The *All matching cards* view shows 175 cards at a time, with *Load more*
for the next page in the same order.

**Name a commander and the answer comes in two tabs:**

| Tab | Shows | Order |
|---|---|---|
| *All matching cards* | everything that fits the search in its colours and legal in Commander, from Scryfall | the sort menu; newest first by default |
| *Combos* | Commander Spellbook's combos for it | most popular |

Without a commander there is just the one view the search was for.

**If a name could mean several commanders** — "omnath" is six — it asks
which, rather than guessing, and carries on with your pick.

**Refine with a follow-up** — *only instants*, *under $3*, *for Atraxa
instead*. The model changes what you asked and keeps the rest, and the chain
shows above the box.

The query that ran is shown and editable, and a collapsed *How this search
ran* lists every step — each query in plain English and as written, and how
many results it found. See [how a search is read](#how-a-search-is-read).

**Profiles** keep people's lists apart, as LifeOS's do. A new browser asks
who is using it, and anyone can add themselves from there or from the switcher
in the header. It is separation, not a login: anyone on the tailnet can pick
any profile.

**Building a deck** happens on its page:

- **Add cards** opens a window that starts on the newest cards in the
  commander's colours, and takes plain English (*ramp that fetches lands*), Scryfall syntax or a card
  name, always for the deck's commander. Each card has *Add* and *Maybe*.
- **Main, maybeboard and sideboard.** Only the main board and the commander
  count towards 100.
- **Grouped views**: visual stacks or a compact text list, grouped by type,
  mana value, your tags or role, sorted by name, mana value or price. A card
  with several tags or roles is listed under each.
- **Tags** are your own categories for a deck - *Sac outlets*, *Token
  makers*, *Win conditions* - and a card can carry several. Open any card to
  see its tags, put one on or take it off, or make a new one. The *Tags* tab
  manages them, and can have the model do the work in two steps you control:
  1. **Suggest tags.** Write what the deck should do, if you like; the model
     reads the commander and every card and suggests tags, each with a test
     for what belongs and example cards. Keep, edit or drop each one, or ask
     again with instructions (*split removal by what it hits*).
  2. **Tag the cards.** The model goes through the deck in batches, weighing
     every kept tag against each card's full text and saying why for each one
     it applies, then checks the tags across the whole deck for cards missed
     or wrongly included. **Free mode** reads about 50 cards per request and
     checks every tag in one pass - three requests for a Commander deck.
     (**Smart mode**, 12 cards and 4 tags a request, is off for now.)
  Tags you put on or took off by hand are never changed by the model, and a
  suggestion you dropped is not suggested again. A card is tagged by its
  oracle id, so changing its printing keeps its tags.

### The model's free requests

Tagging runs on Gemini's free tier, which gives **each model 20 requests a
day** (assumed until Gemini says otherwise), reset at midnight Pacific -
including requests refused because the model was busy. The Tags tab shows
what is left and what a run will cost. Gemini cannot be asked how many are
left, so the app counts what it sends and believes a refusal over its count.

**Which model: Settings (the gear in the header).** One choice for the
whole app - rules answers, deck tagging and search - kept on the server.
Each model shows whether the server has its provider's key, today's
requests, and whether it answered last time; **Test** asks it something
tiny. If the chosen model refuses or runs out, Gemini 3.5 Flash-Lite
answers instead (and search falls back to Gemini's own translator).

| Provider | Key | Free plan |
|---|---|---|
| Groq | `GROQ_API_KEY` | 1,000 requests a day per model, but 8,000 tokens a minute - about one rules question a minute |
| Google Gemini | `GEMINI_API_KEY` | about 20 requests a day per model; Flash often refuses on the free tier |
| Mistral | `MISTRAL_API_KEY` | $10 of credits a month; the key needs the free plan activated in the Mistral console first |

**The default is GPT-OSS 120B on Groq.** On 2026-09-30 GPT-OSS and Qwen 3.8
(both on Groq) were asked seven rules questions with known answers, each
with and without the rule table in `lib/rules/anchors.ts`:

| | Without the table | With it | Time a question |
|---|---|---|---|
| GPT-OSS 120B | 6 / 7 | 6 / 7 | 3-9 s |
| Qwen 3.8 27B | 5 / 7 (wrong on "can't be countered") | 6 / 7 | 2-36 s |
| Gemini 3.5 Flash-Lite (earlier runs) | - | Kratos wrong, the others right | 20-60 s |

All of them got Kratos + Blade of Selves wrong (7 experience counters: they
said 1, or 3 with the table), each marking it "certain". GPT-OSS was as
right as anything free and the fastest, with fifty times Flash-Lite's
daily requests. The table still helps the weaker models, so it stays on.

**Tagging used Gemini 3.5 Flash-Lite alone** before models could be chosen. The Flash models (3.8 down to
3.5) read decks a little more closely, but on 2026-09-25 they refused nearly
every request for hours while Flash-Lite answered the same ones in seconds.
They are commented out in `lib/quota.ts`; `GEMINI_TAG_MODELS` sets the list
(ids, best first, comma-separated) without a code change. **Smart mode** is
shown but off for now, since it needs about three times the requests.

Suggesting and tagging run as a **job on the server**, one request per
step. The Tags tab shows it as it goes - progress, requests spent, and an
activity log of every answer and refusal - with a **Stop** button that also
cuts off a request in flight; what was applied before a stop stays. A busy
model is not waited on: the job ends with a message to try again. It keeps
going with the page closed, and if the server restarts mid-job it shows as
interrupted.
- **Printing and finish**: open a card to pick any of its printings, and
  foil, non-foil or etched - priced accordingly.
- **Edit as text** opens the deck in Moxfield's export format and saves it
  back exactly; sideboard and maybeboard keep their own sections.
- **Deck health**: warnings (not 100 cards, off-colour cards, duplicates,
  bans, Game Changers), the mana curve, each colour's share of the costs
  against the lands that make it, role counts - ramp, card advantage,
  removal, board wipes, tutors - against common guidelines, and how often
  an opening hand has 2-4 lands. Roles come from Scryfall's tags, looked up
  once per card and saved.
- **Bracket**: the lowest official bracket the list can be - from Game
  Changers, mass land denial and two-card combos, as classified by Commander
  Spellbook - with the reasons, cautions for what depends on play (early
  combos, chained extra turns), and Spellbook's own label beside it.
- **Geek stats** (folded away): mulligan odds, land drops by turn, casting
  each colour's hungriest spell on curve, drawing each role in time, mana and
  money breakdowns, and an odds calculator - exact hypergeometric numbers.
- **Suggestions**: the combos the deck has, the cards that would complete
  more (grouped, cheapest legal paper printing, one click to add), and cut
  candidates - the least-played cards in roles over their guideline.

**Decks** are lists with a commander. Pick the commander from a search that
shows each card's art and type line; the deck counts towards 100 with the
commander included. **Import** a decklist from Moxfield, Archidekt, Arena or
MTGO when making a deck or into an existing one:

```
1x Kratos, God of War (SLD) 2207
1x Lightning Bolt (PF19) 1 *F*
33x Mountain (ACR) 107
```

Each line keeps its exact printing (set and collector number), falling back
to the card's name when Scryfall does not know that printing. The commander
comes from a *Commander* section, or else the first card if it can be one.
Sideboards and maybeboards are left out, and any line that cannot be found
is listed so it can be fixed. Foil markers are read but not yet kept.

**Lists** are whatever you need them to be: a trade binder, a wishlist.
A card can sit in several at once, with its own count in each, and the search
results tell you which lists already hold a card so you don't add it twice.

**Adding a card stores its whole Scryfall record** — art, oracle text, set,
rarity, prices, legality. Browsing a list never touches the network, so it
keeps working when Scryfall is down or you're offline, and the card you added
doesn't silently change underneath you.

**Filtering a list** takes a useful subset of the same syntax, run locally:

| | |
|---|---|
| `t:` `type:` | type line contains |
| `o:` `text:` | oracle text contains |
| `c:` `id:` | colours — `c:rg` means contains both, `c:m` multicolour, `c:c` colourless |
| `cmc:` `mv:` | mana value, with `<` `>` `<=` `>=` `=` |
| `usd:` | price, same comparisons |
| `pow:` `tou:` | power and toughness |
| `r:` `set:` `a:` `kw:` | rarity, set, artist, keyword |
| `-` | exclude — `-t:land` |

A bare word searches the name. Terms combine with AND. Anything it doesn't
understand is reported rather than quietly ignored, since a filter that
silently drops cards you own is worse than one that admits defeat.

### Collection

The **Collection** tab keeps every card a profile owns - printing, finish,
how many - in **boxes and binders** (or Unsorted), the way Mythic Tools does.

- **Add** by name (pick the printing in hand, foil or not, how many, which
  box), **scan** with the camera, or **import** a CSV from ManaBox, Moxfield,
  Deckbox or TCGplayer, or a plain list. ManaBox binders become boxes. A
  line whose set and number turn out to be a different card is added by name
  and flagged, not imported as the wrong card. **Export** as CSV.
- **Decks take copies out of the collection.** A copy is in one place: a box,
  or the deck that pulled it. A deck's **Collection** tab shows each card as
  in the deck, in a box (Pull), held by another deck (Take it from there),
  to buy (with the cost to finish), or a proxy; *Pull all* fills the deck
  from the boxes, and there are lists of what to fetch from which box and
  what to buy. Any printing satisfies a deck, the one it lists first.
- **Nothing owned gets lost.** Cutting a card, lowering its count, moving it
  to the maybeboard, changing the commander, pasting over the list or
  deleting the deck puts the copies it no longer needs back in the box they
  came from.
- Search results show **✓ Own 2** on cards you have.

**Scanning** (Collection → Scan): hold a card in the guide and the phone
reads it - on the phone, with Tesseract, no model requests. It reads two
strips: the name bar, and the bottom-left small print where cards since 2015
print the collector number and set code ("263/281 U · C21 • EN"). With both,
the exact printing is found and shown with ✓; with only a name, the card is
matched by name and you pick the printing. A card is never proposed unless
the name read agrees with it - OCR misreads a digit into another real card
often enough - and a name-only match waits for two readings in a row. Pick
foil, how many and which box, and Add; each add can be undone. A photo from
the library works too, read as the card or as a card-shaped middle of it.

Measured on 16 cards across frames (Alpha to 2025, a Mystical Archive, a
double-faced card): 12 of 16 identified from a camera-sized crop, 8 of those
to the exact printing; 11 of 16 from a loose photo of the card on a table;
none misidentified. Old frames without a set code are the weak spot.

### Rules

The **Rules** tab answers rules questions - "how does Blade of Selves
interact with Kratos?", "do dies triggers happen when Blasphemous Act wipes
the board?" - from the sources that decide them, and shows its working:

- **Cards** named in the question are found without a model, against every
  card name Scryfall knows; a word that could be several ("kratos") is asked
  about first, with pictures. The game's own words ("clone", "stop") are only
  a card when written with a capital.
- **Evidence**, each with an id the answer cites:
  - each card's **Oracle text** and **official rulings** (Wizards, via Scryfall),
  - the **Comprehensive Rules** - the current text from magic.wizards.com,
    fetched weekly and searched on the server, with glossary entries and the
    rules they point to; a keyword's rules only when it is in play (myriad,
    not Partner), and the legend rule when a legendary creature is copied,
  - **MTG Wiki** pages (mtg.wiki, the active wiki) for keyword abilities -
    read as pages, since the wiki asks tools to keep off its API; its text
    is CC BY-NC-SA and is credited and linked.
- **One model request** answers from that evidence alone: a verdict, the
  steps, how sure (certain / likely / unsure), and numbered citations. A
  citation to anything it was not given is dropped, and nothing is
  "certain" without one.
- **How it was worked out** is part of every answer: what was checked, the
  rules edition, and each cited source quoted with a link to it - the rule
  in the hyperlinked Comprehensive Rules (yawgatog.com, anchored to the
  rule), the card's rulings on Scryfall, the wiki page.
- Follow-ups keep the conversation's cards. Every conversation is kept
  (Recent, the last 50); ★ Save keeps one for good, and it can be renamed.
  Answers are stored, so opening one again costs nothing.

On phones the sections are a tab bar along the bottom (Search, Rules, Decks,
Lists, Collection); wider screens keep them in the header.

### History: saved and recent

Search and Rules each keep a **history panel** - a column beside the page on
wide screens, a **History** button that opens a sheet on a phone - which stays
there while a search or conversation is open:

- **＋ New search / New question** starts fresh; the one on screen stays in
  the history.
- **★ Saved** is kept until you delete it; **Recent** keeps the newest 50,
  grouped by day. **⋯** on an entry saves, renames, unsaves or deletes it.
- **One thread is one entry**: a search and its refinements, a conversation
  and its follow-ups.
- **Opening one costs no model request.** A search keeps how it was read -
  the Scryfall query, the commander, the order, the tab and pages loaded -
  and runs that straight on Scryfall, so it shows today's cards and prices.
  A conversation shows its stored answers.

The search on screen is also kept on each device, where it was scrolled to
included, so a reload or iOS restarting the app lands exactly where it was.

### AI usage

Settings lists every Claude request for the last 7 to 90 days: when, who,
what it was for (the search typed, the rules question, the deck, and which
step), the model, its tokens and its cost - with requests declined by Claude
or blocked by a daily cap marked. Filter by person and by feature. Free models
are not listed, and reopening history never appears, since it makes no
request.

## On a phone

Open the app in Safari on an iPhone (with Tailscale connected), tap **Share →
Add to Home Screen**, and it installs as an app called **MTG**: full screen,
its own icon, clear of the notch and home bar. If the server cannot be
reached - Tailscale off, no signal - it shows a page saying so with **Try
again**, not Safari's error. Only that page is kept offline; decks and search
always come fresh. The home-screen app keeps its own storage, so it asks
*Who's using this?* once.

Adding cards is built to survive a phone:
- **A tap only counts if it began on the button it ends on.** Closing the
  keyboard resizes the page, and a window centred in it jumps; on 2026-09-26
  that sent 13 cards meant for one list into two decks, each tap landing a row
  or two up. The keyboard now closes when a search runs and when a window
  opens, and a click that lands on a row the finger never pressed is dropped.
- **"Add to list" opens at the bottom of the screen, with the list used last
  first** as one large button, and every row says whether it is a deck and
  whose.
- **Every add from search can be undone** from the message that says where it
  went.

Form fields are 16px on touch screens (iOS zooms into anything smaller and
stays zoomed), and taps do not wait for a double-tap zoom.

## Running it

```bash
npm install
npm run dev          # http://localhost:3000
```

| Variable | Default | |
|---|---|---|
| `MTG_DB_PATH` | `./data/mtg.db` | where the SQLite file lives |
| `MTG_BASE_PATH` | *(none)* | subpath to serve under, e.g. `/mtg` |
| `GEMINI_API_KEY` | *(none)* | turns on plain-English search; without it, text is searched as a card name |
| `GROQ_API_KEY` | *(none)* | Groq's models (GPT-OSS, Qwen) in Settings; GPT-OSS is the default when this is set |
| `MISTRAL_API_KEY` | *(none)* | Mistral's models in Settings |
| `GEMINI_MODEL` | `gemini-flash-lite-latest` | which model translates |
| `GEMINI_TAG_MODELS` | 3.8, 3.7, 3.6, 3.5 Flash | the ladder of models that suggest and apply deck tags, best first, comma-separated; each thinks at `high`. Leave out aliases such as `gemini-flash-latest`, which share another model's allowance |

Put these in `.env` next to `package.json`; `next start` reads it.

```bash
npm run build && npm start
npm test
```

## On the Pi

Runs under systemd on port 3001, bound to localhost:

```bash
npx next build
sudo systemctl restart mtg
```

It has its own hostname on the tailnet, `https://mtg.<tailnet>.ts.net`, from
a second Tailscale node on the same Pi — `tailscaled-mtg.service`, with its
own state directory and socket, in userspace networking mode — which serves
it:

```bash
sudo tailscale --socket=/run/tailscale-mtg.sock serve --bg 3001
```

Reachable from any device signed into the tailnet and from nowhere else. To
let a friend in without giving them the rest of the tailnet, share the `mtg`
machine with them from the Tailscale admin console.

Profiles can also be managed on the Pi:

```bash
node scripts/profile.cjs list
node scripts/profile.cjs add kevin "Kevin"
node scripts/profile.cjs rename kevin "Kev"
```

**Why a second node.** The Pi's main node already serves LifeOS, and a node
has one hostname. The alternatives were worse: a subpath (`/mtg`) is
compiled into the client bundle, and Tailscale's `--set-path` strips the
prefix while the build expects it, so both produce 404s that read like a
broken app; a separate port (`:8443`) works but is not a name anyone
remembers; Tailscale services need a tagged node, which changes ownership
and ACLs on a machine already serving something else.

**Real games in Forge (optional).** A deck's Playtest tab can play it against
the owner's other decks in [Forge](https://github.com/Card-Forge/forge)
(open source, GPL-3.0), which the app runs as a separate program and never
links. Forge needs Java 17 or newer and an unpacked Forge release, on one of
two computers:

- **A computer you keep on (the usual way).** The app on the Pi hands each
  table to a runner on, say, your MacBook, over the tailnet, and shows which
  one is playing. Set the same secret on both, then start the runner:

  ```bash
  # on the Pi: in the service's environment
  MTG_FORGE_TOKEN=<a long random string>
  # on the Mac (Forge unpacked in data/forge, Java from `brew install openjdk@21`)
  MTG_URL=https://mtg.<tailnet>.ts.net MTG_FORGE_TOKEN=<the same string> \
    npx jiti scripts/forge-runner.mts --name "DK's MacBook"
  ```

  It plays one table at a time; a four-deck table of 20 games takes about
  eight minutes on an M-series Mac. Keep it running (a terminal, or a launchd
  agent) and the tab says it's online.

- **The Pi itself.** Unpack Forge into `data/forge` and install Java
  (`sudo apt install openjdk-17-jre-headless`). Give Forge less memory with
  `MTG_FORGE_MEMORY=2048m`; one-on-one and three-deck tables suit a Pi best,
  and games are several times slower than on a Mac.

```bash
mkdir -p data/forge && curl -L https://github.com/Card-Forge/forge/releases/download/forge-2.0.16/forge-installer-2.0.16.tar.bz2 | tar -xj -C data/forge
```

When Forge is on the app's own computer it plays there; otherwise the app
waits for a runner. Without either, the rest of Playtest works and the tab
says how to set it up.

## How a search is read

```
typing  → name suggestions from Scryfall's autocomplete (prefix only)
Enter   → Scryfall syntax?  → run as written, no model
          otherwise         → the model says what kind of request it is:

  one card          → exact-name search → else Scryfall's fuzzy name match
  combos            → commander or card looked up on Scryfall
                      → Commander Spellbook, in the commander's colours
                      → the pieces fetched from Scryfall
  cards             → commander looked up on Scryfall
                        (several fit? → ask which, carry on with the pick)
                      → model shown its real rules text, asked again
                      → All matching cards: Scryfall, scoped to its colours
                      ├ rejected, empty, or filters nothing → model retries once, told why
                      └ still nothing → Scryfall's fuzzy name match

follow-up           → the model gets the plan that ran, applies the change
sort / edit / tab   → re-run without the model
```

The sort is sent to Scryfall rather than applied in the browser: only the
first page of results is on screen, and sorting that would show "the
cheapest of the 175 newest" rather than the cheapest.

A few choices in there are deliberate:

- **The model picks a route; code runs it.** A search box should be quick and
  predictable, and there are only a few kinds of request. Each is a fixed
  pipeline rather than the model calling tools in a loop, which would be
  slower and harder to reason about. That style is kept for a future deck
  assistant, where open-ended reasoning pays for itself.
- **Commanders are looked up, not remembered.** The model only says who the
  commander is — "azula", "vivi" is fine. Scryfall supplies the card, newest
  namesake first, and with it the real colour identity. The model is
  then shown the commander's rules text and asked again, so "works well with
  Azula" is judged against what Azula actually does. This is what makes a
  commander printed after the model was trained work at all.
- **Combos come from Commander Spellbook.** Scryfall has no notion of a
  combo, so no query the model could write would find one.
- **A query that filters nothing is sent back.** `f:commander` is 30,000
  cards — a non-answer that looks like an answer.
  The model gets one more try; if it insists, it may be what was meant.
- **Fuzzy name matching is the last resort, not the first.** It is generous
  enough that "green ramp" finds *Greenbelt Rampager*, so trying it first
  would hijack sentences.
- **Only verified `otag:` values are offered.** An unknown tag doesn't error
  — it quietly matches nothing. The list in `lib/gemini.ts` was checked
  against Scryfall.
- **Model calls have a time budget.** A commander search can make three. When
  Gemini is slow the optional ones — the rules-text pass and the retry — are
  skipped rather than making you wait out every timeout, and *How this search
  ran* says so.
- **If the model is down or unconfigured, search still works** for names and
  syntax, with a note saying so.

## Sources

| | What for | Access |
|---|---|---|
| [Scryfall](https://scryfall.com/docs/api) | cards, prices, tags | official API |
| [Commander Spellbook](https://backend.commanderspellbook.com/schema/swagger/) | combos | official API, MIT-licensed |

### No EDHREC

Until November 2026 the app could read EDHREC's commander pages. It no
longer does: EDHREC's terms forbid using its data in another app, so cards
are judged by what they do for a deck's plan, never by how many other decks
play them, and search sorts newest first rather than "most played".

## Being a good Scryfall citizen

Scryfall's hard limits (scryfall.com/docs/api/rate-limits, 2026-09-28):
**search, named, random and collection at 2 a second, everything else at 10**;
a 429 locks the client out for 30 seconds and repeated overloads can get it
banned. The app spaces request starts - 550 ms apart for those four between
them, 110 ms for everything - in one pace shared by every route in the
process (Next compiles the module into each route's bundle; a pace per copy
once let a dozen routes send at once). After a 429 it sends nothing until the
lockout is over and says so. `MTG_DEBUG_SCRYFALL=1` logs each request's start.

Their API is free, unauthenticated and donation-funded. Their docs ask for
three things, and all three are honoured in `lib/scryfall.ts`: a descriptive
`User-Agent`, at least 50–100ms between requests (serialised in one place so
no call site can forget), and caching rather than re-fetching — which is why a
card's full payload is stored the moment it goes into a list.

Searches are proxied through the server rather than called from the browser,
since a browser cannot set a `User-Agent` and Scryfall refuse requests without
one.

## Tech

Next.js 16, React 19, Tailwind 4, TypeScript. SQLite through
`node-sqlite3-wasm` — the native addon segfaults on this hardware.

Not affiliated with Wizards of the Coast. Magic: The Gathering is their
trademark.

## License

MIT
