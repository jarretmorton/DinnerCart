# DinnerCart: notes for Claude

## Always bump the version

Every change that ships, to `web/` or `relay/`, must bump `VERSION` in
`web/js/version.js`. It's shown in the app header, so the
owners can tell which build they have. Use semver: patch for fixes, minor
for features or behavior changes. Mention the new version when reporting
the change.

## Style

This app follows the app style guide (`2026-12-25-app-style-guide.md` in the private `notes` repo), shared by
HarkenJot, DinnerCart, RockID, Addonaut, AtomiTron and AlphaBrick. Before changing anything people can see, read
the part it touches. Before asking for a look or a merge, do its section "Before Jarret looks": run the style
check, compare with the sibling apps, look for the same fault in all six, and say what only a real device can show.

## Design language: "Tomato & Basil"

- Colors are CSS variables at the top of `web/styles.css`: crisp near-white with
  charcoal text, tomato red (`--accent`) and basil green (`--basil`), plus the
  app icon's lemon (`--lemon`) as an accent. Lemon is too faint as text on white,
  so it's a fill, a border or a small icon, with charcoal text (`--lemon-ink`)
  on it; never darken it into ochre for text. Keep it
  away from cream, brown-tinted text and olive, which read as bakery-café.
  Night mode reuses the same shapes and type
  with its own palette under `:root[data-theme="dark"]`. Settings → Appearance
  offers Light, Dark and System (`web/js/theme.js`), and `data-theme` always holds
  the resolved one. Use the variables, never hard-coded colors, so both modes keep working.
- Type: Fraunces (`--serif`) for the brand, headings, legends and tappable
  labels; Inter (`--sans`) for everything else. Both are self-hosted in `web/fonts/`.
- Sizes: one set, the same as HarkenJot's, as variables at the top of
  `web/styles.css`. Never write a new number.
  - Text (`--fs-*`): 11, 12, 14, 16, 20, 24. Buttons (`--btn-*`): 28 for small
    ones on cards and lists, 36 for the rest, 44 for fields, a button beside a
    field, and Search/Suggest/New. Icons (`--icon-*`): 16, and 20 in tabs, the
    gear, arrows and faces.
  - Exceptions: Cook's prep list and steps (read from across the counter), the
    phone tabs (52px), and the shopping list's product menus (36px).
  - Buttons shorter than 44px take taps up to 44px high in an invisible
    `::after`. It reaches 3px out at the sides, so keep buttons 6px apart.
  - **Matched with HarkenJot** (v1.59.0). The banner, Settings and messages
    have the same sizes and spacing in both apps, each in its own typefaces and
    colors; change them together. The Appearance switch is the one kept different.
- Shapes: pill buttons, 18px card radius, 12px fields, dashed
  `--rule` lines as dividers. The Plan's days are the exception: a solid 2px `--line` under each, and dates
  like "Sun, Dec 27, 2026", the same as HarkenJot's Library.
- Example text in fields starts with a capital, with no "e.g.".
- Buttons say what they do by color: green moves you forward, lemon keeps, red
  discards.
  - `go` (basil green) moves you forward: search, pick, cook, match, send,
    check, share, add.
  - `save` (lemon) keeps: Save/Saved on recipes and the Config Saves. Its
    outline is a gold border (`--lemon-edge`) with charcoal text.
  - `drop` (tomato red) removes or disconnects.
  - All go solid (`.on`) the moment they're tapped; `syncButtons()` in
    `app.js` then settles the state-backed ones, so a cancel or failure
    returns to an outline. Solid means done or in effect:
    the search method behind the results, Picked, Saved, Cook when steps exist,
    Match while the list fits the picks, Send until the list changes, a Config
    Save until the form is edited again, Remove while its confirm is up.
  - `clear` is red text with no pill, for Clear results/picks/list, remove and
    the picked-recipe trash.
  - Settings aren't buttons: an on/off setting (like Easy) is a checkbox, in a
    field-shaped `check-field` when it sits among fields.
  - Links and `link` buttons are green. A picked card gets a green outline.
    Disabled buttons fade, except a solid "done" one like Saved.
  - Lemon also marks things worth noticing, not acting on: `.tag` chips (your
    usual, sale), gold rating stars (`--star`), the chosen "It was OK" face.
    The chosen family face is solid in its color (green, lemon, red).
- Asking first: `ask()` in `web/js/dialog.js`, never the browser's `confirm()`.
  The title is the question, the button names the action.
- Messages (`toast()`) sit at the bottom, above anything pinned there.
- Scrolling: only `<main>` scrolls, under the banner, on phones too, so a hard
  scroll bounces the page and never the banner. With a mouse it has a slim
  scrollbar like HarkenJot's. Scroll through `scroller()` in `app.js`, never `window`.
- Icons: line icons from `web/js/icons.js` (`icon('name')`, or
  `data-icon="name"` in HTML). Don't use emoji in the UI; add a new icon in the
  same style instead (24px grid, 1.75 stroke, round caps, currentColor).
  An icon borrowed from an open-source set in that style (e.g. Tabler, MIT) is
  fine; credit it in a comment next to it and in the README's Credits.
- App icon: `web/icon.svg` is the master, square (also the header logo, which
  rounds it in CSS). `web/icon-rounded.svg` is the same with `rx="22"` on the
  background, for the browser tab and the README. If the master changes, copy it
  there, re-render `web/favicon-32.png` (32px) from the rounded one and
  `web/apple-touch-icon.png` (180px, square) from the master, and run `node scripts/android-icons.mjs` for the manifest's
  `web/icon-android-192.png` and `web/icon-android-512.png`. Those hold the same
  drawing smaller, since Android trims the icon to a circle or a rounded square.

## The banner ("Friendly")

The header follows HarkenJot's pattern, which the apps call **Friendly**:

- The name, version and tagline are all in Fraunces. The name's capitals start
  level with the icon's top edge and the tagline ends at its bottom edge.
- The icon, name, version and tagline are one `#brand` button, and a tap reloads
  the app so a new version arrives.
- Search, Pick, Plan and Save sit in a `--tray`, and the current one is raised
  (`--card` with `--raised`).
- **Settings** is a separate square gear, always last. It was called Config
  until v1.51.0.
- On a phone (720px and narrower) the brand is centred, the gear sits in its
  corner, and the tabs below are four equal buttons with the icon above the
  name. The whole banner stays pinned (a brand row that scrolled away was
  tried in v1.51.0 and taken out in v1.51.1).
- The tagline matches the manifest and meta description: "Find recipes and
  fill your cart."

## Before pushing

- `npm test` must pass (no dependencies needed).
- For UI changes, smoke-test the page in a headless browser against mocked
  relay and Gemini responses, since recipe sites, Kroger and workers.dev
  are often unreachable from the sandbox.

## Deploying

Pushing to `main` deploys automatically:
- `web/**` → GitHub Pages (https://jarretmorton.github.io/DinnerCart/)
- `relay/**` → Cloudflare Worker (https://dinnercart-relay.jarret-morton.workers.dev)

Other households run their own fork, so keep the code free of this
household's addresses: the relay URL comes from the `RELAY_URL` repository
variable (stamped into `web/js/config.js`), and the relay's `ALLOWED_ORIGINS`
and `APP_URL` are filled in from the repository name by `deploy-relay.yml`.

See README.md for architecture, setup and the relay API.
