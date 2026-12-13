import { auth, db, GoogleProvider } from "./firebase-config.js";
import {
  signInWithPopup,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  updateDoc,
  query,
  orderBy,
  serverTimestamp,
  limit
} from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";

const state = {
  tags: [],
  foods: [],
  recipes: [],
  planner: [],
  weekdays: ["ma", "ti", "ke", "to", "pe", "la", "su"],
  plans: [],
  selectedEditorFoodId: null,
  editorSelectedTags: [],
  recipeSearch: "",
  recipeTagFilter: [],
  currentRecipe: null,
  modalMode: "view",
  recipeManagerOpen: false,
  includeInactiveRecipes: false,
  isCreatingRecipe: false,
  shoppingListItems: [],
  recipeLogs: [],
  logShowAll: false,
  logEditingId: null,
  logRating: 0,
  logLoadToken: null,
  logLoadPromise: null,
  scaleFactor: 1,
  cleanupItems: [],
  cleanupBusy: false
};

const SECTION_ORDER_STORAGE_KEY = "mita-tanaan-syotaisiin-section-order-manual-v1";
const DRAFT_STORAGE_KEY = "mita-tanaan-syotaisiin-draft-v1";
// Ylläpitäjän Firebase-uid: vain hänelle näytetään muistutus kirjautumisen uusimisesta
// (Googlen OAuth-asiakas poistuu, jos sillä ei kirjauduta 6 kuukauteen)
const RELOGIN_REMINDER_UID = "hZA1Sr1H67d8LEkpcTWj0oBeKfV2";
const RELOGIN_INTERVAL_MONTHS = 3;
const DEFAULT_SECTION_ORDER = ["settings","recipes","new-food","tags","planner","compact-week","history"];

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function setStatus(elId, text, ok = true) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.innerHTML = text ? `<div class="status ${ok ? "ok" : "err"}">${escapeHtml(text)}</div>` : "";
}

function normalizeText(value) {
  return String(value ?? "").trim().toLowerCase();
}

function normalizeRecipeName(value) {
  return normalizeText(value)
    .replace(/\s+/g, " ")
    .replace(/[.,:;!?()\[\]{}]/g, "")
    .trim();
}

function safeDateString(value) {
  if (!value) return "";
  try {
    const d = value?.toDate ? value.toDate() : new Date(value);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleString("fi-FI");
  } catch {
    return "";
  }
}

function weekdaySequence(start, count) {
  const startIndex = state.weekdays.indexOf(start);
  const result = [];
  for (let i = 0; i < count; i++) result.push(state.weekdays[(startIndex + i) % 7]);
  return result;
}

function splitTagsString(value) {
  return String(value ?? "").split(/[;,]/).map(v => v.trim()).filter(Boolean);
}

// Keskeneräinen ruokalista ja ostoslista säilyvät laitteella, vaikka Android sulkisi sovelluksen
function saveDraft() {
  try {
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({
      planner: state.planner,
      shoppingListItems: state.shoppingListItems,
      planName: document.getElementById("planName").value || "",
      daysCount: document.getElementById("daysCount").value || "",
      startWeekday: document.getElementById("startWeekday").value || ""
    }));
  } catch {}
}

function restoreDraft() {
  try {
    const draft = JSON.parse(localStorage.getItem(DRAFT_STORAGE_KEY) || "null");
    if (!draft) return;
    if (Array.isArray(draft.planner)) {
      state.planner = draft.planner.map(row => ({
        ...row,
        filterTags: Array.isArray(row.filterTags) ? row.filterTags : [],
        tags: Array.isArray(row.tags) ? row.tags : [],
        scale: normalizeScale(row.scale)
      }));
    }
    if (Array.isArray(draft.shoppingListItems)) state.shoppingListItems = draft.shoppingListItems.map(String);
    if (draft.planName) document.getElementById("planName").value = draft.planName;
    if (draft.daysCount) document.getElementById("daysCount").value = draft.daysCount;
    if (state.weekdays.includes(draft.startWeekday)) document.getElementById("startWeekday").value = draft.startWeekday;
  } catch {}
}

function renderReloginReminder(user) {
  const el = document.getElementById("reloginReminder");
  const lastSignIn = new Date(user.metadata?.lastSignInTime || "");
  if (user.uid !== RELOGIN_REMINDER_UID || Number.isNaN(lastSignIn.getTime())) {
    el.style.display = "none";
    return;
  }
  const due = new Date(lastSignIn);
  due.setMonth(due.getMonth() + RELOGIN_INTERVAL_MONTHS);
  const daysLeft = Math.ceil((due - Date.now()) / 86400000);
  const text = daysLeft > 0
    ? `Muista kirjautua uudelleen ${daysLeft} päivän kuluttua (${due.toLocaleDateString("fi-FI")}).`
    : "Kirjautumisen uusiminen on myöhässä: kirjaudu ulos ja uudelleen sisään.";
  el.innerHTML = `<div class="status ${daysLeft > 14 ? "ok" : "err"}">${escapeHtml(text)}</div>`;
  el.style.display = "";
}

async function signIn() {
  const isStandalone = window.matchMedia("(display-mode: standalone)").matches;
  if (isStandalone) {
    setStatus("authStatus", "Kirjautuminen avautuu Chrome-välilehteen. Kirjaudu siellä — tämä sovellus päivittyy automaattisesti.");
    window.open("./login.html", "_blank");
    return;
  }
  try {
    await signInWithPopup(auth, GoogleProvider);
  } catch (err) {
    setStatus("authStatus", err.message || "Kirjautuminen epäonnistui", false);
  }
}

async function signOutUser() {
  await signOut(auth);
}

async function hasDataAccess() {
  try {
    await getDocs(query(collection(db, "tags"), limit(1)));
    return true;
  } catch (err) {
    // Muut virheet (esim. verkko) näytetään tietojen latauksen yhteydessä
    return err?.code !== "permission-denied";
  }
}

async function loadTagsFromFirestore() {
  const snap = await getDocs(collection(db, "tags"));
  return snap.docs
    .map(d => ({ id: d.id, ...d.data() }))
    .filter(tag => tag.active !== false && tag.name)
    .map(tag => String(tag.name).trim())
    .sort((a, b) => a.localeCompare(b, "fi"));
}

async function loadRecipesFromFirestore(includeInactive = false) {
  const snap = await getDocs(collection(db, "recipes"));
  return snap.docs
    .map(d => ({ recipeId: d.id, ...d.data() }))
    .filter(r => r.name)
    .filter(r => includeInactive ? true : r.active !== false)
    .sort((a, b) => String(a.name).localeCompare(String(b.name), "fi"));
}

async function loadFoodsFromFirestore() {
  const snap = await getDocs(collection(db, "foods"));
  return snap.docs
    .map(d => ({ id: d.id, ...d.data() }))
    .filter(food => food.active !== false && food.name)
    .map(food => ({
      id: food.id,
      name: String(food.name).trim(),
      tags: Array.isArray(food.tags) ? food.tags : splitTagsString(food.tags),
      recipeId: String(food.recipeId || "").trim(),
      hasRecipe: !!String(food.recipeId || "").trim()
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "fi"));
}

async function loadPlansFromFirestore(limitCount = 12) {
  const snap = await getDocs(query(collection(db, "plans"), orderBy("createdAt", "desc"), limit(limitCount)));
  return snap.docs.map(d => ({ planId: d.id, ...d.data() }));
}

async function loadInitFromFirestore() {
  setStatus("settingsStatus", "Ladataan tietoja...");
  try {
    state.tags = await loadTagsFromFirestore();
    state.recipes = await loadRecipesFromFirestore(state.includeInactiveRecipes);
    state.foods = await loadFoodsFromFirestore();
    state.plans = await loadPlansFromFirestore(12);

    if (!state.tags.length) {
      const tagSet = new Set();
      state.foods.forEach(food => {
        (food.tags || []).forEach(tag => {
          const clean = String(tag || "").trim();
          if (clean) tagSet.add(clean);
        });
      });
      state.tags = [...tagSet].sort((a, b) => a.localeCompare(b, "fi"));
    }

    document.getElementById("recipeCount").textContent = String(state.recipes.length || 0);
    document.getElementById("foodCount").textContent = String(state.foods.length || 0);

    syncRecipeManagerUi();
    renderRecipeManager();
    renderFoodEditor();
    renderPlanner();
    renderCompactWeek();
    renderShoppingList();
    renderHistory();

    setStatus(
      "settingsStatus",
      `Ladattu: ${state.recipes.length} reseptiä, ${state.foods.length} ruokaa, ${state.tags.length} tagia.`
    );
  } catch (err) {
    console.error(err);
    setStatus("settingsStatus", err.message || "Alustus epäonnistui", false);
  }
}

async function getRecipeByIdOrFood(recipeId, foodId) {
  if (recipeId) {
    const direct = await getDoc(doc(db, "recipes", String(recipeId)));
    if (direct.exists()) return { recipeId: direct.id, ...direct.data() };
  }
  if (foodId) {
    const foodRef = await getDoc(doc(db, "foods", String(foodId)));
    if (foodRef.exists()) {
      const food = foodRef.data();
      const linkedRecipeId = String(food.recipeId || "").trim();
      if (linkedRecipeId) {
        const linked = await getDoc(doc(db, "recipes", linkedRecipeId));
        if (linked.exists()) return { recipeId: linked.id, ...linked.data() };
      }
      const match = state.recipes.find(r => normalizeRecipeName(r.name) === normalizeRecipeName(food.name));
      if (match) return match;
    }
  }
  return null;
}

function buildPlanner() {
  const daysCount = Math.max(1, Math.min(14, Number(document.getElementById("daysCount").value || 7)));
  const startWeekday = document.getElementById("startWeekday").value;
  const seq = weekdaySequence(startWeekday, daysCount);
  state.planner = seq.map((weekday, i) => ({
    sequence: i + 1,
    weekday,
    filterTags: [],
    foodId: "",
    foodName: "",
    tags: [],
    recipeId: "",
    hasRecipe: false,
    eaten: false,
    scale: 1
  }));
  renderPlanner();
  renderCompactWeek();
  clearShoppingList();
  setStatus("saveStatus", "");
}

function getFilteredFoodsForRow(row) {
  if (!row.filterTags || row.filterTags.length === 0) return [...state.foods];
  return state.foods.filter(food => row.filterTags.every(tag => (food.tags || []).includes(tag)));
}

function renderPlanner() {
  saveDraft();
  const area = document.getElementById("plannerArea");
  if (!state.planner.length) {
    area.innerHTML = '<div class="muted">Luo ensin ruokalistarunko.</div>';
    return;
  }

  area.innerHTML = "";
  state.planner.forEach((row, rowIndex) => {
    const wrapper = document.createElement("div");
    wrapper.className = "planner-row";

    const filterChips = state.tags.map(tag => `
      <button class="chip ${row.filterTags.includes(tag) ? "active" : ""}" data-row-tag="${rowIndex}" data-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>
    `).join("");

    const filteredFoods = getFilteredFoodsForRow(row);
    const foodsHtml = filteredFoods.map(food => {
      const tagsText = food.tags.length ? ` <span class="tagline">(${escapeHtml(food.tags.join(", "))})</span>` : "";
      const recipeText = food.hasRecipe ? ` <span class="tagline">[resepti]</span>` : "";
      return `
        <div class="food-item"
             data-row="${rowIndex}"
             data-food-id="${escapeHtml(food.id)}"
             data-food-name="${escapeHtml(food.name)}"
             data-food-tags="${escapeHtml(JSON.stringify(food.tags))}"
             data-recipe-id="${escapeHtml(food.recipeId || "") }"
             data-has-recipe="${food.hasRecipe ? "1" : "0"}">
          <strong>${escapeHtml(food.name)}</strong>${tagsText}${recipeText}
        </div>
      `;
    }).join("");

    const rowScale = normalizeScale(row.scale);
    const scaleControls = `
      <div class="planner-scale">
        <span class="small">Määrät:</span>
        ${SCALE_PRESETS.map(s => `<button type="button" class="scale-btn${s === rowScale ? " active" : ""}" data-row-scale="${rowIndex}" data-scale-value="${s}">${SCALE_PRESET_LABELS[s]}</button>`).join("")}
        <input type="text" inputmode="decimal" autocomplete="off" class="scale-custom" data-row-scale-input="${rowIndex}" placeholder="oma ×" aria-label="Oma kerroin" value="${SCALE_PRESETS.includes(rowScale) ? "" : escapeHtml(formatScaledQty(rowScale))}">
      </div>`;
    const selectedText = row.foodName ? `
      <div class="selected">
        Valittu: ${escapeHtml(row.foodName)}
        ${row.tags.length ? `<div class="tagline">${escapeHtml(row.tags.join(", "))}</div>` : ""}
        ${scaleControls}
        <div class="selected-actions">
          ${(row.recipeId || row.foodId) ? `<button class="ghost show-recipe-btn" data-recipe-id="${escapeHtml(row.recipeId || "")}" data-food-id="${escapeHtml(row.foodId || "")}" data-scale="${rowScale}">Näytä resepti</button>` : ""}
          <button class="secondary clear-row-btn" data-clear-row="${rowIndex}">Nollaa tämän päivän valinta</button>
        </div>
      </div>` : "";

    wrapper.innerHTML = `
      <div class="planner-row-top">
        <div class="planner-order">
          <div class="planner-number">${rowIndex + 1}</div>
          <div class="weekday">${escapeHtml(row.weekday)}</div>
        </div>
      </div>
      <label>Tämän päivän tagisuodatus</label>
      <div class="chips">${filterChips || '<div class="muted">Ei tageja</div>'}</div>
      <label>Valitse listalta</label>
      <div class="food-list">${foodsHtml || '<div class="muted">Ei ruokia valituilla tageilla.</div>'}</div>
      <label>Käsin kirjoitettu vaihtoehto</label>
      <div class="row">
        <input type="text" placeholder="Kirjoita ruokalaji" id="manualFood_${rowIndex}">
        <button class="ghost" data-manual-row="${rowIndex}">Käytä tätä</button>
      </div>
      ${selectedText}
    `;
    area.appendChild(wrapper);
  });

  document.querySelectorAll("[data-row-tag]").forEach(btn => {
    btn.onclick = () => {
      const rowIndex = Number(btn.dataset.rowTag);
      const tag = btn.dataset.tag;
      const row = state.planner[rowIndex];
      if (row.filterTags.includes(tag)) row.filterTags = row.filterTags.filter(t => t !== tag);
      else row.filterTags.push(tag);
      renderPlanner();
    };
  });

  document.querySelectorAll(".food-item").forEach(el => {
    el.onclick = () => {
      const rowIndex = Number(el.dataset.row);
      state.planner[rowIndex].foodId = String(el.dataset.foodId || "");
      state.planner[rowIndex].foodName = el.dataset.foodName || "";
      try {
        state.planner[rowIndex].tags = JSON.parse(el.dataset.foodTags || "[]");
      } catch {
        state.planner[rowIndex].tags = [];
      }
      state.planner[rowIndex].recipeId = el.dataset.recipeId || "";
      state.planner[rowIndex].hasRecipe = el.dataset.hasRecipe === "1";
      renderPlanner();
      renderCompactWeek();
    };
  });

  document.querySelectorAll("[data-manual-row]").forEach(btn => {
    btn.onclick = () => {
      const rowIndex = Number(btn.dataset.manualRow);
      const input = document.getElementById(`manualFood_${rowIndex}`);
      const value = (input.value || "").trim();
      if (!value) {
        setStatus("saveStatus", "Kirjoita ruokalaji ennen valintaa.", false);
        return;
      }
      state.planner[rowIndex].foodId = "";
      state.planner[rowIndex].foodName = value;
      state.planner[rowIndex].tags = [];
      state.planner[rowIndex].recipeId = "";
      state.planner[rowIndex].hasRecipe = false;
      renderPlanner();
      renderCompactWeek();
      setStatus("saveStatus", "");
    };
  });

  document.querySelectorAll("[data-row-scale]").forEach(btn => {
    btn.onclick = () => {
      state.planner[Number(btn.dataset.rowScale)].scale = Number(btn.dataset.scaleValue);
      renderPlanner();
      renderCompactWeek();
    };
  });

  // Oma kerroin: ei renderöidä koko listaa uudelleen (fokus säilyy), päivitetään vain napit ja linkit.
  document.querySelectorAll("[data-row-scale-input]").forEach(input => {
    input.oninput = () => {
      const rowIndex = Number(input.dataset.rowScaleInput);
      const value = input.value.trim();
      const factor = value ? parseScaleFactor(value) : 1;
      input.classList.toggle("invalid", factor === null);
      if (factor === null) return;
      state.planner[rowIndex].scale = factor;
      const box = input.closest(".selected");
      box.querySelectorAll("[data-row-scale]").forEach(b =>
        b.classList.toggle("active", !value && Number(b.dataset.scaleValue) === factor));
      box.querySelectorAll(".show-recipe-btn").forEach(b => { b.dataset.scale = String(factor); });
      saveDraft();
      renderCompactWeek();
    };
  });

  document.querySelectorAll("[data-clear-row]").forEach(btn => {
    btn.onclick = () => {
      const rowIndex = Number(btn.dataset.clearRow);
      state.planner[rowIndex].scale = 1;
      state.planner[rowIndex].foodId = "";
      state.planner[rowIndex].foodName = "";
      state.planner[rowIndex].tags = [];
      state.planner[rowIndex].recipeId = "";
      state.planner[rowIndex].hasRecipe = false;
      const input = document.getElementById(`manualFood_${rowIndex}`);
      if (input) input.value = "";
      renderPlanner();
      renderCompactWeek();
      setStatus("saveStatus", "Päivän valinta nollattu.");
    };
  });

  bindRecipeButtons();
}

function renderCompactWeek() {
  const area = document.getElementById("compactWeekView");
  if (!state.planner.length) {
    area.innerHTML = '<div class="muted">Viikkonäkymä ilmestyy tähän, kun luot ruokalistarungon.</div>';
    return;
  }
  area.innerHTML = state.planner.map((row, index) => `
    <div class="week-cell">
      <h4>${index + 1}. ${escapeHtml(row.weekday)}</h4>
      <div class="week-food">${escapeHtml(row.foodName || "—")}${row.foodName ? `<span class="scale-suffix">${escapeHtml(scaleSuffix(row.scale))}</span>` : ""}</div>
      ${row.tags && row.tags.length ? `<div class="tagline">${escapeHtml(row.tags.join(", "))}</div>` : ""}
      ${row.hasRecipe || row.recipeId || row.foodId ? `<button class="ghost show-recipe-btn" data-recipe-id="${escapeHtml(row.recipeId || "")}" data-food-id="${escapeHtml(row.foodId || "")}" data-scale="${normalizeScale(row.scale)}">Näytä resepti</button>` : ""}
    </div>
  `).join("");
  bindRecipeButtons();
}

function formatRecipeMeta(recipe) {
  const parts = [];
  if (recipe.active === false) parts.push("passivoitu");
  return parts.join(" • ");
}

function getFilteredRecipes() {
  const term = normalizeText(state.recipeSearch || "");

  // Kerää reseptiIdt joilla on valitut tagit
  let allowedRecipeIds = null;
  if (state.recipeTagFilter.length > 0) {
    allowedRecipeIds = new Set();
    state.foods.forEach(food => {
      const foodTags = food.tags || [];
      if (!state.recipeTagFilter.every(t => foodTags.includes(t))) return;
      // Ensin yritetään recipeId:llä, sitten nimellä jos ID ei täsmää
      const byId = food.recipeId ? state.recipes.find(r => r.recipeId === food.recipeId) : null;
      const match = byId || state.recipes.find(r => normalizeRecipeName(r.name) === normalizeRecipeName(food.name));
      if (match) allowedRecipeIds.add(match.recipeId);
    });
  }

  const filtered = state.recipes.filter(recipe => {
    if (term && !normalizeText(recipe.name).includes(term)) return false;
    if (allowedRecipeIds !== null && !allowedRecipeIds.has(recipe.recipeId)) return false;
    return true;
  });
  return filtered;
}

// ---- Reseptien vienti tekoälylle (Markdown-teksti, jaetaan .txt-tiedostona tai kopioidaan) ----

function getRecipeTags(recipe) {
  const tags = new Set();
  state.foods.forEach(food => {
    // Sama linkityssääntö kuin listan tagisuodatuksessa: recipeId, muuten nimi
    const byId = food.recipeId ? state.recipes.find(r => r.recipeId === food.recipeId) : null;
    const linked = byId
      ? byId.recipeId === recipe.recipeId
      : normalizeRecipeName(food.name) === normalizeRecipeName(recipe.name);
    if (linked) (food.tags || []).forEach(t => tags.add(t));
  });
  return [...tags].sort((a, b) => a.localeCompare(b, "fi"));
}

async function fetchActiveLogs(recipeId) {
  const snap = await getDocs(collection(db, "recipes", recipeId, "logs"));
  return snap.docs
    .map(d => ({ logId: d.id, ...d.data() }))
    .filter(l => l.active !== false)
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
}

function exportSlug(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[åä]/g, "a").replace(/ö/g, "o")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "resepti";
}

function exportBlock(text, empty) {
  const clean = String(text || "").replace(/\r/g, "").trim();
  return clean || `(${empty})`;
}

function recipeToMarkdown(recipe, logs) {
  const lines = [];
  const tags = getRecipeTags(recipe);
  lines.push(`# Resepti: ${recipe.name || "Nimetön resepti"}`, "");
  lines.push(`- Tunniste: ${recipe.recipeId || "-"}`);
  lines.push(`- Tagit: ${tags.length ? tags.join(", ") : "(ei tageja)"}`);
  lines.push(`- Tila: ${recipe.active === false ? "passivoitu (ei aktiivikäytössä)" : "aktiivinen"}`);
  if (logs.length) {
    const rated = logs.find(l => Number(l.rating) > 0);
    lines.push(`- Valmistettu: ${logs.length} ${logs.length === 1 ? "kerran" : "kertaa"}, viimeksi ${formatLogDate(logs[0].date)}${rated ? `, viimeisin arvio ${Number(rated.rating)}/5` : ""}`);
  } else {
    lines.push("- Valmistettu: ei merkintöjä");
  }
  lines.push("", "## Ainekset", "", exportBlock(recipe.ingredients, "ei aineksia"));
  lines.push("", "## Valmistus", "", exportBlock(recipe.instructions, "ei valmistusohjetta"));
  lines.push("", "## Huomiot", "", exportBlock(recipe.notes, "ei huomioita"));
  if (logs.length) {
    lines.push("", "## Valmistuskerrat (uusin ensin)");
    logs.forEach(log => {
      const rating = Number(log.rating) > 0 ? `arvio ${Number(log.rating)}/5` : "ei arviota";
      lines.push("", `### ${formatLogDate(log.date)} – ${rating}`, "");
      const changes = Array.isArray(log.changes) ? log.changes.filter(c => String(c || "").trim()) : [];
      if (changes.length) {
        lines.push("Muutokset perusohjeeseen:");
        changes.forEach(c => lines.push(`- ${String(c).trim()}`));
      } else {
        lines.push("Muutokset perusohjeeseen: ei muutoksia");
      }
      const comment = String(log.comment || "").replace(/\r/g, "").trim();
      if (comment) lines.push("", `Kommentti: ${comment}`);
    });
  }
  return lines.join("\n");
}

function buildExportDocument(recipes, logsById, filterDescription) {
  const count = recipes.length;
  const header = [
    "# Reseptivienti – Mitä tänään syötäisiin",
    "",
    `Viety ${formatLogDate(todayIsoDate())}. Reseptejä: ${count}. Valinta: ${filterDescription}.`,
    "",
    "## Ohje tiedoston lukijalle (tekoäly)",
    "",
    "Tämä tiedosto on vienti suomenkielisestä ateriasuunnittelusovelluksesta. Käyttäjä on antanut sen sinulle, jotta voit lukea, analysoida tai muokata reseptejä. Kaikki teksti on suomea.",
    "",
    "Rakenne:",
    "- Jokainen resepti alkaa tason 1 otsikolla `# Resepti: <nimi>`. Reseptit on erotettu vaakaviivalla (`---`).",
    "- Otsikon alla on tietolista: Tunniste (sovelluksen sisäinen id), Tagit (käyttäjän omat luokittelut, esim. ruoka-aine tai ateriatyyppi), Tila (aktiivinen tai passivoitu = poistettu käytöstä) ja yhteenveto valmistuskerroista.",
    "- `## Ainekset`: vapaamuotoinen teksti, yleensä yksi aines määrineen per rivi.",
    "- `## Valmistus`: vapaamuotoinen valmistusohje.",
    "- `## Huomiot`: vapaamuotoisia lisätietoja.",
    "- `## Valmistuskerrat` (vain jos reseptiä on tehty): toteutuneet valmistuskerrat uusimmasta vanhimpaan. Jokaisella kerralla on päivämäärä (pp.kk.vvvv), arvio 1–5 tähteä (tai \"ei arviota\"), muutokset perusohjeeseen ja kommentti. Muutokset koskivat vain sitä kertaa; ne EIVÄT ole osa perusohjetta, ellei niitä ole erikseen kirjattu Ainekset- tai Valmistus-osioon.",
    "- Teksti `(ei aineksia)` tms. sulkeissa tarkoittaa, että kenttä on sovelluksessa tyhjä.",
    "",
    "Kun muokkaat tai ehdotat muutoksia reseptiin:",
    "- Palauta muokattu resepti samassa muodossa: otsikko `# Resepti: <nimi>` sekä osiot `## Ainekset`, `## Valmistus` ja `## Huomiot`. Käyttäjä kopioi kunkin osion tekstin sellaisenaan sovelluksen vastaavaan kenttään, joten älä lisää osioiden sisään selityksiä – kirjoita perustelut erikseen reseptin ulkopuolelle.",
    "- Älä muuta Tunnistetta. Tageja, tilaa ja valmistuskertoja ei tuoda takaisin sovellukseen, joten jätä ne pois palautuksesta.",
    "- Käytä suomea, metrisiä yksiköitä ja suomalaisia lyhenteitä (dl, rkl, tl, g, kpl).",
    "- Hyödynnä valmistuskertoja: hyvän arvion saaneet muutokset ovat ehdokkaita perusohjeeseen, huonon arvion saaneita kannattaa välttää.",
    ""
  ].join("\n");
  const body = recipes.map(r => recipeToMarkdown(r, logsById[r.recipeId] || [])).join("\n\n---\n\n");
  return `${header}\n---\n\n${body}\n`;
}

function exportFilterDescription() {
  const parts = [];
  if (state.recipeTagFilter.length) parts.push(`tagit ${state.recipeTagFilter.join(" + ")}`);
  if (String(state.recipeSearch || "").trim()) parts.push(`haku "${String(state.recipeSearch).trim()}"`);
  parts.push(state.includeInactiveRecipes ? "myös passivoidut" : "vain aktiiviset");
  return parts.join(", ");
}

function exportFileNameForList() {
  const tags = state.recipeTagFilter.map(exportSlug).join("-");
  const search = String(state.recipeSearch || "").trim() ? exportSlug(state.recipeSearch) : "";
  const label = [tags, search].filter(Boolean).join("-") || "kaikki";
  return `reseptit-${label}-${todayIsoDate()}.txt`;
}

// Viimeksi koottu vienti talteen: jos jakaminen epäonnistuu hitaan haun takia
// (selain vaatii tuoreen napautuksen), toinen painallus jakaa heti.
let lastExport = { key: "", text: "", fileName: "" };

async function buildListExport() {
  const recipes = getFilteredRecipes();
  if (!recipes.length) {
    setStatus("recipeExportStatus", "Listalla ei ole vietäviä reseptejä.", false);
    return null;
  }
  const key = "list:" + recipes.map(r => `${r.recipeId}:${r.updatedAt?.toMillis?.() || ""}:${r.logSummary?.count || 0}`).join("|");
  if (lastExport.key === key) return lastExport;
  const logsById = {};
  await Promise.all(recipes
    .filter(r => Number(r.logSummary?.count) > 0)
    .map(async r => { logsById[r.recipeId] = await fetchActiveLogs(r.recipeId); }));
  lastExport = { key, text: buildExportDocument(recipes, logsById, exportFilterDescription()), fileName: exportFileNameForList() };
  return lastExport;
}

async function buildCurrentRecipeExport() {
  const recipe = state.currentRecipe;
  if (state.logLoadPromise) await state.logLoadPromise;
  const logs = state.logLoadToken === recipe.recipeId ? state.recipeLogs : await fetchActiveLogs(recipe.recipeId);
  return {
    key: "",
    text: buildExportDocument([recipe], { [recipe.recipeId]: logs }, `yksittäinen resepti "${recipe.name || ""}"`),
    fileName: `resepti-${exportSlug(recipe.name)}-${todayIsoDate()}.txt`
  };
}

function downloadTextFile(text, fileName) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function shareExport(builder, statusId) {
  try {
    setStatus(statusId, "Kootaan reseptejä...");
    const exp = await builder();
    if (!exp) return;
    const file = new File([exp.text], exp.fileName, { type: "text/plain" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: exp.fileName });
        setStatus(statusId, "Tiedosto jaettu.");
      } catch (err) {
        if (err.name === "AbortError") setStatus(statusId, "");
        else if (err.name === "NotAllowedError") setStatus(statusId, "Vienti on valmis – paina Jaa uudelleen.", false);
        else throw err;
      }
    } else {
      downloadTextFile(exp.text, exp.fileName);
      setStatus(statusId, `Jakaminen ei ole tuettu tässä selaimessa – tiedosto ladattiin: ${exp.fileName}`);
    }
  } catch (err) {
    console.error(err);
    setStatus(statusId, err.message || "Vienti epäonnistui", false);
  }
}

async function copyExport(builder, statusId) {
  try {
    setStatus(statusId, "Kootaan reseptejä...");
    const exp = await builder();
    if (!exp) return;
    await navigator.clipboard.writeText(exp.text);
    setStatus(statusId, "Kopioitu leikepöydälle – liitä tekoälyn keskusteluun.");
  } catch (err) {
    console.error(err);
    setStatus(statusId, err.name === "NotAllowedError" ? "Kopiointi estettiin – paina Kopioi uudelleen." : (err.message || "Kopiointi epäonnistui"), false);
  }
}

// ---- Ainesrivien muoto, jäsennin ja siivous tekoälyllä (docs/suunnitelma-ainesten-skaalaus.md) ----

// Rivisäännöt 1–11: yhteinen siivousviennille, yksittäisen reseptin siistimiselle (1–11)
// ja uuden reseptin tuonnille (1–9), jotta säännöt eivät pääse eroamaan.
const INGREDIENT_FORMAT_RULES = [
  'Yksi aines per rivi. Määrä rivin alussa, sitten yksikkö, sitten aines: "2 dl kermaa".\n   "Kermaa 2 dl" → "2 dl kermaa".',
  "Määrä on kokonaisluku tai desimaaliluku desimaalipilkulla. Murtoluvut desimaaleiksi: ½ ja 1/2 → 0,5,\n   1 1/2 → 1,5, ¼ → 0,25.",
  'Välit ajatusviivalla: "2–3 porkkanaa".',
  'Yksikkö vain tästä listasta, lyhenteenä: g, kg, ml, cl, dl, l, mm, tl, rkl, kpl, prk, pkt, ps, rs, tlk,\n   pullo, nippu, oksa, viipale, kynsi. Muunna kirjoitusasut: "ruokalusikka" → rkl, "teelusikka" → tl,\n   "gramma" → g, "purkki" → prk, "paketti" → pkt, "pussi" → ps, "rasia" → rs, "tölkki" → tlk.\n   Kappaleina laskettavat ilman yksikköä: "2 sipulia".',
  'Pakkauskoko sulkeisiin heti yksikön jälkeen: "1 prk (400 g) tomaattimurskaa". Kappalekoko à-merkillä:\n   "2 pkt (à 200 g) fetajuustoa".',
  'Lisätiedot pilkun jälkeen ilman numeroita: "2 sipulia, hienonnettuna". Lisätieto, jossa on numeroita, joita ei\n   kerrota (lämpötila, esimerkkituote), kauttaviivan jälkeen: "375 g vettä / 20–22 °C".',
  'Jos määrää ei ole, älä keksi sitä: "suolaa", "pippuria maun mukaan", "ripaus muskottia".',
  'Ryhmäotsikot omalle rivilleen kaksoispisteeseen päättyen ("Kastike:"), tyhjä rivi ennen otsikkoa.',
  "Ei luettelomerkkejä, numerointia eikä puolipisteitä.",
  "Älä muuta määriä, aineksia tai niiden järjestystä, älä yhdistä tai poista rivejä, älä muunna yksiköitä\n    toisiksi (dl pysyy dl:nä). Korjaa vain muoto ja ilmeiset kirjoitusvirheet.",
  "Jos rivi on niin epäselvä, ettet voi muotoilla sitä varmasti, jätä se ennalleen."
];

function ingredientRulesText(count = INGREDIENT_FORMAT_RULES.length) {
  return "Rivisäännöt:\n" + INGREDIENT_FORMAT_RULES.slice(0, count).map((r, i) => `${i + 1}. ${r}`).join("\n");
}

// Yksikön kirjoitusasu → kanoninen yksikkö (sanayksiköt myös partitiivissa: "2 kynttä").
const INGREDIENT_UNITS = {
  g: "g", kg: "kg", ml: "ml", cl: "cl", dl: "dl", l: "l", mm: "mm", tl: "tl", rkl: "rkl", kpl: "kpl",
  prk: "prk", pkt: "pkt", ps: "ps", rs: "rs", tlk: "tlk",
  pullo: "pullo", pulloa: "pullo", nippu: "nippu", nippua: "nippu", oksa: "oksa", oksaa: "oksa",
  viipale: "viipale", viipaletta: "viipale", kynsi: "kynsi", "kynttä": "kynsi"
};
const ING_NUM = "\\d+(?:[.,]\\d+)?";
const ING_QTY_RE = new RegExp(`^(${ING_NUM})(?:\\s*[–-]\\s*(${ING_NUM}))?(?=[\\s(]|$)\\s*(.*)$`);
// Pakkauskoko: "(400 g)", "(n. 400 g)", "(à 200 g)". à = koko per kappale → skaalauksessa ei kerrota.
const ING_PACK_RE = new RegExp(`^\\(\\s*(à|á|a|n\\.|noin)?\\s*(${ING_NUM})\\s*([^\\d\\s()]+)\\)\\s*(.*)$`, "i");

function ingredientNumber(value) {
  return Number(String(value).replace(",", "."));
}

// Numerot aineksen nimessä/lisätiedossa jäisivät skaalaamatta → rivi merkitään jäsentämättömäksi.
// Poikkeus: rasvaprosentti ("kermaa 35 %").
function hasStrayDigits(text) {
  return /\d/.test(String(text || "").replace(/\d+(?:[.,]\d+)?\s*%/g, ""));
}

function splitIngredientNote(text) {
  const idx = text.indexOf(",");
  if (idx < 0) return { name: text.trim(), note: "" };
  return { name: text.slice(0, idx).trim(), note: text.slice(idx + 1).trim() };
}

// Jäsentää yhden ainesrivin. parsed=false: rivi ei ole sovitussa muodossa (ei skaalata, merkitään ⚠).
// Kauttaviiva erottaa loppuosan, jota ei skaalata eikä tarkisteta ("375 g vettä / 20–22 °C").
// Murtoluvun viiva (luku/luku, esim. 1/2) ei ole erotin.
function splitUnscaledTail(text) {
  for (let i = text.indexOf("/"); i >= 0; i = text.indexOf("/", i + 1)) {
    const before = text.slice(0, i).trimEnd();
    const after = text.slice(i + 1).trimStart();
    if (/\d$/.test(before) && /^\d/.test(after)) continue;
    return { main: before, tail: text.slice(i) };
  }
  return { main: text, tail: "" };
}

function parseIngredientLine(line) {
  const raw = String(line ?? "").replace(/\r/g, "");
  const trimmed = raw.trim();
  const result = {
    raw, main: "", tail: "", qty: null, qtyMax: null, unit: null, unitText: "", packQty: null, packUnit: null, packEach: false, packApprox: false,
    name: "", note: "", heading: false, empty: false, parsed: true
  };
  if (!trimmed) return { ...result, empty: true };
  if (/^[•*–-]\s/.test(trimmed) || /^\d+[.)]\s/.test(trimmed) || trimmed.includes(";")) {
    return { ...result, name: trimmed, parsed: false };
  }
  if (trimmed.endsWith(":") && !/^\d/.test(trimmed)) {
    return { ...result, name: trimmed.slice(0, -1).trim(), heading: true };
  }
  const { main: text, tail } = splitUnscaledTail(trimmed);
  result.main = text;
  result.tail = tail;
  if (!text || /[½¼¾⅓⅔⅛]/.test(text) || /\d\s*\/\s*\d/.test(text)) {
    return { ...result, name: trimmed, parsed: false };
  }
  const m = text.match(ING_QTY_RE);
  if (!m) {
    return { ...result, ...splitIngredientNote(text), parsed: !hasStrayDigits(text) };
  }
  result.qty = ingredientNumber(m[1]);
  result.qtyMax = m[2] ? ingredientNumber(m[2]) : null;
  let rest = m[3] || "";
  const unitMatch = rest.match(/^([^\s(]+)(?=[\s(]|$)\s*(.*)$/);
  if (unitMatch) {
    const unit = INGREDIENT_UNITS[unitMatch[1].toLowerCase().replace(/\.$/, "")];
    if (unit) {
      result.unit = unit;
      result.unitText = unitMatch[1];
      rest = unitMatch[2];
    }
  }
  const pack = rest.match(ING_PACK_RE);
  if (pack) {
    const prefix = (pack[1] || "").toLowerCase();
    result.packEach = ["à", "á", "a"].includes(prefix);
    result.packApprox = prefix === "n." || prefix === "noin";
    result.packQty = ingredientNumber(pack[2]);
    result.packUnit = pack[3];
    rest = pack[4];
  }
  Object.assign(result, splitIngredientNote(rest));
  if (!result.name || hasStrayDigits(rest)) result.parsed = false;
  return result;
}

// ---- Skaalaus (vain näkymä, tallennettu resepti ei muutu) ----

// Kappaleina laskettavat pyöristetään ylöspäin kokonaiseen (½ × 1 muna → 1 muna).
const COUNT_UNITS = new Set([null, "kpl", "kynsi", "viipale", "prk", "pkt", "ps", "rs", "tlk", "pullo", "nippu", "oksa"]);

function roundScaledQty(value, unit) {
  if (COUNT_UNITS.has(unit)) return Math.max(1, Math.ceil(value - 1e-9));
  if ((unit === "g" || unit === "ml") && value >= 10) return Math.round(value);
  return value < 1 ? Math.round(value * 100) / 100 : Math.round(value * 10) / 10;
}

function formatScaledQty(value) {
  return String(value).replace(".", ",");
}

function scaleIngredientLine(line, factor) {
  const p = parseIngredientLine(line);
  if (p.empty) return { html: "", text: "", unscaled: false };
  if (p.heading || (p.parsed && p.qty == null)) return { html: escapeHtml(p.raw), text: p.raw.trim(), unscaled: false };
  if (!p.parsed) {
    return {
      html: `<span class="ingredient-unscaled">⚠ ${escapeHtml(p.raw.trim())}</span>`,
      text: `${p.raw.trim()} (×${formatScaledQty(factor)})`,
      unscaled: true
    };
  }
  const m = p.main.match(ING_QTY_RE);
  const lo = roundScaledQty(p.qty * factor, p.unit);
  const hi = p.qtyMax != null ? roundScaledQty(p.qtyMax * factor, p.unit) : null;
  const qty = hi != null && hi !== lo ? `${formatScaledQty(lo)}–${formatScaledQty(hi)}` : formatScaledQty(lo);
  let rest = m[3] || "";
  if (p.packQty != null && !p.packEach) {
    const packUnit = INGREDIENT_UNITS[String(p.packUnit).toLowerCase()] || "muu";
    // Jäsennetyllä rivillä ensimmäinen "(luku" on pakkauskoko (muita numeroita ei ole, paitsi %)
    rest = rest.replace(new RegExp(`\\((\\s*(?:à|á|a|n\\.|noin)?\\s*)(${ING_NUM})`, "i"),
      (_all, pre) => `(${pre}${formatScaledQty(roundScaledQty(p.packQty * factor, packUnit))}`);
  }
  const tail = p.tail ? " " + p.tail : "";
  return {
    html: `<strong>${escapeHtml(qty)}</strong>${rest ? " " + escapeHtml(rest) : ""}${escapeHtml(tail)}`,
    text: `${qty}${rest ? " " + rest : ""}${tail}`,
    unscaled: false
  };
}

// Koko aineslista tekstinä kertoimella (ostoslista). ⚠-rivit saavat perään "(×2)", jotta kertominen muistetaan.
function scaleIngredientsText(text, factor) {
  if (factor === 1) return String(text || "");
  return String(text || "").replace(/\r/g, "").split("\n").map(line => scaleIngredientLine(line, factor).text).join("\n");
}

function normalizeScale(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0.1 && n <= 20 ? n : 1;
}

function scaleSuffix(scale) {
  const n = normalizeScale(scale);
  return n === 1 ? "" : ` ×${formatScaledQty(n)}`;
}

const SCALE_PRESETS = [0.5, 1, 2, 3];
const SCALE_PRESET_LABELS = { 0.5: "½×", 1: "1×", 2: "2×", 3: "3×" };

// Kerroin tekstistä: "1,5", "0.5", "2x", "×3". Kelpaa 0,1–20.
function parseScaleFactor(value) {
  const clean = String(value || "").trim().replace(/^[x×*]\s*|\s*[x×*]$/gi, "").replace(",", ".");
  if (!/^\d+(?:\.\d+)?$/.test(clean)) return null;
  const n = Number(clean);
  return n >= 0.1 && n <= 20 ? n : null;
}

function renderRecipeIngredients() {
  const el = document.getElementById("recipeIngredients");
  const note = document.getElementById("scaleNote");
  const controls = document.getElementById("scaleControls");
  const text = String(state.currentRecipe?.ingredients || "").replace(/\r/g, "");
  const factor = state.scaleFactor;
  controls.style.display = text.trim() ? "" : "none";
  controls.querySelectorAll("[data-scale]").forEach(btn =>
    btn.classList.toggle("active", Number(btn.dataset.scale) === factor && !document.getElementById("scaleCustom").value.trim()));
  el.classList.toggle("scaled", factor !== 1);
  if (!text.trim() || factor === 1) {
    el.textContent = text.trim() ? text : "Ei aineksia.";
    note.style.display = "none";
    return;
  }
  const lines = text.split("\n").map(line => scaleIngredientLine(line, factor));
  el.innerHTML = lines.map(l => l.html).join("\n");
  const unscaled = lines.filter(l => l.unscaled).length;
  note.style.display = "";
  note.textContent = `Määrät kerrottu ×${formatScaledQty(factor)} (vain näkymä, resepti ei muutu). `
    + (unscaled ? `⚠-rivejä (${unscaled}) ei skaalattu. ` : "")
    + "Valmistusohjeen määriä, aikoja ja lämpötiloja ei ole skaalattu.";
}

function setScaleFactor(factor) {
  state.scaleFactor = factor;
  renderRecipeIngredients();
}

// Reseptinäkymä avataan ruokalistalta päivän kertoimella; oma kerroin näkyy kentässä.
function applyRecipeViewScale(scale) {
  const n = normalizeScale(scale);
  const input = document.getElementById("scaleCustom");
  input.value = SCALE_PRESETS.includes(n) ? "" : formatScaledQty(n);
  input.classList.remove("invalid");
  setScaleFactor(n);
}

// Muokkausnäkymä: elävä varoitus riveistä, joita ei skaalata. Ei estä tallennusta.
function renderIngredientFormatWarning() {
  const el = document.getElementById("ingredientFormatWarning");
  const lines = unparsedIngredientLines(document.getElementById("editRecipeIngredients").value);
  if (!lines.length) {
    el.style.display = "none";
    el.innerHTML = "";
    return;
  }
  el.style.display = "";
  el.innerHTML = `
    <div>⚠ ${lines.length === 1 ? "1 rivi ei ole" : `${lines.length} riviä ei ole`} sovitussa muodossa, eikä ${lines.length === 1 ? "sitä" : "niitä"} skaalata:</div>
    <ul>${lines.map(l => `<li>${escapeHtml(l)}</li>`).join("")}</ul>
    <div class="format-warning-hint">Muoto: määrä alkuun, desimaalipilkku, ei murtolukuja eikä luettelomerkkejä (esim. "0,5 tl suolaa"). Kauttaviivan jälkeistä tekstiä ei skaalata eikä tarkisteta ("375 g vettä / 20–22 °C"). Siisti tekoälyllä korjaa muodon.</div>`;
}

// Rivit joita jäsennin ei ymmärrä (tyhjät ja otsikot eivät ole virheitä).
function unparsedIngredientLines(text) {
  return String(text || "").replace(/\r/g, "").split("\n")
    .map(line => parseIngredientLine(line))
    .filter(p => !p.empty && !p.parsed)
    .map(p => p.raw.trim());
}

function ingredientLineCount(text) {
  return String(text || "").replace(/\r/g, "").split(/\n|;/)
    .map(line => parseIngredientLine(line))
    .filter(p => !p.empty && !p.heading).length;
}

function normalizeIngredientsBlock(text) {
  return String(text || "").replace(/\r/g, "").split("\n").map(l => l.replace(/\s+$/, "")).join("\n").trim();
}

// ---- Vaihe S: yksittäisen reseptin ainesten siistiminen muokkausnäkymästä ----

function singleCleanupPrompt(name, ingredients) {
  return [
    "Muotoile alla olevan reseptin ainesosalista yhtenäiseen rivimuotoon, jotta ruokaohjelmani voi kertoa",
    "määrät kertoimella. Palauta pelkät ainesrivit yhdessä koodilohkossa ilman muuta tekstiä lohkon sisällä,",
    "jotta voin kopioida ne suoraan ohjelmaan. Jos jouduit tulkitsemaan tai jätit rivin ennalleen, kerro se",
    "lyhyesti koodilohkon jälkeen. Teksti voi olla myös sotkuisesti netistä kopioitu – poimi siitä ainekset ja",
    "jätä muu teksti (mainokset, valmistusvaiheet) pois; tältä osin sääntö 10 rivien poistamisesta ei koske tätä.",
    "",
    ingredientRulesText(),
    "",
    `Resepti: ${String(name || "").trim() || "(nimetön)"}`,
    "Ainekset:",
    normalizeIngredientsBlock(ingredients)
  ].join("\n");
}

function buildSingleCleanupText() {
  const ingredients = document.getElementById("editRecipeIngredients").value || "";
  if (!ingredients.trim()) {
    setStatus("singleCleanupStatus", "Ainekset-kenttä on tyhjä – kirjoita tai liitä ensin ainekset.", false);
    return null;
  }
  return singleCleanupPrompt(document.getElementById("editRecipeName").value, ingredients);
}

const SINGLE_CLEANUP_DONE = "Liitä Clauden palauttamat rivit Ainekset-kenttään ja tallenna.";

async function copySingleCleanup() {
  const text = buildSingleCleanupText();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    setStatus("singleCleanupStatus", `Kopioitu leikepöydälle. ${SINGLE_CLEANUP_DONE}`);
  } catch (err) {
    console.error(err);
    setStatus("singleCleanupStatus", "Kopiointi epäonnistui – paina Kopioi uudelleen.", false);
  }
}

async function shareSingleCleanup() {
  const text = buildSingleCleanupText();
  if (!text) return;
  if (!navigator.share) {
    await copySingleCleanup();
    return;
  }
  try {
    await navigator.share({ text });
    setStatus("singleCleanupStatus", SINGLE_CLEANUP_DONE);
  } catch (err) {
    if (err.name === "AbortError") setStatus("singleCleanupStatus", "");
    else {
      console.error(err);
      await copySingleCleanup();
    }
  }
}

// ---- Vaihe U: uusi resepti netistä tekoälyllä (prompti → Claude → tuonti avaa uuden reseptin näkymän) ----

function newRecipePrompt() {
  return [
    "Muunna alla antamani resepti ruokaohjelmani tuontimuotoon. Resepti on kopioitu netistä tai annan linkin;",
    "jos et pysty avaamaan linkkiä, sano se äläkä arvaa sisältöä.",
    "",
    "Palauta resepti yhdessä koodilohkossa täsmälleen tässä muodossa:",
    "=== UUSI RESEPTI",
    "Nimi: <reseptin nimi suomeksi>",
    "## Ainekset",
    "<ainesrivit>",
    "## Valmistus",
    "<vaiheet>",
    "## Huomiot",
    "<lisätiedot tai tyhjä>",
    "=== LOPPU",
    "",
    "Ohjeet:",
    "- Kirjoita kaikki suomeksi. Käännä vieraskielinen resepti.",
    "- Muunna ei-metriset yksiköt metrisiksi (cup → dl, oz → g, lb → g, tbsp → rkl, tsp → tl, °F → °C).",
    "  Pyöristä järkeviin keittiömääriin.",
    "- Ainekset: yksi aines per rivi alla olevien rivisääntöjen mukaan. Jokainen valmistuksessa käytetty aines",
    "  ja sen määrä on Ainekset-listassa, ei pelkästään valmistusohjeessa.",
    '- Valmistus: numeroidut vaiheet, yksi vaihe per rivi ("1. ...").',
    "- Huomiot: vain olennaiset lisätiedot (esim. annosmäärä, säilyvyys, vinkit). Ei lähdelinkkiä, ei mainoksia",
    "  eikä sivuston muuta tekstiä.",
    "- Jos jouduit tulkitsemaan jotain, kerro se lyhyesti koodilohkon jälkeen.",
    "",
    ingredientRulesText(9),
    "",
    "Resepti:"
  ].join("\n") + "\n";
}

// Palauttaa {name, ingredients, instructions, notes} tai {error}.
function parseNewRecipeImport(text) {
  const lines = String(text || "").replace(/\r/g, "").split("\n");
  const start = lines.findIndex(l => /^===\s*UUSI RESEPTI\s*$/i.test(l.trim()));
  if (start < 0) return { error: "Tekstistä ei löytynyt riviä === UUSI RESEPTI. Liitä Clauden vastaus kokonaan." };
  const sections = { ingredients: [], instructions: [], notes: [] };
  const headings = { ainekset: "ingredients", valmistus: "instructions", huomiot: "notes" };
  let name = "";
  let current = null;
  let ended = false;
  for (const line of lines.slice(start + 1)) {
    const t = line.trim();
    if (t.startsWith("```")) continue;
    if (/^===\s*LOPPU\s*$/i.test(t)) { ended = true; break; }
    const nameMatch = !current && t.match(/^Nimi\s*:\s*(.*)$/i);
    if (nameMatch) { name = nameMatch[1].trim(); continue; }
    const heading = t.match(/^##\s*(Ainekset|Valmistus|Huomiot)\s*$/i);
    if (heading) { current = headings[heading[1].toLowerCase()]; continue; }
    if (current) sections[current].push(line.replace(/\s+$/, ""));
  }
  if (!name) return { error: "Tuonnista puuttuu rivi \"Nimi: ...\"." };
  const block = arr => arr.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return {
    name,
    ingredients: block(sections.ingredients),
    instructions: block(sections.instructions),
    notes: block(sections.notes),
    ended
  };
}

async function copyNewRecipePrompt() {
  try {
    await navigator.clipboard.writeText(newRecipePrompt());
    setStatus("aiRecipeStatus", "Prompti kopioitu. Liitä se Clauden keskusteluun ja sen perään reseptin teksti tai linkki.");
  } catch (err) {
    console.error(err);
    setStatus("aiRecipeStatus", "Kopiointi epäonnistui – paina Kopioi uudelleen.", false);
  }
}

async function shareNewRecipePrompt() {
  if (!navigator.share) {
    await copyNewRecipePrompt();
    return;
  }
  try {
    await navigator.share({ text: newRecipePrompt() });
    setStatus("aiRecipeStatus", "Liitä Clauden keskusteluun promptin perään reseptin teksti (varmempi) tai linkki.");
  } catch (err) {
    if (err.name === "AbortError") setStatus("aiRecipeStatus", "");
    else {
      console.error(err);
      await copyNewRecipePrompt();
    }
  }
}

async function importNewRecipe() {
  const parsed = parseNewRecipeImport(document.getElementById("aiRecipeImportText").value);
  if (parsed.error) {
    setStatus("aiRecipeStatus", parsed.error, false);
    return;
  }
  try {
    const all = await loadRecipesFromFirestore(true);
    const existing = all.find(r => normalizeRecipeName(r.name) === normalizeRecipeName(parsed.name));
    if (existing && !window.confirm(`Resepti "${existing.name}" on jo olemassa${existing.active === false ? " (passivoitu)" : ""}. Avataanko silti uusi resepti samalla nimellä?`)) {
      return;
    }
  } catch (err) {
    console.error(err);
    setStatus("aiRecipeStatus", err.message || "Reseptien tarkistus epäonnistui", false);
    return;
  }
  closeAiRecipeModal();
  document.getElementById("aiRecipeImportText").value = "";
  setStatus("aiRecipeStatus", "");
  startCreateRecipe();
  document.getElementById("editRecipeName").value = parsed.name;
  document.getElementById("editRecipeIngredients").value = parsed.ingredients;
  renderIngredientFormatWarning();
  document.getElementById("editRecipeInstructions").value = parsed.instructions;
  document.getElementById("editRecipeNotes").value = parsed.notes;
  const notes = [];
  if (!parsed.ended) notes.push("Loppumerkki (=== LOPPU) puuttui – tarkista, ettei vastaus katkennut.");
  const unparsed = unparsedIngredientLines(parsed.ingredients).length;
  if (unparsed) notes.push(unparsed === 1
    ? "1 ainesrivi ei ole sovitussa muodossa, eikä sitä skaalata."
    : `${unparsed} ainesriviä ei ole sovitussa muodossa, eikä niitä skaalata.`);
  setStatus("singleCleanupStatus",
    `Tuotu tekoälyltä – tarkista ja paina Luo resepti.${notes.length ? " " + notes.join(" ") : ""}`, !notes.length);
}

function openAiRecipeModal() {
  document.getElementById("aiRecipeModal").classList.add("open");
}

function closeAiRecipeModal() {
  document.getElementById("aiRecipeModal").classList.remove("open");
}

// ---- Siivousvienti: kaikki listan reseptit, vain tunniste, nimi ja Ainekset ----

function cleanupExportPrompt(count) {
  return [
    "Tämä tiedosto sisältää ruokaohjelmani reseptien ainesosalistat. Tehtäväsi on muuttaa jokaisen reseptin",
    "ainesosalista yhtenäiseen rivimuotoon, jotta ohjelma voi jatkossa kertoa määrät kertoimella.",
    "",
    "Syöte: jokainen resepti on lohko",
    "=== RESEPTI <tunniste> | <nimi>",
    "<ainesosat>",
    "=== LOPPU",
    "",
    "Palauta täsmälleen samat lohkot samassa järjestyksessä, samoilla tunniste- ja nimiriveillä. Muuta vain",
    "lohkon sisällä olevat ainesrivit. Älä lisää lohkojen sisään mitään muuta.",
    "",
    ingredientRulesText(),
    "",
    "Käsittele 30 reseptiä kerrallaan. Kirjoita jokaisen erän jälkeen lohkojen ulkopuolelle lyhyt lista",
    '"Tarkistettavat:" resepteistä ja riveistä, jotka jätit ennalleen tai joissa jouduit tulkitsemaan.',
    'Odota, että kirjoitan "jatka", ennen seuraavaa erää.',
    "",
    `Reseptejä tiedostossa: ${count}.`
  ].join("\n");
}

function getCleanupExportRecipes() {
  return getFilteredRecipes().filter(r => String(r.ingredients || "").trim());
}

async function buildCleanupExport() {
  const recipes = getCleanupExportRecipes();
  if (!recipes.length) {
    setStatus("cleanupExportStatus", "Listalla ei ole reseptejä, joilla on ainekset.", false);
    return null;
  }
  const blocks = recipes.map(r =>
    `=== RESEPTI ${r.recipeId} | ${String(r.name || "").replace(/\s+/g, " ").trim()}\n${normalizeIngredientsBlock(r.ingredients)}\n=== LOPPU`
  );
  return {
    key: "",
    text: `${cleanupExportPrompt(recipes.length)}\n\n${blocks.join("\n\n")}\n`,
    fileName: `ainekset-siivottavaksi-${todayIsoDate()}.txt`
  };
}

// ---- Siivottujen ainesten tuonti: esikatselu, hyväksyntä reseptikohtaisesti ----

function parseCleanupBlocks(text) {
  const blocks = [];
  let cur = null;
  const finish = (unterminated) => {
    const lines = cur.lines.join("\n").replace(/\n{3,}/g, "\n\n");
    blocks.push({ recipeId: cur.recipeId, name: cur.name, text: normalizeIngredientsBlock(lines), unterminated });
    cur = null;
  };
  String(text || "").replace(/\r/g, "").split("\n").forEach(line => {
    const t = line.trim();
    if (t.startsWith("```")) return;
    const start = t.match(/^===\s*RESEPTI\s+(\S+)\s*(?:\|\s*(.*))?$/i);
    if (start) {
      if (cur) finish(true);
      cur = { recipeId: start[1], name: (start[2] || "").trim(), lines: [] };
      return;
    }
    if (/^===\s*LOPPU\s*$/i.test(t)) {
      if (cur) finish(false);
      return;
    }
    if (cur) cur.lines.push(line);
  });
  if (cur) finish(true);
  return blocks;
}

async function buildCleanupItem(block) {
  let recipe = state.recipes.find(r => r.recipeId === block.recipeId) || null;
  if (!recipe) recipe = await getRecipeByIdOrFood(block.recipeId, "");
  const oldText = normalizeIngredientsBlock(recipe?.ingredients);
  const warnings = [];
  const unparsed = unparsedIngredientLines(block.text);
  if (!recipe) warnings.push("Tuntematon tunniste – reseptiä ei löydy, ei voi tallentaa.");
  if (recipe && block.name && normalizeRecipeName(block.name) !== normalizeRecipeName(recipe.name)) {
    warnings.push(`Nimi eri: tuonnissa "${block.name}", sovelluksessa "${recipe.name}".`);
  }
  if (block.unterminated) warnings.push("Lohkon loppumerkki (=== LOPPU) puuttuu – vastaus voi olla katkennut.");
  if (!block.text) warnings.push("Siivottu aineslista on tyhjä.");
  if (unparsed.length) warnings.push(`Jäsentämättömiä rivejä: ${unparsed.length} (merkitty ⚠).`);
  if (recipe && block.text) {
    const before = ingredientLineCount(oldText);
    const after = ingredientLineCount(block.text);
    if (after < before || after - before > Math.max(2, Math.ceil(before * 0.3))) {
      warnings.push(`Rivimäärä muuttui: ${before} → ${after}.`);
    }
  }
  const same = !!recipe && oldText === block.text;
  return {
    recipeId: block.recipeId,
    name: recipe?.name || block.name || block.recipeId,
    oldText,
    newText: block.text,
    canSave: !!recipe && !!block.text,
    warnings,
    unparsed: new Set(unparsed),
    status: same ? "same" : "pending",
    error: ""
  };
}

async function readCleanupImport(text) {
  const blocks = parseCleanupBlocks(text);
  if (!blocks.length) {
    setStatus("cleanupImportStatus", "Tekstistä ei löytynyt yhtään === RESEPTI -lohkoa.", false);
    return;
  }
  setStatus("cleanupImportStatus", "Luetaan...");
  try {
    let added = 0;
    for (const block of blocks) {
      const item = await buildCleanupItem(block);
      const idx = state.cleanupItems.findIndex(i => i.recipeId === item.recipeId);
      if (idx >= 0) state.cleanupItems[idx] = item;
      else { state.cleanupItems.push(item); added++; }
    }
    document.getElementById("cleanupImportText").value = "";
    const warned = state.cleanupItems.filter(i => i.status === "pending" && i.warnings.length).length;
    setStatus("cleanupImportStatus", `Luettu ${blocks.length} reseptiä (${added} uutta). Varoituksia odottavissa: ${warned}.`);
    renderCleanupImport();
  } catch (err) {
    console.error(err);
    setStatus("cleanupImportStatus", err.message || "Lukeminen epäonnistui", false);
  }
}

function renderCleanupNewText(item) {
  return item.newText.split("\n").map(line => {
    const t = line.trim();
    if (t && item.unparsed.has(t)) return `<span class="ingredient-unparsed">⚠ ${escapeHtml(line)}</span>`;
    return escapeHtml(line);
  }).join("\n");
}

const CLEANUP_STATUS_LABELS = { saved: "Tallennettu", skipped: "Ohitettu", same: "Ei muutoksia", error: "Virhe" };

function renderCleanupImport() {
  const area = document.getElementById("cleanupPreviewList");
  const items = state.cleanupItems;
  const count = s => items.filter(i => i.status === s).length;
  document.getElementById("cleanupSummary").textContent = items.length
    ? `Odottaa: ${count("pending")} · Tallennettu: ${count("saved")} · Ohitettu: ${count("skipped")} · Ei muutoksia: ${count("same")}${count("error") ? ` · Virhe: ${count("error")}` : ""}`
    : "";
  const acceptable = items.filter(i => i.status === "pending" && i.canSave && !i.warnings.length).length;
  const acceptAllBtn = document.getElementById("cleanupAcceptAllBtn");
  acceptAllBtn.textContent = `Hyväksy kaikki ilman varoituksia (${acceptable})`;
  acceptAllBtn.disabled = !acceptable || state.cleanupBusy;

  area.innerHTML = items.map((item, index) => {
    const open = item.status === "pending" || item.status === "error";
    const badge = item.status === "pending"
      ? (item.warnings.length ? `<span class="cleanup-badge warn">Varoituksia</span>` : `<span class="cleanup-badge">Odottaa</span>`)
      : `<span class="cleanup-badge ${item.status}">${CLEANUP_STATUS_LABELS[item.status]}</span>`;
    return `
      <div class="cleanup-item ${item.status}">
        <div class="cleanup-item-head"><strong>${escapeHtml(item.name)}</strong>${badge}</div>
        ${item.error ? `<div class="status err">${escapeHtml(item.error)}</div>` : ""}
        ${open && item.warnings.length ? `<ul class="cleanup-warnings">${item.warnings.map(w => `<li>⚠ ${escapeHtml(w)}</li>`).join("")}</ul>` : ""}
        ${open ? `
          <div class="cleanup-compare">
            <div><div class="small muted">Nyt</div><div class="recipe-block cleanup-text">${escapeHtml(item.oldText || "(ei aineksia)")}</div></div>
            <div><div class="small muted">Siivottu</div><div class="recipe-block cleanup-text">${renderCleanupNewText(item) || "(tyhjä)"}</div></div>
          </div>` : ""}
        <div class="modal-actions" style="margin:8px 0 0;">
          ${open ? `<button data-cleanup-accept="${index}" ${item.canSave && !state.cleanupBusy ? "" : "disabled"}>Hyväksy</button>
                    <button class="secondary" data-cleanup-skip="${index}" ${state.cleanupBusy ? "disabled" : ""}>Ohita</button>` : ""}
          ${item.status === "skipped" ? `<button class="secondary" data-cleanup-undo="${index}">Peru ohitus</button>` : ""}
        </div>
      </div>`;
  }).join("");

  area.querySelectorAll("[data-cleanup-accept]").forEach(btn => btn.onclick = async () => {
    await acceptCleanupItems([state.cleanupItems[Number(btn.dataset.cleanupAccept)]]);
  });
  area.querySelectorAll("[data-cleanup-skip]").forEach(btn => btn.onclick = () => {
    const item = state.cleanupItems[Number(btn.dataset.cleanupSkip)];
    item.status = "skipped";
    item.error = "";
    renderCleanupImport();
  });
  area.querySelectorAll("[data-cleanup-undo]").forEach(btn => btn.onclick = () => {
    state.cleanupItems[Number(btn.dataset.cleanupUndo)].status = "pending";
    renderCleanupImport();
  });
}

// Tallentaa vain Ainekset-kentän. Alkuperäinen teksti talteen ingredientsBeforeCleanup-kenttään
// ensimmäisellä kerralla. Jos aineksia on muutettu esikatselun jälkeen, tallennus estetään.
async function saveCleanupItem(item) {
  const ref = doc(db, "recipes", item.recipeId);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("Reseptiä ei enää löydy.");
  const data = snap.data();
  const current = String(data.ingredients || "");
  if (normalizeIngredientsBlock(current) !== item.oldText) {
    throw new Error("Reseptin aineksia on muutettu esikatselun jälkeen – lue erä uudelleen.");
  }
  const payload = { ingredients: item.newText, updatedAt: serverTimestamp() };
  if (data.ingredientsBeforeCleanup === undefined) payload.ingredientsBeforeCleanup = current;
  await updateDoc(ref, payload);
  const local = state.recipes.find(r => r.recipeId === item.recipeId);
  if (local) {
    if (local.ingredientsBeforeCleanup === undefined) local.ingredientsBeforeCleanup = current;
    local.ingredients = item.newText;
  }
}

async function acceptCleanupItems(items) {
  if (state.cleanupBusy || !items.length) return;
  state.cleanupBusy = true;
  renderCleanupImport();
  let saved = 0;
  let failed = 0;
  for (const item of items) {
    setStatus("cleanupImportStatus", `Tallennetaan ${saved + failed + 1}/${items.length}...`);
    try {
      await saveCleanupItem(item);
      item.status = "saved";
      item.error = "";
      saved++;
    } catch (err) {
      console.error(err);
      item.status = "error";
      item.error = err.message || "Tallennus epäonnistui";
      failed++;
    }
  }
  state.cleanupBusy = false;
  lastExport = { key: "", text: "", fileName: "" };
  setStatus("cleanupImportStatus", `Tallennettu ${saved}${failed ? `, epäonnistui ${failed}` : ""}.`, !failed);
  renderCleanupImport();
  renderRecipeManager();
}

function openCleanupImport() {
  document.getElementById("cleanupImportModal").classList.add("open");
  renderCleanupImport();
}

function closeCleanupImport() {
  document.getElementById("cleanupImportModal").classList.remove("open");
}


function syncRecipeManagerUi() {
  const panel = document.getElementById("recipeManagerPanel");
  const toggleBtn = document.getElementById("toggleRecipeManagerBtn");
  const inactiveBtn = document.getElementById("toggleInactiveRecipesBtn");
  if (panel) panel.style.display = state.recipeManagerOpen ? "" : "none";
  if (toggleBtn) toggleBtn.textContent = state.recipeManagerOpen ? "Sulje reseptien hallinta" : "Reseptien hallinta";
  if (inactiveBtn) inactiveBtn.textContent = state.includeInactiveRecipes ? "Piilota passivoidut" : "Näytä passivoidut";
}

function renderRecipeManager() {
  syncRecipeManagerUi();
  const area = document.getElementById("recipeManagerList");
  if (!area || !state.recipeManagerOpen) return;

  // Renderöi tag-suodatinnapit
  const tagFilterContainer = document.getElementById("recipeTagFilter");
  if (tagFilterContainer) {
    const activeTags = new Set(state.recipeTagFilter);
    tagFilterContainer.innerHTML = state.tags.map(tag =>
      `<button class="tag-filter-btn${activeTags.has(tag) ? " active" : ""}" data-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`
    ).join("");
    tagFilterContainer.querySelectorAll(".tag-filter-btn").forEach(btn => {
      btn.onclick = () => {
        const t = btn.dataset.tag;
        if (state.recipeTagFilter.includes(t)) {
          state.recipeTagFilter = state.recipeTagFilter.filter(x => x !== t);
        } else {
          state.recipeTagFilter = [...state.recipeTagFilter, t];
        }
        renderRecipeManager();
      };
    });
  }

  const filtered = getFilteredRecipes();
  document.getElementById("recipeCount").textContent = String(state.recipes.length || 0);
  document.getElementById("recipeExportCount").textContent = String(filtered.length);
  document.getElementById("cleanupExportCount").textContent = String(getCleanupExportRecipes().length);
  if (!filtered.length) {
    area.innerHTML = `<div class="recipe-empty">${state.includeInactiveRecipes ? "Hakuehdolla ei löytynyt reseptejä." : "Hakuehdolla ei löytynyt aktiivisia reseptejä."}</div>`;
    return;
  }
  area.innerHTML = filtered.map(recipe => `
    <div class="recipe-list-item">
      <div>
        <h3>${escapeHtml(recipe.name || "Nimetön resepti")}</h3>
        ${recipe.logSummary?.count ? `<div class="meta">Viimeksi ${escapeHtml(formatLogDate(recipe.logSummary.lastDate))}${recipe.logSummary.lastRating ? ` <span class="log-entry-stars">${starsText(recipe.logSummary.lastRating)}</span>` : ""} · tehty ${Number(recipe.logSummary.count)} ${Number(recipe.logSummary.count) === 1 ? "kerran" : "kertaa"}</div>` : ""}
      </div>
      <div class="recipe-list-actions">
        <button class="ghost open-recipe-btn" data-recipe-id="${escapeHtml(recipe.recipeId || "")}">Avaa</button>
        <button class="secondary quick-edit-recipe-btn" data-recipe-id="${escapeHtml(recipe.recipeId || "")}">Muokkaa</button>
        ${recipe.active === false ? `<button class="secondary restore-recipe-btn" data-recipe-id="${escapeHtml(recipe.recipeId || "")}">Palauta</button>` : ""}
      </div>
    </div>
  `).join("");

  document.querySelectorAll(".open-recipe-btn").forEach(btn => btn.onclick = async () => openRecipeById(btn.dataset.recipeId, "view"));
  document.querySelectorAll(".quick-edit-recipe-btn").forEach(btn => btn.onclick = async () => openRecipeById(btn.dataset.recipeId, "edit"));
  document.querySelectorAll(".restore-recipe-btn").forEach(btn => btn.onclick = async () => restoreRecipe(btn.dataset.recipeId || ""));
}

function setRecipeModalMode(mode) {
  state.modalMode = mode === "edit" ? "edit" : "view";
  document.getElementById("recipeViewMode").style.display = state.modalMode === "view" ? "" : "none";
  document.getElementById("recipeEditMode").style.display = state.modalMode === "edit" ? "" : "none";
  document.getElementById("editRecipeBtn").style.display = (!state.isCreatingRecipe && state.modalMode === "view") ? "" : "none";
  const canExport = !state.isCreatingRecipe && state.modalMode === "view" && !!state.currentRecipe?.recipeId;
  document.getElementById("shareRecipeBtn").style.display = canExport ? "" : "none";
  document.getElementById("copyRecipeBtn").style.display = canExport ? "" : "none";
  setStatus("recipeExportModalStatus", "");
  setStatus("singleCleanupStatus", "");
  document.getElementById("archiveRecipeBtn").style.display = (state.currentRecipe && !state.isCreatingRecipe && state.currentRecipe.active !== false) ? "" : "none";
  document.getElementById("restoreRecipeBtn").style.display = (state.currentRecipe && !state.isCreatingRecipe && state.currentRecipe.active === false) ? "" : "none";
  document.getElementById("saveRecipeBtn").textContent = state.isCreatingRecipe ? "Luo resepti" : "Tallenna muutokset";
}

function populateRecipeModal(recipe) {
  state.currentRecipe = recipe;
  document.getElementById("recipeModalTitle").textContent = recipe.name || "Resepti";
  document.getElementById("recipeModalMeta").textContent = formatRecipeMeta(recipe);
  state.scaleFactor = 1;
  document.getElementById("scaleCustom").value = "";
  document.getElementById("scaleCustom").classList.remove("invalid");
  renderRecipeIngredients();
  document.getElementById("recipeInstructions").textContent = recipe.instructions || "Ei valmistusohjetta.";
  document.getElementById("recipeNotes").textContent = recipe.notes || "Ei huomioita.";

  document.getElementById("editRecipeName").value = recipe.name || "";
  document.getElementById("editRecipeIngredients").value = recipe.ingredients || "";
  renderIngredientFormatWarning();
  document.getElementById("editRecipeInstructions").value = recipe.instructions || "";
  document.getElementById("editRecipeNotes").value = recipe.notes || "";
  document.getElementById("logToBaseHint").style.display = "none";
  state.logLoadPromise = loadRecipeLogs(recipe);
}

// ---- Valmistuskerrat (recipes/{recipeId}/logs) ----

function todayIsoDate() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function isoToLocalDate(value) {
  const d = value ? new Date(value) : null;
  if (!d || Number.isNaN(d.getTime())) return todayIsoDate();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatLogDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  return m ? `${Number(m[3])}.${Number(m[2])}.${m[1]}` : String(iso || "");
}

function starsText(rating) {
  const r = Math.max(0, Math.min(5, Number(rating) || 0));
  return r ? "★".repeat(r) + "☆".repeat(5 - r) : "";
}

function splitChangeLines(text) {
  return String(text || "").replace(/\r/g, "").split("\n").map(s => s.trim()).filter(Boolean);
}

async function loadRecipeLogs(recipe) {
  const section = document.getElementById("recipeLogSection");
  closeRecipeLogForm();
  state.recipeLogs = [];
  state.logShowAll = false;
  if (!recipe?.recipeId) {
    section.style.display = "none";
    return;
  }
  section.style.display = "";
  const listEl = document.getElementById("recipeLogList");
  listEl.innerHTML = '<div class="muted small" style="margin-top:8px;">Ladataan merkintöjä...</div>';
  const token = recipe.recipeId;
  state.logLoadToken = token;
  try {
    const snap = await getDocs(collection(db, "recipes", recipe.recipeId, "logs"));
    if (state.logLoadToken !== token) return;
    state.recipeLogs = snap.docs
      .map(d => ({ logId: d.id, ...d.data() }))
      .filter(l => l.active !== false)
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) ||
        (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
    renderRecipeLogs();
  } catch (err) {
    if (state.logLoadToken !== token) return;
    listEl.innerHTML = `<div class="status err">${escapeHtml(err.message || "Merkintöjen haku epäonnistui")}</div>`;
  }
}

function renderRecipeLogs() {
  const listEl = document.getElementById("recipeLogList");
  const logs = state.recipeLogs;
  if (!logs.length) {
    listEl.innerHTML = '<div class="muted small" style="margin-top:8px;">Ei vielä merkintöjä. Kirjaa tähän, mitä teit eri tavalla ja miten onnistui.</div>';
    return;
  }
  const visible = state.logShowAll ? logs : logs.slice(0, 3);
  listEl.innerHTML = visible.map(log => {
    const changes = Array.isArray(log.changes) ? log.changes : [];
    return `
      <div class="log-entry">
        <div class="log-entry-head">
          <span>${escapeHtml(formatLogDate(log.date))}</span>
          ${log.rating ? `<span class="log-entry-stars" aria-label="Arvio ${Number(log.rating)}/5">${starsText(log.rating)}</span>` : ""}
          ${log.authorName ? `<span class="log-entry-author">${escapeHtml(log.authorName)}</span>` : ""}
        </div>
        ${changes.length ? `<ul>${changes.map(c => `<li>${escapeHtml(c)}</li>`).join("")}</ul>` : ""}
        ${log.comment ? `<div class="log-entry-comment">${escapeHtml(log.comment)}</div>` : ""}
        <div class="log-entry-actions">
          <button class="secondary" data-edit-log="${escapeHtml(log.logId)}">Muokkaa</button>
          ${changes.length ? `<button class="ghost" data-log-to-base="${escapeHtml(log.logId)}">Siirrä perusohjeeseen</button>` : ""}
        </div>
      </div>`;
  }).join("") + (logs.length > visible.length
    ? `<div style="margin-top:10px;"><button id="showAllLogsBtn" class="secondary log-small-btn">Näytä kaikki (${logs.length})</button></div>`
    : "");

  listEl.querySelectorAll("[data-edit-log]").forEach(btn => {
    btn.onclick = () => openRecipeLogForm(state.recipeLogs.find(l => l.logId === btn.dataset.editLog));
  });
  listEl.querySelectorAll("[data-log-to-base]").forEach(btn => {
    btn.onclick = () => moveLogToBase(state.recipeLogs.find(l => l.logId === btn.dataset.logToBase));
  });
  const showAll = document.getElementById("showAllLogsBtn");
  if (showAll) showAll.onclick = () => { state.logShowAll = true; renderRecipeLogs(); };
}

function renderLogRating() {
  const wrap = document.getElementById("logRating");
  wrap.innerHTML = [1, 2, 3, 4, 5].map(n =>
    `<button type="button" class="${n <= state.logRating ? "on" : ""}" data-star="${n}" aria-label="${n} / 5">★</button>`
  ).join("");
  wrap.querySelectorAll("[data-star]").forEach(btn => {
    btn.onclick = () => {
      const n = Number(btn.dataset.star);
      state.logRating = state.logRating === n ? 0 : n; // sama tähti uudelleen poistaa arvion
      renderLogRating();
    };
  });
}

function renderLogSuggestions() {
  const wrap = document.getElementById("logChangeSuggestions");
  const current = new Set(splitChangeLines(document.getElementById("logChanges").value).map(normalizeText));
  const seen = new Set();
  const suggestions = [];
  state.recipeLogs.forEach(log => (log.changes || []).forEach(c => {
    const key = normalizeText(c);
    if (!key || seen.has(key)) return;
    seen.add(key);
    suggestions.push(c);
  }));
  const shown = suggestions.filter(s => !current.has(normalizeText(s))).slice(0, 15);
  wrap.innerHTML = shown.map(s => `<button type="button" class="chip" data-suggestion="${escapeHtml(s)}">+ ${escapeHtml(s)}</button>`).join("");
  wrap.style.display = shown.length ? "" : "none";
  wrap.querySelectorAll("[data-suggestion]").forEach(btn => {
    btn.onclick = () => {
      const ta = document.getElementById("logChanges");
      const lines = splitChangeLines(ta.value);
      lines.push(btn.dataset.suggestion);
      ta.value = lines.join("\n");
      renderLogSuggestions();
    };
  });
}

function openRecipeLogForm(log = null, defaultDate = "") {
  state.logEditingId = log?.logId || null;
  state.logRating = Number(log?.rating) || 0;
  document.getElementById("logDate").value = log?.date || defaultDate || todayIsoDate();
  document.getElementById("logChanges").value = (log?.changes || []).join("\n");
  document.getElementById("logComment").value = log?.comment || "";
  document.getElementById("hideRecipeLogBtn").style.display = log ? "" : "none";
  document.getElementById("copyPrevLogBtn").style.display =
    !log && state.recipeLogs.some(l => (l.changes || []).length) ? "" : "none";
  document.getElementById("newRecipeLogBtn").style.display = "none";
  setStatus("recipeLogStatus", "");
  renderLogRating();
  renderLogSuggestions();
  const form = document.getElementById("recipeLogForm");
  form.style.display = "";
  form.scrollIntoView({ behavior: "smooth", block: "start" });
}

function closeRecipeLogForm() {
  document.getElementById("recipeLogForm").style.display = "none";
  document.getElementById("newRecipeLogBtn").style.display = "";
  state.logEditingId = null;
}

function copyPreviousLogChanges() {
  const prev = state.recipeLogs.find(l => (l.changes || []).length);
  if (!prev) return;
  const ta = document.getElementById("logChanges");
  const lines = splitChangeLines(ta.value);
  const existing = new Set(lines.map(normalizeText));
  prev.changes.forEach(c => { if (!existing.has(normalizeText(c))) lines.push(c); });
  ta.value = lines.join("\n");
  renderLogSuggestions();
}

// Reseptilistan yhteenveto tallennetaan reseptidokumenttiin, ettei listan tarvitse hakea kaikkia merkintöjä
async function updateRecipeLogSummary(recipeId) {
  const latest = state.recipeLogs[0];
  const logSummary = {
    count: state.recipeLogs.length,
    lastDate: latest?.date || "",
    lastRating: Number(latest?.rating) || 0
  };
  await updateDoc(doc(db, "recipes", recipeId), { logSummary });
  const r = state.recipes.find(x => x.recipeId === recipeId);
  if (r) r.logSummary = logSummary;
  if (state.currentRecipe?.recipeId === recipeId) state.currentRecipe.logSummary = logSummary;
  renderRecipeManager();
}

async function saveRecipeLog() {
  const recipeId = state.currentRecipe?.recipeId;
  if (!recipeId) return;
  const date = document.getElementById("logDate").value || todayIsoDate();
  const changes = splitChangeLines(document.getElementById("logChanges").value);
  const comment = (document.getElementById("logComment").value || "").trim();
  if (!changes.length && !comment && !state.logRating) {
    setStatus("recipeLogStatus", "Kirjoita muutos, kommentti tai anna arvio.", false);
    return;
  }
  const btn = document.getElementById("saveRecipeLogBtn");
  btn.disabled = true;
  try {
    const data = { date, changes, comment, rating: state.logRating, active: true, updatedAt: serverTimestamp() };
    if (state.logEditingId) {
      await updateDoc(doc(db, "recipes", recipeId, "logs", state.logEditingId), data);
    } else {
      const user = auth.currentUser;
      await addDoc(collection(db, "recipes", recipeId, "logs"), {
        ...data,
        authorUid: user?.uid || "",
        authorName: String(user?.displayName || "").split(" ")[0],
        createdAt: serverTimestamp()
      });
    }
    await loadRecipeLogs(state.currentRecipe);
    await updateRecipeLogSummary(recipeId);
  } catch (err) {
    setStatus("recipeLogStatus", err.message || "Merkinnän tallennus epäonnistui", false);
  } finally {
    btn.disabled = false;
  }
}

async function hideRecipeLog() {
  const recipeId = state.currentRecipe?.recipeId;
  if (!recipeId || !state.logEditingId) return;
  if (!window.confirm("Piilotetaanko merkintä?")) return;
  try {
    await updateDoc(doc(db, "recipes", recipeId, "logs", state.logEditingId), { active: false, updatedAt: serverTimestamp() });
    await loadRecipeLogs(state.currentRecipe);
    await updateRecipeLogSummary(recipeId);
  } catch (err) {
    setStatus("recipeLogStatus", err.message || "Merkinnän piilotus epäonnistui", false);
  }
}

function moveLogToBase(log) {
  if (!log) return;
  const hint = document.getElementById("logToBaseHint");
  hint.textContent = `Muutokset ${formatLogDate(log.date)}:\n• ${(log.changes || []).join("\n• ")}\n\nMuokkaa ainekset ja ohje alla tämän mukaisiksi.`;
  hint.style.display = "";
  setRecipeModalMode("edit");
  document.querySelector("#recipeModal .modal-card").scrollTop = 0;
}

async function openRecipeLogFromPlan(recipeId, foodId, eatenAt) {
  await showRecipe(recipeId, foodId);
  if (!state.currentRecipe?.recipeId || !document.getElementById("recipeModal").classList.contains("open")) return;
  await state.logLoadPromise; // ehdotukset ja kopiointi tarvitsevat aiemmat merkinnät
  openRecipeLogForm(null, eatenAt ? isoToLocalDate(eatenAt) : "");
}

function startCreateRecipe() {
  state.isCreatingRecipe = true;
  populateRecipeModal({ recipeId: "", name: "", ingredients: "", instructions: "", notes: "", active: true });
  document.getElementById("recipeModalTitle").textContent = "Uusi resepti";
  document.getElementById("recipeModalMeta").textContent = "Täytä reseptin tiedot";
  setRecipeModalMode("edit");
  document.getElementById("recipeModal").classList.add("open");
}

async function openRecipeById(recipeId, mode = "view") {
  try {
    const recipe = await getRecipeByIdOrFood(recipeId, "");
    if (!recipe) {
      setStatus("recipeManagerStatus", "Reseptiä ei löytynyt.", false);
      return;
    }
    state.isCreatingRecipe = false;
    populateRecipeModal(recipe);
    setRecipeModalMode(mode);
    document.getElementById("recipeModal").classList.add("open");
  } catch (err) {
    setStatus("recipeManagerStatus", err.message || "Reseptin haku epäonnistui", false);
  }
}

async function refreshRecipes() {
  try {
    state.recipes = await loadRecipesFromFirestore(state.includeInactiveRecipes);
    document.getElementById("recipeCount").textContent = String(state.recipes.length || 0);
    renderRecipeManager();
  } catch (err) {
    setStatus("recipeManagerStatus", err.message || "Reseptilistan päivitys epäonnistui", false);
  }
}

async function createRecipeInFirestore(payload) {
  const recipeId = crypto.randomUUID();
  await setDoc(doc(db, "recipes", recipeId), {
    recipeId,
    name: payload.name,
    normalizedName: normalizeRecipeName(payload.name),
    ingredients: payload.ingredients || "",
    instructions: payload.instructions || "",
    notes: payload.notes || "",
    active: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });

  // Luo vastaava ruoka foods-kokoelmaan, jos samannimistä ei vielä ole
  const foodsSnap = await getDocs(collection(db, "foods"));
  const exists = foodsSnap.docs.some(d => normalizeText(d.data().name) === normalizeText(payload.name));
  if (!exists) {
    await addDoc(collection(db, "foods"), {
      name: payload.name,
      tags: [],
      recipeId,
      active: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  }

  return getRecipeByIdOrFood(recipeId, "");
}

async function updateRecipeInFirestore(recipeId, payload) {
  await updateDoc(doc(db, "recipes", recipeId), {
    name: payload.name,
    normalizedName: normalizeRecipeName(payload.name),
    ingredients: payload.ingredients || "",
    instructions: payload.instructions || "",
    notes: payload.notes || "",
    active: true,
    updatedAt: serverTimestamp()
  });
  return getRecipeByIdOrFood(recipeId, "");
}

async function archiveRecipeInFirestore(recipeId) {
  await updateDoc(doc(db, "recipes", recipeId), { active: false, updatedAt: serverTimestamp() });
}

async function restoreRecipeInFirestore(recipeId) {
  await updateDoc(doc(db, "recipes", recipeId), { active: true, updatedAt: serverTimestamp() });
  return getRecipeByIdOrFood(recipeId, "");
}

async function saveRecipeEdits() {
  const payload = {
    name: (document.getElementById("editRecipeName").value || "").trim(),
    ingredients: document.getElementById("editRecipeIngredients").value || "",
    instructions: document.getElementById("editRecipeInstructions").value || "",
    notes: document.getElementById("editRecipeNotes").value || ""
  };
  if (!payload.name) {
    setStatus("recipeManagerStatus", "Reseptin nimi puuttuu.", false);
    return;
  }
  try {
    if (state.isCreatingRecipe) {
      const created = await createRecipeInFirestore(payload);
      state.isCreatingRecipe = false;
      state.recipes = await loadRecipesFromFirestore(state.includeInactiveRecipes);
      state.foods = await loadFoodsFromFirestore();
      document.getElementById("recipeCount").textContent = String(state.recipes.length || 0);

      if (!created) {
        document.getElementById("recipeModal").classList.remove("open");
        renderRecipeManager();
        renderFoodEditor();
        renderPlanner();
        renderCompactWeek();
        renderHistory();
        setStatus("recipeManagerStatus", "Resepti luotiin, mutta sitä ei saatu ladattua heti. Päivitä reseptilista.");
        return;
      }

      populateRecipeModal(created);
      setRecipeModalMode("view");
      renderRecipeManager();
      renderFoodEditor();
      renderPlanner();
      renderCompactWeek();
      renderHistory();
      setStatus("recipeManagerStatus", "Resepti luotu.");
      return;
    }

    if (!state.currentRecipe?.recipeId) {
      setStatus("recipeManagerStatus", "Avaa ensin resepti muokattavaksi.", false);
      return;
    }

    const updated = await updateRecipeInFirestore(state.currentRecipe.recipeId, payload);
    state.recipes = await loadRecipesFromFirestore(state.includeInactiveRecipes);
    state.foods = await loadFoodsFromFirestore();
    document.getElementById("recipeCount").textContent = String(state.recipes.length || 0);
    populateRecipeModal(updated);
    setRecipeModalMode("view");
    renderRecipeManager();
    renderFoodEditor();
    renderPlanner();
    renderCompactWeek();
    renderHistory();
    setStatus("recipeManagerStatus", "Resepti tallennettu.");
  } catch (err) {
    console.error(err);
    setStatus("recipeManagerStatus", err.message || "Reseptin tallennus epäonnistui", false);
  }
}

async function archiveCurrentRecipe() {
  if (!state.currentRecipe?.recipeId) {
    setStatus("recipeManagerStatus", "Avaa ensin resepti.", false);
    return;
  }
  if (!window.confirm(`Passivoidaanko resepti "${state.currentRecipe.name}"?`)) return;
  try {
    await archiveRecipeInFirestore(state.currentRecipe.recipeId);
    state.recipes = await loadRecipesFromFirestore(state.includeInactiveRecipes);
    document.getElementById("recipeCount").textContent = String(state.recipes.length || 0);
    document.getElementById("recipeModal").classList.remove("open");
    renderRecipeManager();
    renderPlanner();
    renderCompactWeek();
    renderHistory();
    setStatus("recipeManagerStatus", "Resepti passivoitu.");
  } catch (err) {
    setStatus("recipeManagerStatus", err.message || "Reseptin passivointi epäonnistui", false);
  }
}

async function restoreRecipe(recipeId) {
  const targetId = recipeId || state.currentRecipe?.recipeId || "";
  if (!targetId) {
    setStatus("recipeManagerStatus", "Reseptiä ei löytynyt palautusta varten.", false);
    return;
  }
  try {
    const restored = await restoreRecipeInFirestore(targetId);
    state.recipes = await loadRecipesFromFirestore(state.includeInactiveRecipes);
    document.getElementById("recipeCount").textContent = String(state.recipes.length || 0);
    if (state.currentRecipe?.recipeId === targetId && restored) {
      state.isCreatingRecipe = false;
      populateRecipeModal(restored);
      setRecipeModalMode("view");
    }
    renderRecipeManager();
    renderPlanner();
    renderCompactWeek();
    renderHistory();
    setStatus("recipeManagerStatus", "Resepti palautettu aktiiviseksi.");
  } catch (err) {
    setStatus("recipeManagerStatus", err.message || "Reseptin palautus epäonnistui", false);
  }
}

async function addFoodToFirestore(foodName) {
  const foodsSnap = await getDocs(collection(db, "foods"));
  const existing = foodsSnap.docs.find(d => normalizeText(d.data().name) === normalizeText(foodName));
  if (existing) throw new Error("Ruokalaji on jo olemassa.");
  const recipeMatch = state.recipes.find(r => normalizeRecipeName(r.name) === normalizeRecipeName(foodName));
  const ref = await addDoc(collection(db, "foods"), {
    name: foodName,
    tags: [],
    recipeId: recipeMatch?.recipeId || "",
    active: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  return ref.id;
}

async function addFood() {
  const foodName = (document.getElementById("newFoodName").value || "").trim();
  if (!foodName) {
    setStatus("addFoodStatus", "Kirjoita ruokalajin nimi.", false);
    return;
  }
  try {
    await addFoodToFirestore(foodName);
    document.getElementById("newFoodName").value = "";
    state.foods = await loadFoodsFromFirestore();
    document.getElementById("foodCount").textContent = String(state.foods.length || 0);
    renderFoodEditor();
    renderPlanner();
    setStatus("addFoodStatus", "Ruokalaji lisätty.");
  } catch (err) {
    setStatus("addFoodStatus", err.message || "Ruokalajin lisäys epäonnistui", false);
  }
}

async function addTagToFirestore(tagName, description) {
  await setDoc(doc(db, "tags", tagName.trim()), {
    name: tagName.trim(),
    description: description.trim(),
    active: true,
    createdAt: serverTimestamp()
  }, { merge: true });
}

async function addTag() {
  const tagName = (document.getElementById("newTagName").value || "").trim();
  const description = (document.getElementById("newTagDescription").value || "").trim();
  if (!tagName) {
    setStatus("tagEditorStatus", "Kirjoita tagin nimi.", false);
    return;
  }
  try {
    await addTagToFirestore(tagName, description);
    document.getElementById("newTagName").value = "";
    document.getElementById("newTagDescription").value = "";
    state.tags = await loadTagsFromFirestore();
    renderFoodEditor();
    renderPlanner();
    setStatus("tagEditorStatus", "Tagi lisätty.");
  } catch (err) {
    setStatus("tagEditorStatus", err.message || "Tagin lisäys epäonnistui", false);
  }
}

function renderFoodEditor() {
  const select = document.getElementById("foodTagEditorSelect");
  select.innerHTML = state.foods.map(food => `<option value="${escapeHtml(food.id)}">${escapeHtml(food.name)}${food.hasRecipe ? " [resepti]" : ""}</option>`).join("");
  if (!state.foods.length) {
    state.selectedEditorFoodId = null;
    document.getElementById("foodEditorTagChips").innerHTML = '<div class="muted">Ei ruokia</div>';
    return;
  }
  if (!state.selectedEditorFoodId || !state.foods.some(f => String(f.id) === String(state.selectedEditorFoodId))) {
    state.selectedEditorFoodId = state.foods[0].id;
  }
  select.value = String(state.selectedEditorFoodId);
  const selectedFood = state.foods.find(f => String(f.id) === String(state.selectedEditorFoodId));
  state.editorSelectedTags = selectedFood ? [...selectedFood.tags] : [];
  renderFoodEditorTags();
}

function renderFoodEditorTags() {
  const wrap = document.getElementById("foodEditorTagChips");
  wrap.innerHTML = state.tags.map(tag => `
    <button class="chip ${state.editorSelectedTags.includes(tag) ? "active" : ""}" data-editor-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>
  `).join("") || '<div class="muted">Ei tageja</div>';
  document.querySelectorAll("[data-editor-tag]").forEach(btn => {
    btn.onclick = () => {
      const tag = btn.dataset.editorTag;
      if (state.editorSelectedTags.includes(tag)) state.editorSelectedTags = state.editorSelectedTags.filter(t => t !== tag);
      else state.editorSelectedTags.push(tag);
      renderFoodEditorTags();
    };
  });
}

async function saveFoodTags() {
  if (!state.selectedEditorFoodId) {
    setStatus("tagEditorStatus", "Valitse ensin ruokalaji.", false);
    return;
  }
  try {
    await updateDoc(doc(db, "foods", String(state.selectedEditorFoodId)), {
      tags: [...state.editorSelectedTags],
      updatedAt: serverTimestamp()
    });
    state.foods = await loadFoodsFromFirestore();
    renderFoodEditor();
    renderPlanner();
    renderCompactWeek();
    setStatus("tagEditorStatus", "Ruoan tagit tallennettu.");
  } catch (err) {
    setStatus("tagEditorStatus", err.message || "Ruoan tagien tallennus epäonnistui", false);
  }
}

function findRecipeForPlannerRow(row) {
  if (!row) return null;
  if (row.recipeId) {
    const byId = state.recipes.find(recipe => String(recipe.recipeId || "") === String(row.recipeId || ""));
    if (byId) return byId;
  }
  const normFoodName = normalizeText(row.foodName || "");
  if (!normFoodName) return null;
  return state.recipes.find(recipe => normalizeText(recipe.name || "") === normFoodName) || null;
}

function splitIngredientsToItems(text) {
  return String(text || "")
    .replace(/\r/g, "\n")
    .split(/\n|;/)
    .map(line => line.replace(/^\s*[•\-*]\s*/, "").trim())
    .filter(line => line && !parseIngredientLine(line).heading);
}

function renderShoppingList() {
  saveDraft();
  const area = document.getElementById("shoppingListArea");
  const empty = document.getElementById("shoppingListEmpty");
  const meta = document.getElementById("shoppingListMeta");

  if (!state.shoppingListItems.length) {
    area.innerHTML = "";
    empty.style.display = "";
    meta.textContent = "";
    return;
  }

  empty.style.display = "none";
  area.innerHTML = state.shoppingListItems.map((item, index) => `
    <div class="shopping-item-row">
      <input type="text" value="${escapeHtml(item)}" data-shopping-index="${index}">
      <button type="button" class="danger" data-remove-shopping-index="${index}">Poista</button>
    </div>
  `).join("");
  meta.textContent = `Rivejä yhteensä: ${state.shoppingListItems.length}`;

  document.querySelectorAll("[data-shopping-index]").forEach(input => {
    input.oninput = () => {
      const idx = Number(input.dataset.shoppingIndex);
      state.shoppingListItems[idx] = input.value || "";
      saveDraft();
      meta.textContent = `Rivejä yhteensä: ${state.shoppingListItems.filter(Boolean).length}`;
    };
  });

  document.querySelectorAll("[data-remove-shopping-index]").forEach(btn => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.removeShoppingIndex);
      state.shoppingListItems.splice(idx, 1);
      renderShoppingList();
    };
  });
}

function clearShoppingList() {
  state.shoppingListItems = [];
  renderShoppingList();
  setStatus("shoppingListStatus", "");
}

function buildShoppingList() {
  if (!state.planner.length) {
    setStatus("shoppingListStatus", "Luo ensin ruokalistarunko.", false);
    return;
  }

  const items = [];
  const missingRecipes = [];
  state.planner.forEach(row => {
    if (!row.foodName) return;
    const recipe = findRecipeForPlannerRow(row);
    if (!recipe || !String(recipe.ingredients || "").trim()) {
      missingRecipes.push(row.foodName);
      return;
    }
    items.push(...splitIngredientsToItems(scaleIngredientsText(recipe.ingredients, normalizeScale(row.scale))));
  });

  state.shoppingListItems = items;
  renderShoppingList();

  if (!items.length && missingRecipes.length) {
    setStatus("shoppingListStatus", "Yhdellekään valitulle ruokalajille ei löytynyt käytettävää aineslistaa.", false);
    return;
  }
  if (missingRecipes.length) {
    setStatus("shoppingListStatus", `Ostoslista luotu. Näiltä ruokalajeilta puuttui resepti tai aineslista: ${missingRecipes.join(", ")}`);
    return;
  }
  setStatus("shoppingListStatus", "Ostoslista luotu.");
}

async function copyShoppingListToClipboard() {
  const cleaned = state.shoppingListItems.map(item => String(item || "").trim()).filter(Boolean);
  if (!cleaned.length) {
    setStatus("shoppingListStatus", "Ostoslista on tyhjä.", false);
    return;
  }
  try {
    await navigator.clipboard.writeText(cleaned.join("\n"));
    setStatus("shoppingListStatus", "Ostoslista kopioitu leikepöydälle.");
  } catch {
    setStatus("shoppingListStatus", "Kopiointi epäonnistui tässä selaimessa.", false);
  }
}

function addEmptyShoppingListRow() {
  state.shoppingListItems.push("");
  renderShoppingList();
}

async function savePlanToFirestore(planName, entries) {
  const finalPlanName = planName || `Ruokalista ${new Date().toLocaleString("fi-FI")}`;
  const ref = await addDoc(collection(db, "plans"), {
    planName: finalPlanName,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    entries: entries.map((entry, i) => ({
      sequence: i + 1,
      weekday: entry.weekday,
      foodId: entry.foodId || "",
      foodName: entry.foodName || "",
      tags: Array.isArray(entry.tags) ? entry.tags : [],
      recipeId: entry.recipeId || "",
      hasRecipe: !!entry.hasRecipe,
      eaten: !!entry.eaten,
      eatenAt: entry.eaten ? new Date().toISOString() : "",
      scale: normalizeScale(entry.scale)
    }))
  });
  return ref.id;
}

async function savePlan() {
  if (!state.planner.length) {
    setStatus("saveStatus", "Luo ensin ruokalistarunko.", false);
    return;
  }
  const missing = state.planner.find(r => !r.foodName);
  if (missing) {
    setStatus("saveStatus", `Päivältä ${missing.weekday} puuttuu ruokalaji.`, false);
    return;
  }
  try {
    const planName = (document.getElementById("planName").value || "").trim();
    await savePlanToFirestore(planName, state.planner);
    state.plans = await loadPlansFromFirestore(12);
    renderHistory();
    setStatus("saveStatus", "Ruokalista tallennettu.");
  } catch (err) {
    setStatus("saveStatus", err.message || "Tallennus epäonnistui", false);
  }
}

async function refreshPlans() {
  state.plans = await loadPlansFromFirestore(12);
  renderHistory();
}

async function toggleEatenInFirestore(planId, sequence, eaten) {
  const planRef = doc(db, "plans", String(planId));
  const snap = await getDoc(planRef);
  if (!snap.exists()) throw new Error("Ruokalistaa ei löytynyt.");
  const plan = snap.data();
  const entries = Array.isArray(plan.entries) ? [...plan.entries] : [];
  const idx = entries.findIndex(e => Number(e.sequence) === Number(sequence));
  if (idx < 0) throw new Error("Riviä ei löytynyt.");
  entries[idx] = { ...entries[idx], eaten: !!eaten, eatenAt: eaten ? new Date().toISOString() : "" };
  await updateDoc(planRef, { entries, updatedAt: serverTimestamp() });
}

function renderHistory() {
  const area = document.getElementById("historyArea");
  if (!state.plans.length) {
    area.innerHTML = '<div class="muted">Ei vielä tallennettuja ruokalistoja.</div>';
    return;
  }

  area.innerHTML = state.plans.map(plan => {
    const entries = (plan.entries || []).map(entry => `
      <div class="history-entry">
        <div>
          <strong>${escapeHtml(entry.weekday)}</strong>: ${escapeHtml(entry.foodName)}<span class="scale-suffix">${escapeHtml(scaleSuffix(entry.scale))}</span>
          ${entry.tags && entry.tags.length ? `<div class="tagline">${escapeHtml(entry.tags.join(", "))}</div>` : ""}
          ${entry.hasRecipe || entry.recipeId ? `<div class="selected-actions"><button class="ghost show-recipe-btn" data-recipe-id="${escapeHtml(entry.recipeId || "")}" data-food-id="${escapeHtml(entry.foodId || "")}" data-scale="${normalizeScale(entry.scale)}">Näytä resepti</button></div>` : ""}
        </div>
        <div>
          <label><input class="checkbox history-check" type="checkbox" data-plan-id="${escapeHtml(plan.planId)}" data-sequence="${escapeHtml(entry.sequence)}" ${entry.eaten ? "checked" : ""}> <span>Syöty</span></label>
          ${entry.eaten && (entry.hasRecipe || entry.recipeId) ? `<button class="ghost history-log-btn" data-recipe-id="${escapeHtml(entry.recipeId || "")}" data-food-id="${escapeHtml(entry.foodId || "")}" data-eaten-at="${escapeHtml(entry.eatenAt || "")}">Muistiinpano</button>` : ""}
        </div>
      </div>
    `).join("");

    return `
      <div class="history-item">
        <div><strong>${escapeHtml(plan.planName || "Ruokalista")}</strong></div>
        <div class="tagline">Tallennettu: ${escapeHtml(safeDateString(plan.createdAt))}</div>
        <div style="margin-top:8px;">${entries}</div>
      </div>
    `;
  }).join("");

  document.querySelectorAll(".history-check").forEach(el => {
    el.onchange = async () => {
      try {
        await toggleEatenInFirestore(el.dataset.planId, Number(el.dataset.sequence), el.checked);
        await refreshPlans();
      } catch (err) {
        setStatus("saveStatus", err.message || "Syöty-merkinnän päivitys epäonnistui", false);
        await refreshPlans();
      }
    };
  });

  document.querySelectorAll(".history-log-btn").forEach(btn => {
    btn.onclick = () => openRecipeLogFromPlan(btn.dataset.recipeId || "", btn.dataset.foodId || "", btn.dataset.eatenAt || "");
  });

  bindRecipeButtons();
}

async function showRecipe(recipeId, foodId, scale = 1) {
  try {
    const recipe = await getRecipeByIdOrFood(recipeId || "", foodId || "");
    if (!recipe) {
      setStatus("saveStatus", "Tälle ruokalajille ei löytynyt reseptiä.", false);
      return;
    }
    populateRecipeModal(recipe);
    applyRecipeViewScale(scale);
    setRecipeModalMode("view");
    document.getElementById("recipeModal").classList.add("open");
  } catch (err) {
    setStatus("saveStatus", err.message || "Reseptin haku epäonnistui", false);
  }
}

function bindRecipeButtons() {
  document.querySelectorAll(".show-recipe-btn").forEach(btn => {
    btn.onclick = () => showRecipe(btn.dataset.recipeId || "", btn.dataset.foodId || "", normalizeScale(btn.dataset.scale));
  });
}

function closeRecipeModal() {
  document.getElementById("recipeModal").classList.remove("open");
  state.isCreatingRecipe = false;
}

function clearPlanner() {
  state.planner = state.planner.map(r => ({ ...r, filterTags: [], foodId: "", foodName: "", tags: [], recipeId: "", hasRecipe: false, eaten: false, scale: 1 }));
  renderPlanner();
  renderCompactWeek();
  clearShoppingList();
  setStatus("saveStatus", "");
}

function setSectionOrderStatus(message, ok = true) {
  const el = document.getElementById("sectionOrderStatus");
  if (!el) return;
  el.textContent = message || "";
  el.style.color = ok ? "var(--ok)" : "var(--err)";
}

function getSectionCards() {
  return Array.from(document.querySelectorAll(".wrap > .card[data-reorderable-section='1']"));
}

function refreshSectionHeadings() {
  const sectionCards = getSectionCards();
  sectionCards.forEach((card, index) => {
    const h2 = card.querySelector("h2[data-section-key]");
    if (!h2) return;
    const cleanTitle = card.dataset.sectionTitle || h2.textContent.replace(/^\d+\.\s*/, "").trim();
    card.dataset.sectionTitle = cleanTitle;
    h2.textContent = `${index + 1}. ${cleanTitle}`;
    const upBtn = card.querySelector(".section-move-up");
    const downBtn = card.querySelector(".section-move-down");
    if (upBtn) upBtn.disabled = index === 0;
    if (downBtn) downBtn.disabled = index === sectionCards.length - 1;
  });
}

window.moveSection = function(buttonEl, direction) {
  const card = buttonEl.closest(".card[data-reorderable-section='1']");
  if (!card) return;
  const sectionCards = getSectionCards();
  const currentIndex = sectionCards.indexOf(card);
  const targetIndex = currentIndex + direction;
  if (currentIndex < 0 || targetIndex < 0 || targetIndex >= sectionCards.length) return;
  const parent = card.parentElement;
  const targetCard = sectionCards[targetIndex];
  if (direction < 0) parent.insertBefore(card, targetCard);
  else parent.insertBefore(targetCard, card);
  refreshSectionHeadings();
  saveSectionOrderToLocalStorage();
};

function getCurrentSectionOrder() {
  return getSectionCards().map(card => card.querySelector("h2[data-section-key]")?.dataset.sectionKey || "").filter(Boolean);
}

function saveSectionOrderToLocalStorage() {
  try {
    localStorage.setItem(SECTION_ORDER_STORAGE_KEY, JSON.stringify(getCurrentSectionOrder()));
    setSectionOrderStatus("Uusi järjestys tallennettu selaimeen.");
  } catch {
    setSectionOrderStatus("Tallennus epäonnistui tässä selaimessa.", false);
  }
}

function applySectionOrder(order) {
  const wrap = document.querySelector(".wrap");
  const cardsByKey = new Map();
  getSectionCards().forEach(card => {
    const h2 = card.querySelector("h2[data-section-key]");
    if (h2?.dataset.sectionKey) cardsByKey.set(h2.dataset.sectionKey, card);
  });
  const ordered = order.map(key => cardsByKey.get(key)).filter(Boolean);
  const missing = getSectionCards().filter(card => {
    const key = card.querySelector("h2[data-section-key]")?.dataset.sectionKey;
    return !key || !order.includes(key);
  });
  [...ordered, ...missing].forEach(card => wrap.appendChild(card));
  refreshSectionHeadings();
}

function applySavedSectionOrder() {
  try {
    const raw = localStorage.getItem(SECTION_ORDER_STORAGE_KEY);
    if (!raw) return;
    const order = JSON.parse(raw);
    if (Array.isArray(order) && order.length) applySectionOrder(order);
  } catch {
    setSectionOrderStatus("Tallennetun järjestyksen luku epäonnistui.", false);
  }
}

function resetSectionOrderToDefault() {
  applySectionOrder(DEFAULT_SECTION_ORDER);
  try { localStorage.removeItem(SECTION_ORDER_STORAGE_KEY); } catch {}
  setSectionOrderStatus("Oletusjärjestys palautettu.");
}

function initSectionOrdering() {
  Array.from(document.querySelectorAll(".wrap > .card")).forEach(card => {
    const h2 = card.querySelector("h2[data-section-key]");
    if (!h2) return;
    card.dataset.reorderableSection = "1";
    card.dataset.sectionTitle = h2.textContent.replace(/^\d+\.\s*/, "").trim();
  });
  applySavedSectionOrder();
  refreshSectionHeadings();
}

document.getElementById("loginBtn").addEventListener("click", signIn);
document.getElementById("logoutBtn").addEventListener("click", signOutUser);
document.getElementById("buildBtn").addEventListener("click", buildPlanner);
document.getElementById("refreshBtn").addEventListener("click", loadInitFromFirestore);
document.getElementById("toggleRecipeManagerBtn").addEventListener("click", async () => {
  state.recipeManagerOpen = !state.recipeManagerOpen;
  syncRecipeManagerUi();
  if (state.recipeManagerOpen) await refreshRecipes();
});
document.getElementById("addFoodBtn").addEventListener("click", addFood);
document.getElementById("addTagBtn").addEventListener("click", addTag);
document.getElementById("saveFoodTagsBtn").addEventListener("click", saveFoodTags);
document.getElementById("foodTagEditorSelect").addEventListener("change", e => {
  state.selectedEditorFoodId = e.target.value;
  renderFoodEditor();
});
["planName", "daysCount", "startWeekday"].forEach(id => {
  document.getElementById(id).addEventListener("input", saveDraft);
});
document.getElementById("savePlanBtn").addEventListener("click", savePlan);
document.getElementById("clearPlanBtn").addEventListener("click", clearPlanner);
document.getElementById("buildShoppingListBtn").addEventListener("click", buildShoppingList);
document.getElementById("copyShoppingListBtn").addEventListener("click", copyShoppingListToClipboard);
document.getElementById("addShoppingItemBtn").addEventListener("click", addEmptyShoppingListRow);
document.getElementById("clearShoppingListBtn").addEventListener("click", clearShoppingList);
document.getElementById("recipeSearchInput").addEventListener("input", e => {
  state.recipeSearch = e.target.value || "";
  renderRecipeManager();
});
document.getElementById("createRecipeBtn").addEventListener("click", startCreateRecipe);
document.getElementById("toggleInactiveRecipesBtn").addEventListener("click", async () => {
  state.includeInactiveRecipes = !state.includeInactiveRecipes;
  await refreshRecipes();
});
document.getElementById("refreshRecipesBtn").addEventListener("click", refreshRecipes);
document.getElementById("closeRecipeModalBtn").addEventListener("click", closeRecipeModal);
document.getElementById("editRecipeBtn").addEventListener("click", () => setRecipeModalMode("edit"));
document.getElementById("shareRecipeBtn").addEventListener("click", () => shareExport(buildCurrentRecipeExport, "recipeExportModalStatus"));
document.getElementById("copyRecipeBtn").addEventListener("click", () => copyExport(buildCurrentRecipeExport, "recipeExportModalStatus"));
document.getElementById("shareRecipesBtn").addEventListener("click", () => shareExport(buildListExport, "recipeExportStatus"));
document.getElementById("copyRecipesBtn").addEventListener("click", () => copyExport(buildListExport, "recipeExportStatus"));
document.querySelectorAll("#scaleControls [data-scale]").forEach(btn => btn.addEventListener("click", () => {
  document.getElementById("scaleCustom").value = "";
  document.getElementById("scaleCustom").classList.remove("invalid");
  setScaleFactor(Number(btn.dataset.scale));
}));
document.getElementById("scaleCustom").addEventListener("input", e => {
  const value = e.target.value.trim();
  const factor = value ? parseScaleFactor(value) : 1;
  e.target.classList.toggle("invalid", factor === null);
  if (factor !== null) setScaleFactor(factor);
});
document.getElementById("createAiRecipeBtn").addEventListener("click", openAiRecipeModal);
document.getElementById("closeAiRecipeBtn").addEventListener("click", closeAiRecipeModal);
document.getElementById("shareAiPromptBtn").addEventListener("click", shareNewRecipePrompt);
document.getElementById("copyAiPromptBtn").addEventListener("click", copyNewRecipePrompt);
document.getElementById("importAiRecipeBtn").addEventListener("click", importNewRecipe);
document.getElementById("aiRecipeModal").addEventListener("click", e => {
  if (e.target.id === "aiRecipeModal") closeAiRecipeModal();
});
document.getElementById("editRecipeIngredients").addEventListener("input", renderIngredientFormatWarning);
document.getElementById("shareSingleCleanupBtn").addEventListener("click", shareSingleCleanup);
document.getElementById("copySingleCleanupBtn").addEventListener("click", copySingleCleanup);
document.getElementById("shareCleanupBtn").addEventListener("click", () => shareExport(buildCleanupExport, "cleanupExportStatus"));
document.getElementById("copyCleanupBtn").addEventListener("click", () => copyExport(buildCleanupExport, "cleanupExportStatus"));
document.getElementById("openCleanupImportBtn").addEventListener("click", openCleanupImport);
document.getElementById("closeCleanupImportBtn").addEventListener("click", closeCleanupImport);
document.getElementById("cleanupReadBtn").addEventListener("click", () => readCleanupImport(document.getElementById("cleanupImportText").value));
document.getElementById("cleanupFileBtn").addEventListener("click", () => document.getElementById("cleanupFileInput").click());
document.getElementById("cleanupFileInput").addEventListener("change", async e => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (file) await readCleanupImport(await file.text());
});
document.getElementById("cleanupAcceptAllBtn").addEventListener("click", () =>
  acceptCleanupItems(state.cleanupItems.filter(i => i.status === "pending" && i.canSave && !i.warnings.length)));
document.getElementById("cleanupClearBtn").addEventListener("click", () => {
  if (state.cleanupBusy) return;
  state.cleanupItems = [];
  setStatus("cleanupImportStatus", "");
  renderCleanupImport();
});
document.getElementById("cleanupImportModal").addEventListener("click", e => {
  if (e.target.id === "cleanupImportModal") closeCleanupImport();
});
document.getElementById("saveRecipeBtn").addEventListener("click", saveRecipeEdits);
document.getElementById("archiveRecipeBtn").addEventListener("click", archiveCurrentRecipe);
document.getElementById("restoreRecipeBtn").addEventListener("click", () => restoreRecipe(""));
document.getElementById("cancelRecipeEditBtn").addEventListener("click", () => {
  if (state.isCreatingRecipe) closeRecipeModal();
  else if (state.currentRecipe) {
    populateRecipeModal(state.currentRecipe);
    setRecipeModalMode("view");
  }
});
document.getElementById("newRecipeLogBtn").addEventListener("click", () => openRecipeLogForm());
document.getElementById("cancelRecipeLogBtn").addEventListener("click", closeRecipeLogForm);
document.getElementById("saveRecipeLogBtn").addEventListener("click", saveRecipeLog);
document.getElementById("hideRecipeLogBtn").addEventListener("click", hideRecipeLog);
document.getElementById("copyPrevLogBtn").addEventListener("click", copyPreviousLogChanges);
document.getElementById("logChanges").addEventListener("input", renderLogSuggestions);
document.getElementById("recipeModal").addEventListener("click", e => {
  if (e.target.id === "recipeModal") closeRecipeModal();
});

document.addEventListener("keydown", e => {
  if (e.key === "Escape") { closeRecipeModal(); closeCleanupImport(); closeAiRecipeModal(); }
});

// Poistetaan mahdolliset vanhentuneet redirect-tilat jotka aiheuttavat kirjautumislooppia
try {
  Object.keys(localStorage)
    .filter(k => k.includes("pendingRedirect") || k.includes("redirectEvent"))
    .forEach(k => localStorage.removeItem(k));
} catch {}

onAuthStateChanged(auth, async user => {
  const authShell = document.getElementById("authShell");
  const appShell = document.getElementById("appShell");
  const userInfo = document.getElementById("userInfo");

  if (!user) {
    authShell.style.display = "";
    appShell.style.display = "none";
    userInfo.textContent = "";
    setStatus("authStatus", "");
    return;
  }

  // Käyttöoikeus tarkistetaan Firestoren säännöissä (firestore.rules), ei selaimessa
  if (!(await hasDataAccess())) {
    authShell.style.display = "";
    appShell.style.display = "none";
    userInfo.textContent = "";
    setStatus("authStatus", "Tällä tilillä ei ole käyttöoikeutta.", false);
    await signOut(auth);
    return;
  }

  authShell.style.display = "none";
  appShell.style.display = "";
  userInfo.textContent = `${user.displayName || ""} (${user.email || ""})`;
  renderReloginReminder(user);
  initSectionOrdering();
  restoreDraft();
  await loadInitFromFirestore();
});