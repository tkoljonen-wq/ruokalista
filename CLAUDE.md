# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

"Mitä tänään syötäisiin" (What should we eat today) — a Finnish-language meal planning PWA, used mainly on Android phones. Users log in with Google, then manage foods, recipes, tags, and weekly meal plans. All data lives in Firestore. Hosted on Firebase Hosting at https://mita-tanaan-syotaisiin.web.app (Firebase project `mita-tanaan-syotaisiin`).

## Deployment

```bash
# From the repo root (parent of public/)
firebase deploy                          # rules + hosting
firebase deploy --only hosting           # app files only
firebase deploy --only firestore:rules   # security rules only
```

Before deploying app changes, bump the version label in `public/index.html` (`v2026-10-25b` style: date + letter) and `CACHE_NAME` in `public/sw.js`.

Local preview: `firebase serve --only hosting --port 5050` (configured in `.claude/launch.json`). Port 5050 matters — the API key only accepts localhost:5050 and :5000.

There is no build step. The app is plain HTML/CSS/JS with ES modules loaded directly from CDN.

## Architecture

**No bundler, no framework, no npm dependencies.** Vanilla JS ES modules; Firebase JS SDK loaded from `https://www.gstatic.com/firebasejs/13.1.0/`.

Files under `public/`:

| File | Role |
|------|------|
| `firebase-config.js` | Firebase app init; exports `auth`, `GoogleProvider`, `db` |
| `app.js` | All application logic (~1300 lines): state, Firestore CRUD, UI rendering |
| `index.html` | Single-page shell; all UI sections are `.card` divs |
| `login.html` | Standalone sign-in page opened from the installed PWA (`signIn()` in standalone mode). Has its own copy of the Firebase config — keep in sync with `firebase-config.js` |
| `styles.css` | All styles |
| `sw.js` | Service worker — network-first strategy |
| `manifest.json` | PWA manifest |
| `icon.svg` | Soup-bowl icon (favicon, extra manifest icon) |
| `icons/` | PNG manifest icons: `icon-192.png`, `icon-512.png`, `icon-maskable.png`. Required for Android Chrome WebAPK install. Regenerate with `python tools/make_icons.py public/icons` (draws the `icon.svg` motif with Pillow) |

## State Model

A single `state` object in `app.js` holds all runtime data:
- `state.tags` — array of tag name strings (loaded from Firestore `tags` collection)
- `state.foods` — array of food objects `{id, name, tags[], recipeId, hasRecipe}`
- `state.recipes` — array of recipe objects `{recipeId, name, active, ingredients, instructions, notes}`
- `state.planner` — array of day-slot objects for the current plan being built
- `state.plans` — recently saved plans (last 12)
- `state.shoppingListItems` — current shopping list rows

## Firestore Collections

- `tags` — doc id = tag name; `{name, description, active, createdAt}`. Tag names can't contain `/`.
- `foods` — `{name, active, tags[], recipeId, createdAt, updatedAt}`
- `recipes` — doc id = `recipeId` (UUID); `{recipeId, name, normalizedName, active, ingredients, instructions, notes, createdAt, updatedAt}`; `ingredientsBeforeCleanup` = original ingredients, written once by the AI cleanup import
- `recipes/{recipeId}/logs` — cooking-log entries ("Valmistuskerrat"): `{date (YYYY-MM-DD), changes[] (deviations from the base recipe), rating 0–5, comment, authorUid, authorName, active, createdAt, updatedAt}`. Recipe doc keeps a denormalized `logSummary {count, lastDate, lastRating}` for the recipe list, recomputed after each log save/hide.
- `plans` — `{planName, entries[], createdAt, updatedAt}`; each entry `{sequence, weekday, foodId, foodName, tags[], recipeId, hasRecipe, eaten, eatenAt, scale}` (`scale` = portion factor, default 1; older plans lack it)

## Access Control

- The allowlist of two email addresses lives only in `firestore.rules` (verified email required); deletes are denied there. The client has no email list: after sign-in `hasDataAccess()` in `public/app.js` probes Firestore and signs out on `permission-denied`. Google Sign-In is the only auth method.
- `authDomain` is `mita-tanaan-syotaisiin.web.app`, so the OAuth client "Web client (auto created by Google Service)" in Google Cloud Console must list `https://mita-tanaan-syotaisiin.web.app/__/auth/handler` as a redirect URI (otherwise `redirect_uri_mismatch`).
- The browser API key only accepts HTTP referrers `mita-tanaan-syotaisiin.web.app`, `mita-tanaan-syotaisiin.firebaseapp.com`, `localhost:5050` and `localhost:5000`. A local preview on another port needs that port added in Google Cloud → Credentials.

## Key Patterns

- **No delete operations** — records are deactivated with `active: false`, never deleted (rules deny deletes).
- **Recipe linking** — foods can link to a recipe via `recipeId`. If not set, the app falls back to name-matching (`normalizeRecipeName`).
- **Re-login reminder** — `renderReloginReminder()` shows a banner only to the owner (`RELOGIN_REMINDER_UID`, a Firebase uid — no email in client code) counting down 3 months from `user.metadata.lastSignInTime`. Purpose: the Google OAuth client is deleted after 6 months without a real Google sign-in (token refresh does not count).
- **Draft persistence** — `state.planner`, `state.shoppingListItems` and the plan name/day inputs are saved to `localStorage` key `mita-tanaan-syotaisiin-draft-v1` on every change and restored after sign-in.
- **Recipe export** — "Jaa"/"Kopioi" in the recipe modal and "Vie listan reseptit" in the recipe manager (exports the currently filtered list: search + tag filter + passivoidut toggle). Builds one Markdown document with an AI reading guide at the top, incl. active cooking logs. Shared as a `.txt` file via Web Share (Android Chrome does not share `.md`), falls back to download; or copied to clipboard. No import back.
- **Ingredient line format** — plan in `docs/suunnitelma-ainesten-skaalaus.md`. `INGREDIENT_FORMAT_RULES` (rules shared by all AI prompts) and `parseIngredientLine()` in `app.js`. Text after a `/` (not a fraction like 1/2) is an unscaled, unchecked tail: "375 g vettä / 20–22 °C". One-time cleanup done 12/2026: its button row in `index.html` is hidden with `display:none` (code kept). Cleanup export ("Jaa/Kopioi siivottavaksi", filtered list, `=== RESEPTI id | nimi … === LOPPU` blocks) and import modal (preview, accept/skip per recipe; saves only `ingredients`, refuses if the stored text changed after preview). Shopping list skips heading lines (`Kastike:`). Recipe view scaling (½×/1×/2×/3× + free factor, `state.scaleFactor`, `scaleIngredientLine()`) is display-only; resets to 1× on each `populateRecipeModal`. Planner rows have `scale` (½×/1×/2×/3×/free): shopping list uses `scaleIngredientsText()` (unparsed lines get " (×2)"), "Näytä resepti" from planner/week/history opens at that factor. Edit mode shows a live warning (`renderIngredientFormatWarning()`) listing unparsed ingredient lines; it does not block saving. Edit mode: "Siisti tekoälyllä" (share text, falls back to copy) / "Kopioi" sends the single-recipe prompt + current ingredients; user pastes the reply back by hand. Recipe manager "Uusi resepti tekoälyllä" modal: prompt (share/copy) + paste `=== UUSI RESEPTI … === LOPPU` reply → `parseNewRecipeImport()` → opens the normal create view prefilled (nothing saved until "Luo resepti"; confirm if the name already exists, incl. passivoidut).
- **Section reordering** — card sections in `index.html` can be reordered by the user; order is persisted in `localStorage` under key `mita-tanaan-syotaisiin-section-order-manual-v1`. Headings are renumbered at runtime.
- **XSS protection** — all user/Firestore content rendered into HTML goes through `escapeHtml()`.
- **Service worker** — network-first: always fetches from network, caches on success, falls back to cache only when offline. Skips `/__/` (Firebase Auth) and cross-origin requests.
- **PWA install prompt** — `beforeinstallprompt` is captured in a plain `<script>` block (not a module) in `index.html` so it fires before ES module code. Install buttons with class `.pwa-install-btn` are shown/hidden automatically.
- **Manifest identity** — `id` is `"mita-tanaan-syotaisiin"`, `start_url` is `"."`, `scope` is `"./"`. Changing `id` makes Chrome treat it as a different app (users must reinstall).
