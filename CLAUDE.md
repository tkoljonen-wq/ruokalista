# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

"Mitä tänään syötäisiin" (What should we eat today) — a Finnish-language meal planning PWA. Users log in with Google, then manage foods, recipes, tags, and weekly meal plans. All data lives in Firestore. The app is deployed via Firebase Hosting.

## Deployment

```bash
# From C:/ohjelmat/Mitä tänään syötäisiin/ (parent of public/)
firebase deploy --only hosting           # app files
firebase deploy --only firestore:rules   # security rules (firestore.rules)
```

To serve locally with Firebase emulator:
```bash
firebase serve --only hosting
```

There is no build step. The app is plain HTML/CSS/JS with ES modules loaded directly from CDN.

## Architecture

**No bundler, no framework, no npm dependencies.** Everything is vanilla JS ES modules with Firebase JS SDK loaded from `https://www.gstatic.com/firebasejs/13.1.0/`.

| File | Role |
|------|------|
| `firebase-config.js` | Firebase app init; exports `auth`, `GoogleProvider`, `db` |
| `app.js` | All application logic (~600+ lines): state, Firestore CRUD, UI rendering |
| `index.html` | Single-page shell; all UI sections are `.card` divs |
| `styles.css` | All styles |
| `sw.js` | Service worker — network-first strategy |
| `manifest.json` | PWA manifest |
| `icon.svg` | SVG icon (favicon, extra manifest icon) |
| `icons/` | PNG icons for the manifest: `icon-192.png`, `icon-512.png`, `icon-maskable.png` (full background, motif in safe zone). Required for Android Chrome WebAPK install |

## State Model

A single `state` object in `app.js` holds all runtime data:
- `state.tags` — array of tag name strings (loaded from Firestore `tags` collection)
- `state.foods` — array of food objects `{id, name, tags[], recipeId, hasRecipe}`
- `state.recipes` — array of recipe objects `{recipeId, name, active, ingredients, instructions, notes, source}`
- `state.planner` — array of day-slot objects for the current plan being built
- `state.plans` — recently saved plans (last 12)
- `state.shoppingListItems` — current shopping list rows

## Firestore Collections

- `tags` — `{name, active, updatedAt}`
- `foods` — `{name, active, tags[], recipeId, updatedAt}`
- `recipes` — `{name, active, ingredients, instructions, notes, source, createdAt, updatedAt}`
- `plans` — `{name, days[], createdAt}` where each day has `{weekday, foodId, foodName, recipeId, eaten}`

## Access Control

The allowlist of two email addresses lives only in `firestore.rules` (verified email required); deletes are denied there. The client has no email list: after sign-in `hasDataAccess()` in `public/app.js` probes Firestore and signs out on `permission-denied`. Google Sign-In is the only auth method.

## Key Patterns

- **No delete operations** — records are deactivated with `active: false`, never deleted from Firestore.
- **Recipe linking** — foods can link to a recipe via `recipeId`. If not set, the app falls back to name-matching (`normalizeRecipeName`).
- **API key restriction** — the browser API key (Google Cloud → Credentials) only accepts HTTP referrers `mita-tanaan-syotaisiin.web.app`, `mita-tanaan-syotaisiin.firebaseapp.com`, `localhost:5050` and `localhost:5000`. Local preview on another port needs that port added there.
- **Draft persistence** — `state.planner`, `state.shoppingListItems` and the plan name/day inputs are saved to `localStorage` key `mita-tanaan-syotaisiin-draft-v1` on every change and restored after sign-in.
- **Section reordering** — card sections in `index.html` can be reordered by the user; order is persisted in `localStorage` under key `mita-tanaan-syotaisiin-section-order-manual-v1`.
- **XSS protection** — all user/Firestore content rendered into HTML goes through `escapeHtml()`.
- **Service worker** — network-first strategy: always fetches from network, caches on success, falls back to cache only when offline. After changes to `sw.js` or static assets, bump `CACHE_NAME` in `sw.js` so old caches are evicted.
- **PWA install prompt** — `beforeinstallprompt` is captured in a plain `<script>` block (not a module) in `index.html` so it fires before ES module code. Install buttons with class `.pwa-install-btn` are shown/hidden automatically. Manifest icons are PNGs in `icons/` (same soup-bowl motif as `icon.svg`).
- **Manifest identity** — `id` is `"mita-tanaan-syotaisiin"`, `start_url` is `"."`, `scope` is `"./"`. Changing `id` makes Chrome treat it as a different app (users must reinstall).
