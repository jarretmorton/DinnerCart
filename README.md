# DinnerCart

<img width="120" height="120" alt="DinnerCart app icon" src="web/icon.svg"/>

A personal web app for our household: describe what you feel like eating, get
free recipes from the web, pick a few, and DinnerCart matches the ingredients
to Fred Meyer products and adds them to our shared Fred Meyer cart. Checkout
happens in the Fred Meyer app. When it's time to cook, **Cook** turns any
recipe into easy, scaled, step-by-step instructions with timers.

- App: <https://jarretmorton.github.io/DinnerCart/>
- Relay: `https://dinnercart-relay.jarret-morton.workers.dev`

Want it for your household? Each household runs its own copy: its own site,
relay, Fred Meyer login, shared recipes, meal plan and password. It's all free tiers.
See [Run your own DinnerCart](#run-your-own-dinnercart).

<p>
  <img width="200" alt="Search: the form with Easy on, and recipe results with a reason each one fits" src="docs/screenshots/search-night.png"/>
  <img width="200" alt="Search results: a picked recipe with Pick, Save and Cook" src="docs/screenshots/search.png"/>
  <img width="200" alt="Pick: shopping list matched to Fred Meyer products, ready to send" src="docs/screenshots/pick.png"/>
  <img width="200" alt="Cook: Before you start ticked off, the current step, and a running timer" src="docs/screenshots/cook.png"/>
</p>

<sub>In the order you use it: Search (night mode), a recipe card, the matched
shopping list, and Cook.
Sample data; the food pictures are illustrations standing in for recipe and
product photos. Retake them with `docs/screenshots/make/take.mjs`.</sub>

```
 Browser (GitHub Pages, /web)                     Cloudflare Worker (/relay)
 ───────────────────────────                      ──────────────────────────
 criteria ─► Gemini: 3 search queries
          ─────────────────────────────────────► /search  ─► Brave Search
          ─────────────────────────────────────► /recipe  ─► recipe page → JSON-LD
 filter (time, rating, leave-out, Easy)                      (cached in KV)
          ─► Gemini: rank, user picks
 ingredients ─► Gemini: normalize lines
          ─────────────────────────────────────► /kroger/products ─► Kroger API
          ─► Gemini: choose product + count
 review screen (swap / remove / qty)
          ─────────────────────────────────────► /kroger/cart ─► PUT /cart/add
 Cook: the page's own steps ─► Gemini: easy steps, checked
          ─────────────────────────────────────► /library (kept with saved recipes)
 Plan: the week's dinners, who's cooking
          ─────────────────────────────────────► /plan
```

The relay exists because browsers can't call Brave or recipe sites directly
(CORS), and the Kroger client secret can't live in a public web page. Every
relay request needs the relay password in the `X-Relay-Password` header. The
only exception is the Kroger OAuth callback, which is authenticated by a
single-use `state` value.

## Repository layout

| Path | What |
|---|---|
| `web/` | The static site. Plain HTML and ES modules, no build step. |
| `web/js/app.js` | UI controller: views, events, settings. |
| `web/js/resolver.js` | Ingredient resolver (normalize → pantry → merge → search → pick → package count). Shared with the eval. |
| `web/js/units.js` | Unit conversion and Kroger size parsing (`"6 ct / 12 fl oz"`, `"1/2 gal"`…). |
| `web/js/recipes.js` | Query generation (Search, Suggest and New), structured filters, Gemini ranking. |
| `web/js/gemini.js` | Gemini client, shared with Rock ID and Addonaut (the same file in each repo): the shared key, the model, errors, Test, setup links, and the Gemini section of Settings (`mountSettings`), so it looks and reads the same in all three. |
| `web/js/backup.js` | Settings → **Library backup** (`mountBackup`): the backup file, and restoring from it. The same file in Rock ID and Addonaut. |
| `web/js/suggestions.js` | Rotating "What sounds good?" ideas and the daily Gemini batch. |
| `web/js/cook.js`, `web/js/cook-view.js` | Cook: easy steps written by Gemini from the recipe's own method, amount scaling, and the Cook screen (ticks, timers, screen stays on). |
| `web/js/library.js` | Save tab grouping (This week / Last week / Last 30 days / Older), and the warning as it nears 500 recipes. |
| `web/js/links.js` | Links that open one saved recipe (`#recipe=<id>`) or one day on the plan (`#plan=YYYY-MM-DD`). |
| `web/js/plan.js` | Plan tab: weeks and days, linking a typed meal to a saved recipe, cook names. |
| `web/js/config.js` | The relay URL, filled in at deploy from the `RELAY_URL` repository variable. |
| `web/js/setup-link.js` | The setup link (**Copy link**) that sets up another phone in one tap. |
| `web/js/kroger.js`, `web/js/kroger-shared.js` | Product search and store lookup through the relay; product and store formatting used by the relay. |
| `web/js/dialog.js` | The "are you sure?" box, used in place of the browser's own. |
| `web/js/icons.js` | The app's line icons. |
| `web/js/theme.js` | Settings → **Appearance**: Light, Dark or System, kept per device. |
| `web/js/version.js` | App version shown in the header. |
| `web/styles.css`, `web/fonts/` | Design tokens and styles (light and night), self-hosted fonts. |
| `scripts/stamp-site.mjs` | Adds a per-deploy `?v=` to every script and stylesheet so browsers never mix old and new files, and builds in the relay URL. |
| `relay/` | The Cloudflare Worker: Brave proxy, JSON-LD extraction, Kroger OAuth/products/cart, recipe library, shared prefs. |
| `eval/` | 50 real recipe lines, each with the product it should match, plus the scoring script. |
| `test/`, `relay/test/` | Unit tests (`npm test`, no dependencies). |
| `docs/build-plan.md` | The original build plan. |
| `docs/screenshots/` | README screenshots; `make/take.mjs` retakes them against sample data. |
| `CLAUDE.md` | Working rules for Claude Code: version bumps, design language, checks before pushing. |

## Run your own DinnerCart

One person per household does this once, in about 30–45 minutes. Nothing in
the code needs editing: the site and relay work out their addresses from your
GitHub account and repository name.

### 0. Fork

Fork this repository on GitHub (or copy it into a new repository). Keep the
name `DinnerCart` or pick your own. The site will live at
`https://<your-github-name>.github.io/<repo-name>/`.

Then do these in order. Each step tells you what to save; the GitHub settings
table in step 4 collects them all.

### 1. Kroger developer app (do this first; it's the riskiest part)

1. Sign up at <https://developer.kroger.com> and create an application in the **Production** environment.
2. API products: **Cart**, **Locations**, **Products** (scopes `cart.basic:write` and `product.compact`). Profile isn't needed.
3. Redirect URI: `https://dinnercart-relay.<your-subdomain>.workers.dev/kroger/oauth/callback`.
   You'll know the exact Worker URL after the first deploy (step 4). You can edit the URI later.
4. Save the **client ID** and **client secret**.

### 2. Brave Search API

Create an account at <https://api-dashboard.search.brave.com>, subscribe to
the free/credit Search plan (check the current terms; at the time of the plan
new accounts got about $5/month of credit, roughly 1,000 queries), and save the
**API key**. Each recipe search uses up to 3 queries. Results are cached in KV
for 7 days, so repeat searches are free.

### 3. Cloudflare

1. Create a free Cloudflare account.
2. Go to **Storage & Databases → KV → Create namespace**, name it `dinnercart`, and save its **namespace ID**.
3. Go to **My Profile → API Tokens → Create Token → "Edit Cloudflare Workers"** template, and save the **token**.
4. Save your **account ID** (shown on the Workers & Pages overview page).

### 4. GitHub repository settings

**Settings → Secrets and variables → Actions**:

| Kind | Name | Value |
|---|---|---|
| Secret | `CLOUDFLARE_API_TOKEN` | from step 3 |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | from step 3 |
| Secret | `BRAVE_API_KEY` | from step 2 |
| Secret | `KROGER_CLIENT_ID` | from step 1 |
| Secret | `KROGER_CLIENT_SECRET` | from step 1 |
| Secret | `RELAY_PASSWORD` | a long random string, e.g. `openssl rand -base64 24` |
| Secret | `GEMINI_API_KEY` | optional, for the eval workflow (step 5) |
| Variable | `KV_NAMESPACE_ID` | from step 3 (a secret works too) |
| Variable | `RELAY_URL` | the Worker URL, after the first deploy. Built into the site so nobody has to type it; also used by the eval workflow |
| Variable | `APP_URL` | optional: only if the site isn't at your GitHub Pages address (e.g. a custom domain) |

Also in repository **Settings**:
- **General → Default branch:** `main`. The deploy workflows run on pushes to `main`.
- **Pages → Build and deployment → Source:** GitHub Actions.
- **Environments → `github-pages` → Deployment branches:** must allow `main`. GitHub creates this rule for whichever branch was the default when Pages was turned on.

Push to `main`, or run both workflows from the **Actions** tab. The *Deploy
relay* workflow publishes the Worker, pushes the four Worker secrets, and
points the relay at your site (`https://<owner>.github.io/<repo>/`, or
`APP_URL`). The relay only answers browsers from that site and
`http://localhost:8080`. The *Deploy site* workflow publishes `web/` to your
GitHub Pages address.

The first relay deploy prints the Worker URL. Save it as the `RELAY_URL`
variable, add its `/kroger/oauth/callback` to the Kroger app (step 1), then
run *Deploy site* again from the Actions tab so the site picks it up. After
that, every push to `main` deploys whatever changed.

### 5. Gemini key (each person, on each device)

Get a free key at <https://aistudio.google.com/apikey> (Settings → Gemini → **Get key** opens it). The free tier may use
prompts for training, which is fine for this app. The key is pasted into the
app's Settings and stored only in that browser's localStorage.

### 6. In the app

1. Open the site → **Settings** (the gear). Under **This device → Relay**, enter the relay password and press **Save**. The relay URL is already built in (leave it blank) if you set `RELAY_URL`. Then paste the Gemini key in the **Gemini** section below it and press **Save key**, which checks the key with Google first (free).
2. Press **Check setup**. It checks the relay, the Worker secrets, Gemini, and a real Fred Meyer product search.
3. Under **Household (shared)**, press **Connect Fred Meyer** and log in once. The refresh token is stored in Workers KV and shared by both of you.
4. Enter your ZIP → **Find stores** → choose your Fred Meyer, and choose pickup or delivery.
5. Set the search defaults (max time, servings, minimum rating), your "what to leave out" list, your shopping preferences (optional, see *Pick and send*), and the pantry staples list. Pantry items are never added to the cart.

Everything under Household is saved on the relay, so both of you share it. The relay URL, password and Gemini key are per device. The Gemini key is also shared with Rock ID and Addonaut in the same browser, so it's pasted once for all three.

**Sign out** (at the bottom of This device) forgets everything DinnerCart keeps on that phone: the relay password, the Gemini key and its searches, picks and list. Rock ID and Addonaut keep the Gemini key. **Forget config** in the Gemini section forgets the key and model in DinnerCart only. Saved recipes, the meal plan, household settings and the Fred Meyer connection stay, since they belong to the household; Fred Meyer has its own **Disconnect**, which signs out both of you.

**Library backup** (the last card in Settings) saves the household's recipes, ratings, Cook steps, meal plan and household settings to one file. It holds no passwords, keys or Fred Meyer login. **Restore from backup** puts all of that back exactly as it was in the file, for the whole household. It says what comes back, what changes and what is deleted, and asks first. The relay holds the only other copy, so make a backup now and then.

Save holds 500 recipes. From 450 the Save tab says how full it is, and once it's full the app asks before a new recipe pushes out the one saved or picked longest ago.

### 7. The rest of the household

On a phone that's set up, go to **Settings → Gemini → Copy link** and send it
to the other phone (it copies the link, or uses the share sheet where copying isn't allowed). Opening it
saves the relay password, your Gemini key and your model on that phone, so you share one
free Gemini quota. If the phone already has a different key or relay, it asks before replacing it. To use their own, they paste their key in and tap **Save key**. The settings travel in the part of the
link after `#`, which browsers never send to any server. The link does carry
the relay password, so only send it within your household.

### 8. Put it on the home screen

Add the site to each phone's home screen (Safari: Share → **Add to Home
Screen**; Chrome on Android: ⋮ → **Add to Home screen** or **Install app**).
It then opens as its own app, on Search, instead of a new browser tab each
time. If an icon was added before version 1.30, remove it and add it again.

On an iPhone the home-screen app keeps its own storage, apart from Safari, so
it starts at Settings the first time. Paste a setup link
from **Copy link** into **Setup link** (in the Gemini section) and tap **Use link**,
or type the settings in.

## Using it

Four tabs: **Search**, **Pick** (this shop's recipes and shopping list),
**Plan** (the week's dinners) and **Save** (your shared recipes), then the
**Settings** gear. On a phone the name and tagline sit centred above the tabs,
which show their icon above the name, and the whole banner stays pinned. Tap the icon, name or version to reload, which is how a new
version reaches a home-screen app. The app opens on Search (Settings until
it's set up); a reload stays on the tab you were on, except Settings. An app
left on Settings in the background for 10 minutes or more also comes back on
Search.

**Buttons:** green moves you forward (Search, Pick, Cook, Match, Add to
Fred Meyer cart); lemon keeps (Save on a recipe, the Settings Saves); red
discards (Remove, Disconnect). All start outlined and go solid once they're done or in effect: the
search method behind the results, a picked or saved recipe, Cook when its
steps are already written, Match while the list fits the picks, Add to Fred
Meyer cart until the list changes. Plain red text clears (Clear results,
Clear picks, Clear list, remove). Links are green. Lemon also marks things
worth noticing: the "your usual" and "sale" tags on the shopping list, and
rating stars. Buttons go solid as soon
as you tap them (the other search buttons go back to outlines), and turn back
to an outline if you cancel or it fails.

### Search

- **What sounds good?** Describe it in your own words. The box rotates ideas
  that Gemini writes fresh once a day (using the season and your
  saved recipes; shared by both of you; a built-in list fills the gap). Tap
  the label to use the idea showing. Or paste a link to a recipe page and
  press **Search**: that recipe joins the results at the top, like any
  search hit, ready to **Pick**, **Save** or **Cook**. Results already there
  stay. Your filters aren't applied to a recipe you chose, but its card
  notes if one would have skipped it (say it has something you leave out).
- **Prep time and for how many?** 15 min to 1 hour, or any; servings; and the **Easy** checkbox next to them.
- **Easy** (a setting, so it's a checkbox like the Settings one, not a button): low-effort dinners. At most
  10 ingredients (pantry staples don't count) and 8 steps, both adjustable in
  Settings, with searches and ranking steered toward simple, one-pan dishes.
  It's separate from time, so an easy one-hour roast still counts. It applies
  to Search, Suggest and New alike, and Settings can turn it on by default.
- **Search** finds recipes for what you typed. **Suggest** (green) needs
  nothing filled in: Gemini looks at your saved recipes (plus anything you
  typed) and finds new dishes in a similar vein, skipping ones you've already
  saved. **New** (compass) is the opposite: it reads your saved recipes to see
  what you usually cook, then looks for something different (other cuisines,
  main ingredients and cooking styles), still within anything you typed. With
  nothing saved yet, it picks a mix of cuisines.
- Every search skips recipes with anything on the household **what to leave
  out** list (Settings), rated below the household minimum (Settings, default 4★;
  unrated ones are kept), over the time, or over the Easy limits. Skipped
  recipes and pages that couldn't be read are listed with the reason.
  **Clear results** empties the list. The button used for the results below
  stays solid.

Every recipe card has **Pick** (for this shop), **Save** and **Cook**. A
picked card gets a green outline. Tap the photo (it has a ↗ badge) to open
the original recipe page.

### Save

One shared list of everything saved, by hand or automatically when sent to
Fred Meyer, grouped into **This week** (weeks start Monday), **Last week**,
**Last 30 days** and **Older** by when it was last saved or picked. Search it,
**Pick** a recipe again, **Cook** it, or **Remove** it (it fills red while it
asks to confirm). Add any recipe by
pasting its link at the bottom.

Give each saved recipe a **family rating**: tap the happy (*Loved it*), meh
(*It was OK*) or sad (*Not again*) face on its card, and tap it again to
clear it. It's one rating for the household, shared by both phones, and it
shows on the recipe in Search results too. **Suggest** leans toward dishes
like the ones you loved and steers clear of anything like the ones you didn't.

### Plan

The household's dinners, a week at a time (Monday to Sunday), shared by
both phones. Step through weeks with the arrows; **Back to this week**
returns to today's.

- **Add** on any day opens two fields. **Meal**: below it is a list of
  your saved recipes to scroll through, the most recently picked first
  (then the ones never picked, newest saved first). Typing narrows the list;
  tap a recipe to choose it, and the meal links to it (marked with the book
  icon). Or write in anything: "Leftovers", "Dinner out". **Who's cooking**
  suggests names used before.
- Tap a meal to edit it: rename it, change who's cooking or its day, or
  **Remove** it. A meal linked to a saved recipe also gets **Pick**, **Cook**
  and a link to the recipe.
- **Moving meals:** drag a meal by its handle (the dots on its left) onto
  another day; the page scrolls if you hold it near the top or bottom. The
  up and down arrows move it a day earlier or later, even into the next or
  previous week. To move it further, change its day when editing it.
- **Pick this week's recipes** picks every saved recipe planned for the
  week shown, ready to match on Pick.

The plan keeps 26 weeks of history.

### Home screen widget

**On an Android phone, with the DroidWidgets app:** Settings → **Home screen
widget** → **Turn on**. DinnerCart then hands this week's and the next three
weeks' dinners to that app in a link (`intent://dinnercart?d=…`), so nothing
goes online. A changed plan goes over on the next tap on Plan, which is also
when the other phone's changes come in. It's a setting of this phone only.
`web/js/widget-send.js` has the details, including why a send can be dropped.

A widget (or any link) can open one thing in the app: `#recipe=<id>` shows
that saved recipe on its own on Save, and `#plan=2026-12-28` opens Plan at
that day.

### Cook

- Gemini rewrites the recipe page's own steps into one action per step, plus
  a **Before you start** list (preheat, prep pans, chop and measure). Every
  temperature, time and amount stays as the original gives it.
- **Checked:** every ingredient on the list has to be named in the steps. If
  Gemini leaves one out, the app asks once more; anything still missing, or a
  temperature from the original that didn't make it in, is flagged at the top.
  The original recipe is linked at the top too.
- Amounts scale to the number of people (your picked servings, the search's,
  or the household default; change it with − / +), in the steps, the prep list
  and the ingredients.
- Tap a line to tick it off; the next step is outlined. Steps with a wait
  (bake, simmer, rest) have a timer button; timers ring, vibrate and stay on
  screen even if you close Cook. The screen stays on while Cook is open, and
  Back closes it.
- **Regenerate cook steps** writes new ones and replaces the saved ones;
  **Start cook over** unticks everything.
- Steps are written once and kept on the phone. Saving a recipe (by hand or by
  sending it to Fred Meyer) stores its steps in the shared Save list, so both
  of you get them without asking Gemini again.

### Pick and send

1. Adjust servings per recipe (quantities scale), then press **Match
   ingredients**. **Clear picks** empties the picks and the shopping list in
   the app; **Clear list** (next to the send button) empties just the list.
   Neither touches the Fred Meyer cart.
2. Review each line: swap to another candidate, search again, change the
   count, or remove it. Pantry staples, optional garnishes and water are listed
   under *Not adding*; tap + to add one anyway. If a Fred Meyer search fails,
   the line says why.

   Each line's note says why that product was chosen.
   - **Shopping preferences** (Settings → Shopping): plain lines like "organic
     produce and dairy", "Tillamook cheese", "2% milk", "no store-brand
     coffee". Match follows them when it chooses products, and for items a
     preference covers it also searches for that version ("organic baby
     spinach") so there's one to choose. What the recipe asks for still comes
     first: a recipe's whole milk stays whole milk.
   - **Usual products:** the product you swap to becomes the household's usual
     for that item, shared by both phones. Next time Match looks it up, puts it
     first and picks it (marked *your usual*) unless it's wrong for the recipe;
     if the store doesn't carry it, the line says so. Settings → Shopping lists
     them, with a trash button to forget one.
3. Press **Add to Fred Meyer cart**, then use the **Fred Meyer cart** link
   below it to review and check out, and **Fred Meyer orders** to see past and
   current orders (Kroger's API can't read orders, so this opens Fred Meyer's
   purchases page). On phones these usually open the Fred Meyer app. Both
   links stay at the bottom of Pick even when there's no list. The recipes
   you sent are saved to the **Save** tab automatically.

The Kroger cart API is **write-only**: DinnerCart can add items but can't see
or remove them. If you press *Send again*, the items are added a second time,
and the app asks you to confirm first.

## Development

The app version lives in `web/js/version.js` and shows in the header. Bump it with every change so you can tell whether a browser has the latest build. GitHub Pages can cache the page for up to 10 minutes. The deploy stamps every file with the commit, so a page always loads code from its own deploy.

The design language ("Tomato & Basil", with a matching night mode) and the icon rules are written down in `CLAUDE.md`.

```sh
npm test                      # unit tests: relay, resolver, recipes, Cook, units, eval scoring
npm run serve                 # site at http://localhost:8080 (already in ALLOWED_ORIGINS)

cd relay && npm install
cp .dev.vars.example .dev.vars   # fill in keys for local dev
npm run dev                   # Worker at http://localhost:8787 with local KV
```

Point the app's relay URL at `http://localhost:8787` for local testing. For
Kroger OAuth locally, also add `http://localhost:8787/kroger/oauth/callback` as
a redirect URI on the Kroger app.

### Resolver eval

`eval/cases.json` has 50 real recipe lines. Each one names the product it
should resolve to, by required and banned description words (for example,
"onion" but not "powder"/"red"/"green"), or by exact accepted UPCs once you've
confirmed them at your store. Some cases also give the expected package count.

```sh
GEMINI_API_KEY=... RELAY_URL=https://dinnercart-relay.<sub>.workers.dev RELAY_PASSWORD=... npm run eval
npm run eval -- --verbose       # print every case
npm run eval -- --only=3,17     # subset
npm run eval -- --no-cache      # re-query Kroger (otherwise eval/.cache is reused)
npm run eval -- --min=0.85      # fail below 85% product accuracy
```

It reports **product accuracy**, **search recall** (whether any correct product
was in the search results at all, which separates search misses from pick
misses), and **package-count accuracy**. Full results are written to
`eval/results/latest.json` (without your store's ID, since the workflow
publishes that file). Run it after every resolver or prompt change. The
*Resolver eval* workflow also runs it on pushes to `main` that touch the
resolver, once the secrets are set. Those runs use the app's default model,
Flash-Lite (`gemini-flash-lite-latest`); each run takes about 7 requests. To
score another model, run the workflow by hand from the Actions tab and choose
`gemini-flash-latest`. A failed run shows as failed, with the
error in the run's summary. Locally, set `GEMINI_MODEL` to pick the model.

To lock a case to the exact product, add `"upcs": ["0001111041700"]` to its
`expect`.

## Relay API

All routes need `X-Relay-Password`, except the OAuth callback.

| Route | Body / query | Returns |
|---|---|---|
| `GET /health` | | which secrets/bindings are configured |
| `POST /search` | `{queries: [..≤5]}` | merged, de-duplicated Brave results |
| `POST /recipe` | `{url, refresh?}` | `{recipe}` parsed from JSON-LD (including the original `instructions`, for Cook), or `{recipe: null, reason}` |
| `POST /kroger/products` | `{terms: [..≤20], locationId}` | `{results: {term: [product]}, errors: {term: message}}` |
| `GET /kroger/locations` | `?zip=97214` | Fred Meyer stores within 25 miles (all Kroger-family stores if there are none) |
| `POST /kroger/cart` | `{items: [{upc, quantity}], modality}` | `{added, batches}` (batches of 25) |
| `GET /kroger/status` | | `{connected, connectedAt}` |
| `POST /kroger/oauth/start` | `{returnTo}` | `{url}` to send the browser to |
| `GET /kroger/oauth/callback` | (from Kroger) | redirects back to the app |
| `POST /kroger/disconnect` | | forgets the stored tokens |
| `GET/POST/DELETE /library` | `{recipe}` / `?id=` | shared recipe library (`savedAt`, `lastPickedAt`, `pickedCount` and Cook steps per recipe) |
| `POST /library/picked` | `{recipes: [..≤20]}` | saves recipes just sent to the cart and records the pick; returns the library |
| `POST /library/rating` | `{id, rating}` (`happy`, `meh`, `sad` or `null`) | sets or clears a saved recipe's family rating (`familyRating`, `ratedAt`) |
| `GET /plan` | | `{meals: [{id, date, title, cook, recipeUrl, recipeId, pos, updatedAt}]}`, the meal plan |
| `PUT /plan` | `{meal}` | adds or changes one meal (moving it is a new `date`); returns `{meal, meals}`. Keeps 26 weeks back |
| `DELETE /plan` | `?id=` | removes one meal; returns `{meals}` |
| `GET/PUT /prefs` | `{prefs: {store, pantry, leaveOut, shoppingPrefs, modality, minRating, maxMinutes, servings, easy, easyMaxIngredients, easyMaxSteps, dailyIdeas}}` | shared household settings |
| `GET /usuals` | | `{usuals: {item name: {upc, description, brand, size, image, at}}}` |
| `PUT /usuals` | `{key, product}` (`product: null` forgets it) | sets one item's usual product (keeps the latest 300) |
| `POST /restore` | `{recipes, meals, prefs, usuals, dryRun?}` | restores a backup: replaces all four with the file's (all are required), and puts them back if a write fails; returns `{changes, recipes, meals, prefs, usuals}`, or only `{changes}` for `dryRun`, which writes nothing |

The library stores each recipe's URL, ingredients and metadata, plus the
app's own rewritten Cook steps once someone has opened Cook. It never stores
the original page's instructions, and always links to the source page.

## Known constraints

- The Kroger cart is write-only (see above). It allows about 5,000 cart calls per day, and DinnerCart uses one call per 25 items.
- Kroger's API sits behind a bot firewall that sometimes blocks Cloudflare's shared servers ("403 Access Denied"). The phone can't go around it: Kroger answers browsers but doesn't send the CORS header they need to read the answer (checked October 2026; the app used to search from the phone and now goes through the relay only). Relay requests identify the app, run 2 product searches at a time, retry once after a firewall block and then stop for that request, and cache product results for 6 hours.
- Pages that block bots or have no `schema.org/Recipe` markup are skipped. They're listed under "couldn't be read" with the reason.
- Free Cloudflare Workers get 10 ms of CPU per request. That's why each recipe page is parsed in its own request.
- Cook needs the recipe page to publish its steps in `schema.org/Recipe` markup; pages that don't just link to the original. Gemini's rewrite is checked for missing ingredients and temperatures, but it can still get something wrong, so glance at the original for anything critical.
- The Gemini free tier is rate-limited. DinnerCart uses Flash-Lite (`gemini-flash-lite-latest`) by default, which has the free tier's highest limits; Google keeps that name pointed at its current stable Flash-Lite. A search uses about 2 requests, Match 2 to 3, Cook 1 to 2. Nothing switches models by itself: another model can be picked in Settings → This device → Advanced, on that device only, and some (Pro) have no free allowance at all. A request that hits the per-minute limit or finds Gemini overloaded is retried after a short wait; one that isn't done within a minute, or hits the daily limit, says so (the daily limit resets at midnight Pacific). **Test key** checks the key (which costs nothing) and times one short request; **Check setup** also shows how long Gemini has taken on this device. Errors say what happened in plain words, with Google's own words under Details. Adding billing to the Gemini key raises the limits. The client is `web/js/gemini.js`, the same file as in Rock ID and Addonaut: change it in one repo, then copy it to the other two.

## License

MIT. See [LICENSE](LICENSE). The fonts and borrowed icons keep their own licenses, listed below.

## Credits

- Fonts: [Fraunces](https://github.com/undercasetype/Fraunces) and [Inter](https://github.com/rsms/inter), both under the SIL Open Font License, self-hosted in `web/fonts/`.
- Icons: drawn for DinnerCart, except the three family-rating faces (mood-happy, mood-empty, mood-sad) and the warning sign (alert-triangle), which are from [Tabler Icons](https://tabler.io/icons) (MIT License, © 2020-2024 Paweł Kuna).

## Build plan status

- [x] Kroger: OAuth (authorization code + refresh), product search, location search, batched cart add through the relay. The relay is required because the client secret and the user tokens must not live in the browser, and because Kroger's answers carry no CORS header for browsers.
- [x] Ingredient resolver + 50-line eval set + scoring script.
- [x] Recipe search: Brave + JSON-LD extraction in the Worker.
- [x] UI: criteria, results, review screen, settings (Gemini key, relay password, store, pantry), plus Suggest, New, daily ideas and the Tomato & Basil design.
- [x] Saved recipe library, plus KV caching of parsed recipes and search results.

Added since: Cook (easy, scaled, checked steps with timers), the Easy filter,
Suggest, New and daily ideas,
shopping preferences and usual products, the Fred Meyer cart and orders links,
the one-tap setup link, and deploys that work for any fork.

Out of scope for the MVP: meal planning, price/coupon optimization, nutrition
tracking, learning from past orders (beyond the usual products you pick). One relay serves one household; other
households run their own copy (see above).
