// CSV-Import: eine Bücherliste aus einer anderen Buch-App (z. B. Goodreads oder StoryGraph) einlesen.
// Nutzt die Funktionen aus app.js (Buchsuche, saveEntry, …).

// Mögliche Spaltennamen, ohne Leerzeichen und Sonderzeichen; der erste Treffer gewinnt
const CSV_COLUMNS = {
  title: ["title", "titel", "buchtitel", "booktitle", "name"],
  year: ["erscheinungsjahr", "erscheinungsdatum", "publicationyear", "yearpublished", "originalpublicationyear", "jahr"],
  genre: ["genre", "genres", "kategorie", "kategorien", "categories", "category", "bookshelves"],
  author: ["author", "authors", "autor", "autorin", "autoren", "autorinnen", "verfasser", "authorlf"],
  isbn13: ["isbn13", "ean"],
  isbn: ["isbn", "isbn10", "isbnuid", "isbnnummer", "isbnnr", "isbnnumber"],
  status: ["exclusiveshelf", "readstatus", "readingstatus", "lesestatus", "status", "regal", "shelf"],
  rating: ["myrating", "starrating", "meinebewertung", "bewertung", "sterne", "rating", "bewertunginsternen", "sternebewertung"],
  finished: ["dateread", "lastdateread", "datefinished", "datesread", "gelesenam", "beendetam", "beendet", "enddatum", "leseende", "lesedatumende", "gelesenbis", "ende"],
  started: ["datestarted", "startedat", "begonnenam", "begonnen", "startdatum", "lesebeginn", "lesedatumbeginn", "gelesenab", "beginn"],
  pages: ["numberofpages", "pagecount", "pages", "seiten", "seitenzahl", "seitenanzahl", "anzahlseiten"],
  owned: ["ownedcopies", "owned", "besitz", "imbesitz"],
  format: ["binding", "format", "einband"],
  publisher: ["publisher", "verlag"],
};

// CSV in Zeilen und Zellen zerlegen (Anführungszeichen, Zeilenumbrüche in Zellen, ; , oder Tab)
function parseCsv(text) {
  let src = text.replace(/^﻿/, "");
  let delimiter = (src.match(/^sep=(.)\r?\n/i) || [])[1];
  if (delimiter) src = src.slice(src.indexOf("\n") + 1);
  else {
    const head = src.split(/\r?\n/)[0].replace(/"[^"]*"/g, "");
    delimiter = [",", ";", "\t"].sort((a, b) => head.split(b).length - head.split(a).length)[0];
  }
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && cell.replace("=", "") === "") quoted = true; // auch Goodreads: ="978…"
    else if (c === delimiter) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim()));
}

function csvIsbn(value) {
  const s = String(value || "").replace(/[^0-9Xx]/g, "").toUpperCase();
  return /^(\d{9}[\dX]|97[89]\d{10})$/.test(s) ? s : null;
}

// Erkennt 2024/03/05, 2024-03-05, 05.03.2024 und 05/03/2024; bei Zeiträumen zählt das Ende bzw. der Anfang
function csvDate(value, last = true) {
  const found = String(value || "").match(/\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[./]\d{1,2}[./]\d{4}|\d{1,2}\.\d{1,2}\.\d{2}(?!\d)/g);
  if (!found) return null;
  const parts = found[last ? found.length - 1 : 0].split(/[-./]/).map(Number);
  let [y, m, d] = parts[0] > 31 ? parts : [parts[2], parts[1], parts[0]];
  if (y < 100) y += 2000; // 05.03.24
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : null;
}

// "read", "to-read", "Gelesen" … -> unser Status; null = keine Angabe, "dnf" = abgebrochen
function csvStatus(value) {
  const s = String(value || "").toLowerCase().replace(/[^a-zäöü]/g, "");
  if (!s) return null;
  if (/didnotfinish|dnf|abgebrochen/.test(s)) return "dnf";
  if (/toread|want|wish|wunsch|möchte|will|ungelesen|unread|sub$/.test(s)) return "want";
  if (/currently|reading|liest|leseich|amlesen|aktuell/.test(s)) return "reading";
  if (/^read$|^gelesen|finished|beendet|abgeschlossen/.test(s)) return "read";
  return null;
}

// "Fantasy, Romance; Krimi" -> ["Fantasy", "Romance", "Krimi"]
function csvGenres(value) {
  const seen = new Set();
  return String(value || "")
    .split(/\s*[;,|/]\s*/)
    .map((g) => g.trim().replace(/\s+/g, " "))
    .filter((g) => g && g.length <= 40 && !seen.has(g.toLowerCase()) && seen.add(g.toLowerCase()))
    .slice(0, 12);
}

function csvAuthors(value) {
  const s = String(value || "").trim();
  if (!s) return [];
  const parts = s.split(/\s*(?:;|&|\||,)\s*/).filter(Boolean);
  // "King, Stephen" ist eine Person, "Stephen King, Peter Straub" sind zwei
  if (parts.length === 2 && /,/.test(s) && !/\s/.test(parts[0])) return [`${parts[1]} ${parts[0]}`];
  return parts;
}

// CSV-Text -> Liste von Büchern
function readBookList(text) {
  const [head, ...rows] = parseCsv(text);
  if (!head) throw new Error("Die Datei ist leer.");
  const names = head.map((h) => h.toLowerCase().replace(/[^a-zäöü0-9]/g, ""));
  const col = {};
  for (const [key, options] of Object.entries(CSV_COLUMNS)) {
    // erst genauer Treffer, dann Spaltenname, der mit einem längeren Suchwort beginnt ("Bewertung in Sternen")
    const name = options.find((o) => names.includes(o));
    col[key] = name ? names.indexOf(name) : names.findIndex((n) => options.some((o) => o.length >= 5 && n.startsWith(o)));
  }
  if (col.title < 0) throw new Error("Ich finde keine Spalte „Titel“ bzw. „Title“. Die erste Zeile muss die Spaltennamen enthalten.");
  const get = (r, key) => (col[key] < 0 ? "" : String(r[col[key]] || "").trim());
  const number = (v) => parseFloat(v.replace(",", ".")) || 0;
  // Manche Apps bewerten von 1 bis 10
  const scale = rows.some((r) => number(get(r, "rating")) > 5) ? 2 : 1;

  return rows.filter((r) => get(r, "title")).map((r) => {
    const rating = Math.round((number(get(r, "rating")) / scale) * 2) / 2; // auch halbe Sterne
    const finishedAt = csvDate(get(r, "finished"));
    const status = csvStatus(get(r, "status")) || (finishedAt ? "read" : null);
    return {
      title: get(r, "title").slice(0, 300),
      authors: csvAuthors(get(r, "author")),
      isbn: csvIsbn(get(r, "isbn13")) || csvIsbn(get(r, "isbn")),
      status,
      owned: /^(ja|yes|true|x|wahr)$/i.test(get(r, "owned")) || number(get(r, "owned")) > 0,
      rating: rating >= 0.5 && rating <= 5 ? rating : null,
      finishedAt: status === "read" ? finishedAt : null,
      startedAt: status === "read" || status === "reading" ? csvDate(get(r, "started"), false) : null,
      pages: Math.round(number(get(r, "pages"))) || null,
      audiobook: /audio|hörbuch|audible/i.test(get(r, "format")),
      ebook: /e-?book|kindle|epub/i.test(get(r, "format")),
      publisher: get(r, "publisher"),
      year: (get(r, "year").match(/\d{4}/) || [""])[0],
      genres: csvGenres(get(r, "genre")),
    };
  });
}

// Strenger als sameBook: Band 1 und Band 2 einer Reihe dürfen nicht als dasselbe Buch gelten
const csvNumbers = (t) => (String(t).replace(/[(\[].*?[)\]]/g, "").match(/\d+/g) || []).join();
const csvMatches = (row, book) =>
  csvNumbers(row.title) === csvNumbers(book.title) &&
  (row.authors.length && (book.authors || []).length ? sameBook(row, book) : normName(row.title) === normName(book.title));
const csvKey = (row) => `${row.title}|${row.authors[0] || ""}`.toLocaleLowerCase("de").replace(/\s+/g, " ");

function inMyLibrary(row, book) {
  return !!findMine(row, book);
}

// Das passende Buch aus der eigenen Bibliothek (oder undefined)
function findMine(row, book) {
  return myLibrary.find(
    (b) =>
      (book && b.id === book.id) ||
      (row.isbn && b.isbn === row.isbn) ||
      (normName(b.title) === normName(row.title) && csvMatches(row, b)) ||
      (normName(b.originalTitle || "") === normName(row.title) && csvMatches(row, { ...b, title: b.originalTitle }))
  );
}

// Cover und Angaben nachschlagen; klappt das nicht, reichen die Daten aus der Datei
async function csvLookup(row) {
  try {
    if (row.isbn) {
      const [hit] = await searchIsbn(row.isbn);
      if (hit) return hit;
    }
    const title = row.title.replace(/\s*[(\[].*?[)\]]/g, "");
    const hit = (await searchBooks(`${title} ${row.authors[0] || ""}`, "")).find((b) => csvMatches(row, b));
    if (hit) return hit;
  } catch (e) {}
  return {
    id: "csv:" + (row.isbn || csvKey(row)),
    title: row.title,
    subtitle: "",
    authors: row.authors,
    publisher: row.publisher,
    publishedDate: row.year || "",
    pages: row.pages,
    language: "",
    categories: [],
    description: "",
    isbn: row.isbn,
    cover: row.isbn ? openLibraryCover(row.isbn) : null,
  };
}

// ---------- Oberfläche ----------

let csvRows = [];
let csvRun = 0; // zählt hoch, wenn der Dialog geschlossen wird; ein laufender Import hört dann auf
let csvBusy = false;
let csvAdded = [];

function resetImport() {
  csvRows = [];
  csvAdded = [];
  $("import-file").value = "";
  $("import-pick").hidden = false;
  $("import-preview").hidden = true;
  $("import-undo").hidden = true;
  $("import-status").textContent = "";
}

async function readImportFile(file) {
  const bytes = await file.arrayBuffer();
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (e) {
    text = new TextDecoder("windows-1252").decode(bytes); // z. B. aus Excel
  }
  return readBookList(text);
}

$("import-file").onchange = async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = ""; // dieselbe Datei darf erneut gewählt werden
  $("import-preview").hidden = true;
  $("import-undo").hidden = true;
  try {
    csvRows = await readImportFile(file);
    if (!csvRows.length) throw new Error("In der Datei stehen keine Bücher.");
  } catch (err) {
    $("import-status").textContent = err.message;
    return;
  }
  const count = (status) => csvRows.filter((r) => r.status === status).length;
  const parts = [["read", "gelesen"], ["reading", "lese ich gerade"], ["want", "möchte ich lesen"], [null, "ohne Lesestatus"], ["dnf", "abgebrochen (ohne Status)"]]
    .filter(([status]) => count(status))
    .map(([status, label]) => `${count(status)} ${label}`);
  const withStart = csvRows.filter((r) => r.startedAt).length;
  const withEnd = csvRows.filter((r) => r.finishedAt).length;
  const withGenre = csvRows.filter((r) => r.genres.length).length;
  $("import-summary").textContent =
    `${csvRows.length} Bücher gefunden: ${parts.join(", ")}.\n` +
    `Erkannt: Lesebeginn bei ${withStart}, Leseende bei ${withEnd}, Genre bei ${withGenre} Büchern.`;
  $("import-sample").replaceChildren(
    ...csvRows.slice(0, 3).map((r) => el("li", {}, r.authors.length ? `${r.title} – ${r.authors.join(", ")}` : r.title))
  );
  $("import-status").textContent = "";
  $("import-preview").hidden = false;
};

$("import-start").onclick = async () => {
  if (csvBusy || !csvRows.length) return;
  csvBusy = true;
  const run = csvRun;
  const rows = csvRows;
  const fallback = $("import-fallback").value; // für Bücher ohne Status
  const allOwned = $("import-owned").checked;
  const overwrite = $("import-mode").value === "overwrite";
  $("import-preview").hidden = true;
  $("import-pick").hidden = true;
  $("import-status").textContent = "Lese deine Bibliothek …";
  const added = [];
  const updated = [];
  let skipped = 0;
  const failed = [];
  try {
    await reloadMyLibrary();
    for (let i = 0; i < rows.length; i++) {
      if (run !== csvRun) break;
      const row = rows[i];
      $("import-status").textContent = `Importiere ${i + 1} von ${rows.length}: ${row.title}\nBitte lass die App so lange offen.`;
      let mine = findMine(row);
      let book = mine;
      if (!mine) {
        book = await csvLookup(row);
        if (run !== csvRun) break;
        mine = findMine(row, book);
        if (added.includes(book.id) || updated.includes(book.id)) { skipped++; continue; }
      } else if (updated.includes(mine.id)) { skipped++; continue; }
      if (mine && !overwrite) { skipped++; continue; }
      try {
        if (mine) {
          // Überschreiben: Werte aus der Datei gelten; fehlt etwas in der Datei, bleibt der bisherige Wert
          const e = mine.entry;
          const status = row.status === "dnf" ? e.status : row.status || e.status;
          await saveEntry(mine, {
            status: status || null,
            owned: e.owned || row.owned || status === "want" || (allOwned && status !== "want"),
            audiobook: e.audiobook || row.audiobook,
            ebook: e.ebook || row.ebook,
            genres: row.genres.length ? row.genres : e.genres || [],
            startedAt: status === "read" || status === "reading" ? row.startedAt || e.startedAt : null,
            finishedAt: status === "read" ? row.finishedAt || e.finishedAt : null,
            customCover: e.customCover,
            progress: status === "reading" ? e.progress : null,
            rating: row.rating || e.rating,
          });
          updated.push(mine.id);
        } else {
          const status = row.status === "dnf" ? "" : row.status || fallback;
          await saveEntry(book, {
            status: status || null,
            // ohne Status wäre das Buch in keiner Liste zu sehen, daher dann ins Regal;
            // bei "möchte ich lesen" im Zweifel in den Stapel ungelesener Bücher (Haken bei Bücherregal lässt sich später wegnehmen)
            owned: row.owned || !status || status === "want" || allOwned,
            audiobook: row.audiobook,
            ebook: row.ebook,
            genres: row.genres,
            startedAt: row.startedAt,
            finishedAt: row.finishedAt,
            customCover: null,
            pagesTotal: !book.pages && row.pages ? row.pages : undefined,
            progress: null,
            rating: row.rating,
          });
          added.push(book.id);
        }
      } catch (e) {
        failed.push(row.title);
      }
    }
    await reloadMyLibrary();
  } catch (err) {
    failed.push(err.message);
  }
  csvBusy = false;
  renderLibrary();
  renderHome();
  if (run !== csvRun) return;
  csvAdded = added;
  $("import-status").textContent =
    `Fertig: ${added.length} Bücher neu importiert` +
    (updated.length ? `, ${updated.length} vorhandene aktualisiert` : "") +
    (skipped ? `, ${skipped} übersprungen (schon vorhanden oder doppelt)` : "") +
    (failed.length ? `.\nNicht geklappt: ${failed.slice(0, 5).join(", ")}${failed.length > 5 ? " …" : ""}` : ".");
  $("import-pick").hidden = false;
  $("import-undo").hidden = !added.length;
};

$("import-undo").onclick = async () => {
  if (!csvAdded.length || !window.confirm(`Die ${csvAdded.length} gerade importierten Bücher wieder entfernen?`)) return;
  $("import-undo").hidden = true;
  $("import-status").textContent = "Entferne …";
  try {
    for (let i = 0; i < csvAdded.length; i += 50) {
      const { error } = await sb.from("library_entries").delete().eq("user_id", me.id).in("book_id", csvAdded.slice(i, i + 50));
      if (error) throw error;
    }
    csvAdded = [];
    $("import-status").textContent = "Der Import wurde rückgängig gemacht.";
  } catch (err) {
    $("import-status").textContent = "Das hat nicht geklappt: " + err.message;
    $("import-undo").hidden = false;
  }
  await reloadMyLibrary();
  renderLibrary();
  renderHome();
};

$("import-open").onclick = () => {
  $("add-dialog").close();
  if (!csvBusy) resetImport();
  $("import-dialog").showModal();
};
$("import-close").onclick = () => $("import-dialog").close();
$("import-dialog").addEventListener("close", () => { csvRun++; });

$("import-mode").onchange = () => { $("import-mode-hint").hidden = $("import-mode").value !== "overwrite"; };
